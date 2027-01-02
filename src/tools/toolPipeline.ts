import { dispatchWithSecretScope } from "../vault/secretsBroker.js";
import { randomUUID } from "node:crypto";
import type { ActionJournal, ActionRequest } from "../actions/actionJournal.js";
import { callActionClass } from "./builtin/applyPatchParse.js";
import { authorizationRecordDigest } from "../actions/authorizationRecord.js";
import { mintIdempotencyKey } from "../actions/idempotency.js";
import { assertContract } from "../contracts/index.js";
import {
  activeEffectStillAllowed, authorizationIntentFor, bindAuthorization, carryBoundPrincipal, recheckAuthorization,
  type AuthorizationContext, type AuthorizationIntentResult, type BindResult
} from "../actions/authorize.js";
import { ActionBlocked, blockReason, type BlockCode, type EffectState, type ReceiptState } from "../actions/receiptStates.js";
import { ACTION_CLASSES } from "../governor/actionCatalog.js";
import { lifecycleAdmission } from "../lifecycle/reassessment.js";
import { withWorkspaceScope } from "../enforce/evidenceEmitter.js";
import { sha256Hex } from "../utils/hash.js";
import { outputDigestFor } from "../dataflow/tokenVault.js";
import { argumentSchemaError, freezeToolArguments } from "./toolArguments.js";
import {
  denialOutcome, effectGuardDenial, effectVerdict, fileFailure, notDispatched, outcomeDigest, thrownOutcome, unboundFreezeDenial, waitingOnApproval,
  type DigestedOutcome
} from "./toolOutcomes.js";
import {
  DefiniteFailureError,
  type ToolBody,
  type ToolBodyResult,
  type ToolDefinition,
  type ToolDenial,
  type ToolExecution,
  type ToolMode,
  type ToolOutcome,
  type RecordedToolCall
} from "./toolTypes.js";
import { killSwitchDenial } from "../runtime/killSwitch.js";
import { NOBODY_TO_ASK } from "./toolPipelineTypes.js";
import type { BoundApprovalGate, ToolApprovalAnswer, ToolApprovalAsker, ToolAuthority, ToolCallInput, ToolPipelineInit } from "./toolPipelineTypes.js";
export type { BoundApprovalGate, ToolApprovalAnswer, ToolApprovalAsker, ToolAuthority, ToolCallInput, ToolPipelineInit } from "./toolPipelineTypes.js";

/**
 * The tool execution pipeline (P4.1, ADR-4).
 *
 * Stage order is the design, so it is stated once here and enforced below:
 *
 *   visibility -> freeze arguments -> approval -> guards -> authorization -> body -> filters
 *
 * Authorization (P1-02) is last before the body on purpose: the record bound when the call entered is rechecked
 * against the policy files, the approvals and the freezes as they are NOW, synchronously, and its approvals are
 * consumed there. Nothing awaits between that recheck and the body.
 *
 * A journaled call (P1-03: a composed journal and an authorized class) is wrapped in receipts:
 *
 *   requested -> blocked? -> approval -> guards -> binding -> authorized -> blocked? -> recheck + consume
 *     -> started (refused atomically while blocked) -> body -> completed | outcome_unknown -> recorder
 *
 * `started` commits the intent durably before the body runs, and every denial before it is a `denied` receipt. A
 * journal that cannot write before `started` denies `journal_unavailable` and nothing is dispatched. The first
 * `blocked?` is an early answer only: the approval wait can last minutes, so the block is read again after it, and
 * `started` re-reads it inside its own transaction, where no other call or process can slip past it.
 *
 * Approval sits BEFORE guards deliberately. Approval is a question about
 * whether a human wants this; a guard is a statement that policy forbids it.
 * Putting approval last would let a granted approval overturn a policy denial,
 * which is precisely the laundering the monotonic guard type exists to
 * prevent. A guard denial is final and no approval reaches past it.
 *
 * UX-03: the guards take an early, SIMULATE look before anyone is asked (`earlyGuardDenial`); it only adds refusals.
 *
 * Post-execute filters may rewrite OUTPUT and nothing else. A filter that
 * could clear `denied` would be a seventh way to launder a denial.
 */

/**
 * The reserved transport for Code Mode.
 *
 * Reserved rather than conventional: under `mode: "code"` this is the only
 * name a turn may call directly, so it cannot be a tool a plugin happens to
 * register under.
 */
export const RUN_CODE_TOOL = "run_code";

/**
 * Classes whose calls must not overlap.
 *
 * A read can run beside anything. Two writes to the same workspace cannot: read-before-edit would see one of them land
 * between another's check and its write, and the resulting file is neither of the edits asked for. The native seam runs
 * these as step barriers; the pipeline also serializes their bodies, so a Code Mode sub-call (whose `run_code` is a
 * parallel read) meets the same invariant (PXB-15).
 *
 * A background command (job_start) waits for its turn and gives it back at once; otherwise every change would wait until a
 * development server ends. The edit tool still refuses a file that changed since the model read it. What remains: such a
 * command can write a file in the moment between that check and the write of the edit tool. The rows of both say so
 * (`beside`).
 */
export const EXCLUSIVE_CLASSES: ReadonlySet<string> = new Set(["WRITE_LOW", "WRITE_HIGH", "DEPLOY", "SECURITY", "FINANCIAL", "IDENTITY"]);

/** Classes bound to an authorization record by default: every class except reads and low-impact writes. */
export const DEFAULT_AUTHORIZE_CLASSES: ReadonlySet<string> = new Set(
  ACTION_CLASSES.filter((actionClass) => actionClass !== "READ_ONLY" && actionClass !== "WRITE_LOW"));

/** Keep the registry's identity intact. Only this invocation can have a higher class. */
function forCall(tool: ToolDefinition | undefined, args: ToolCallInput["arguments"]): ToolDefinition | undefined {
  if (!tool) return undefined;
  const actionClass = callActionClass(tool.name, tool.actionClass, args);
  return actionClass === tool.actionClass ? tool : { ...tool, actionClass };
}

/** What the authorization stage needs, decided when the call entered. */
interface CallAuthorization {
  /** A sub-call the bound gate refused, denied at the approval stage. */
  readonly refused: ToolDenial | null;
  readonly context: AuthorizationContext | null;
  readonly bound: BindResult | null;
  /** A bound gate gates this call, so it needs a signed approval; a string is the reason of the organisation floor (HP-22) or of the agent's own rules. */
  readonly required: boolean | string;
}

/** How often a running journaled body refreshes its heartbeat, for recovery on another host. */
const HEARTBEAT_MS = 10_000;

/**
 * The call once its record binds: the record, its execution id and AMC's key (P1-04) on the carrier the signed tool
 * definition declares. An `argument` carrier overwrites whatever the model passed there; the digest never covered it.
 */
function boundExecution(draft: ToolExecution, bound: Extract<BindResult, { ok: true }>): ToolExecution {
  const { record, effects } = bound;
  const key = record.idempotencyKey;
  const carrier = key === null ? undefined : effects?.idempotency;
  return { ...draft, authorization: { authorizationId: record.authorizationId, digest: bound.digest, record }, executionId: record.executionId,
    ...(key === null ? {} : { idempotencyKey: key }),
    ...(carrier?.carrier === "http-header" ? { idempotencyHeader: carrier.name } : {}),
    ...(carrier?.carrier === "argument" ? { arguments: freezeToolArguments({ ...draft.arguments, [carrier.name]: key }) } : {}) };
}

// The selected body must remain distinguishable from a later scoped override
// while approval is awaited. Callers cannot assign this binding through argv.
const selectedDefinitions = new WeakMap<ToolExecution, ToolDefinition>();
const selectedAvailability = new WeakMap<ToolExecution, () => boolean>();
export function selectedToolDefinitionFor(execution: ToolExecution): ToolDefinition | undefined {
  return selectedDefinitions.get(execution);
}

/** Why a pipeline refuses every call once a record failed (P1-78): evidence that cannot be written is never skipped. */
const lostEvidence = (error: unknown): string =>
  `EVIDENCE_RECORDER_FAILED: a tool-evidence record failed (${error instanceof Error ? error.message : String(error)}); this pipeline refuses every later call`;

export class ToolPipeline {
  private readonly gates: BoundApprovalGate[] = [];
  /** Commands that run on in the background: how many run now, and how many ever started. */
  private background = { running: 0, started: 0 };
  /** Settles when the last queued exclusive-class body has finished (see `writeTurn`). */
  private writeTail: Promise<void> = Promise.resolve();
  /** Set by the first failed record (P1-78); from then on every call is refused before any stage runs. */
  private recorderFailure: string | null = null;

  constructor(private readonly init: ToolPipelineInit) {}

  /** Bind a composed approval gate. Gates only add: a later one never lifts what an earlier one requires. */
  bindApprovalGate(gate: BoundApprovalGate): void {
    this.gates.push(gate);
  }

  /** The intent an approval must bind; a refused route cannot raise a human question, regardless of action class. */
  authorizationIntent(input: Pick<ToolCallInput, "name" | "agentId" | "arguments" | "requestedMode" | "parentToken">): AuthorizationIntentResult | null {
    const routeDenial = this.init.registry.invocationDenial(input.name, input.agentId, (input.parentToken ?? null) !== null);
    if (routeDenial !== undefined) return { ok: false, failures: ["tool_changed"], reason: routeDenial };
    const definition = forCall(this.init.registry.visible(input.agentId).get(input.name), input.arguments);
    // A call the organisation floor (HP-22) or the agent's own rules want a person for is bound too, so the person approves this exact call.
    if (!definition || (!this.authorizes(definition) && this.needsPerson(definition.name, input.agentId) === null)) return null;
    const intent = authorizationIntentFor({ workspace: this.init.workspace, ...this.boundary(), name: definition.name, actionClass: definition.actionClass,
      // The intent a person is asked to approve is the call as it runs once approved.
      effectiveMode: this.entryMode(definition, input, true), arguments: input.arguments }, this.init.authorizationContext?.());
    return intent.ok && this.ruleOf(input) !== null && this.init.asksAgain?.() === true ? { ...intent, afterWeb: true } : intent;
  }

  /** Why a person says yes to every call of this tool first, whatever a gate asks about: the organisation floor or the agent's own rules. Null: no such reason. */
  needsPerson(name: string, agentId: string): string | null {
    const definition = this.init.registry.visible(agentId).get(name);
    // The gate leaves this start to the question about its command (approvalGate.ts); a signed plan wants a yes for the start as well.
    if (name === "job_start" && definition !== undefined && this.init.boundApprovalRequiredFor?.has(definition.actionClass)) return "The signed plan asks a person before each call of this kind.";
    return definition === undefined ? null : this.init.managedApproval?.({ name: definition.name, agentId, actionClass: definition.actionClass } as ToolExecution) ?? null;
  }

  /** The signed rule that lets this call of a chat run without a question, or null. What is stricter than the gate of the chat keeps its question. */
  signedRule(input: Pick<ToolCallInput, "name" | "agentId" | "arguments" | "parentToken">): string | null {
    const rule = this.ruleOf(input);
    return rule !== null && this.init.asksAgain?.() === true ? null : rule;
  }

  private ruleOf(input: Pick<ToolCallInput, "name" | "agentId" | "arguments" | "parentToken">): string | null {
    const definition = forCall(this.init.registry.visible(input.agentId).get(input.name), input.arguments), asking = definition === undefined ? [] : this.gates.filter((gate) => gate.gates(definition));
    if (definition === undefined || asking.length === 0 || (input.parentToken ?? null) !== null || !this.authorizes(definition) || this.init.approvalRequiredFor?.has(definition.actionClass)
      || this.init.boundApprovalRequiredFor?.has(definition.actionClass) || this.needsPerson(input.name, input.agentId) !== null) return null;
    const rules = asking.map((gate) => gate.signedRule?.({ name: definition.name, arguments: input.arguments }) ?? null);
    return rules.includes(null) ? null : rules[0]!;
  }

  /** Whether a person is asked before a call of this tool. */
  asksFirst(name: string, agentId: string): boolean {
    const definition = this.init.registry.visible(agentId).get(name);
    return definition !== undefined && this.gates.some(gate => gate.gates({ name, actionClass: definition.actionClass }));
  }

  /** UX-03: the guards' refusal before anyone is asked, or null to ask (a route or schema refusal is reported when it runs). */
  /** HP-28: `gated: false` asks the PermissionRequest hooks about a call no question covers; only then can it answer "ask". */
  async denialBeforeApproval(input: Pick<ToolCallInput, "name" | "agentId" | "arguments" | "requestedMode" | "parentToken" | "callId" | "signal">, gated = true): Promise<ToolDenial | "ask" | null> {
    const arguments_ = freezeToolArguments(input.arguments), definition = forCall(this.init.registry.visible(input.agentId).get(input.name), arguments_), callId = input.callId ?? randomUUID();
    if (!definition || this.init.registry.invocationDenial(input.name, input.agentId, (input.parentToken ?? null) !== null) !== undefined
      || argumentSchemaError(definition.parameters, arguments_) !== null) return null;
    return this.earlyGuardDenial({ token: `tok_${randomUUID()}`, callId, rootCallId: callId, name: definition.name, agentId: input.agentId,
      workspace: this.init.workspace, ...this.boundary(), actionClass: definition.actionClass, requestedMode: input.requestedMode, effectiveMode: this.entryMode(definition, input, true),
      arguments: arguments_, parentToken: input.parentToken ?? null, ...(input.signal === undefined ? {} : { signal: input.signal }) }, definition, gated);
  }

  /** The early look at one execution: entry refusals, then every guard, on a SIMULATE copy bound like the real call. */
  private async earlyGuardDenial(execution: ToolExecution, definition: ToolDefinition, gated?: true): Promise<ToolDenial | null>;
  private async earlyGuardDenial(execution: ToolExecution, definition: ToolDefinition, gated: boolean): Promise<ToolDenial | "ask" | null>;
  private async earlyGuardDenial(execution: ToolExecution, definition: ToolDefinition, gated = true): Promise<ToolDenial | "ask" | null> {
    const draft: ToolExecution = { ...execution, effectiveMode: "SIMULATE", preApproval: { mode: execution.effectiveMode } }, entered = await this.enter(draft, definition, undefined, undefined);
    if (entered.refused !== null) return entered.refused;
    const look = entered.bound?.ok ? boundExecution(draft, entered.bound) : draft;
    // Selected like the real call (the sandbox permit reads it); a look that cannot finish only asks: the later stage decides.
    selectedDefinitions.set(look, definition);
    selectedAvailability.set(look, selectedAvailability.get(execution) ?? this.init.registry.admissionCheck(execution.name, execution.agentId, execution.parentToken !== null));
    const denied = await Promise.resolve(this.init.prepareGuards?.(look)).then(() => this.init.registry.guardReason(look)).catch(() => undefined)
      .finally(() => { selectedDefinitions.delete(look); selectedAvailability.delete(look); });
    if (denied) return { stage: "guard", reason: denied.reason, guardLabel: denied.label };
    const hooked = await this.init.beforeAsk?.(look, gated) ?? null; // HP-28: every guard first, so no hook sees a refused call
    return gated && hooked === "ask" ? null : hooked;
  }

  private entryMode(definition: ToolDefinition, input: Pick<ToolCallInput, "agentId" | "requestedMode">, approved: boolean): ToolMode {
    const { name, actionClass } = definition;
    return input.requestedMode === "EXECUTE" && this.init.narrowMode?.({ name, agentId: input.agentId, actionClass, requestedMode: "EXECUTE",
      approved: approved && this.authorizes(definition) }) === "SIMULATE" ? "SIMULATE" : input.requestedMode;
  }

  private authorizes(definition: ToolDefinition): boolean {
    const { authorizeClasses = DEFAULT_AUTHORIZE_CLASSES } = this.init;
    return definition.requiresActionJournal === true || (typeof authorizeClasses === "function" ? authorizeClasses() : authorizeClasses).has(definition.actionClass);
  }

  async execute(input: ToolCallInput): Promise<ToolOutcome> {
    return withWorkspaceScope(this.init.workspace, async () => {
      const visible = this.init.registry.visible(input.agentId);
      const registered = visible.get(input.name);
      if (this.recorderFailure !== null) return this.refuseUnresolved(input, registered?.actionClass ?? null, this.recorderFailure, "authorization");
      if (this.collapses(input)) {
        // Terminates HERE, before pre-execute policy and before guards.
        //
        // A collapsed call can only ever fail, and letting the policy pipeline
        // observe it would mean asking a human to approve — and recording an
        // approval for — something that was never going to run. It would also
        // spend budget and produce guard decisions about a call that does not
        // exist in any meaningful sense. The refusal itself is still recorded.
        return this.refuseUnresolved(input, registered?.actionClass ?? null,
          `"${input.name}" cannot be called directly under code mode; dispatch it from inside ${RUN_CODE_TOOL}`);
      }
      if (!registered) {
        // No guard sees a call that resolved to no tool, but the refusal is recorded: a call that leaves no trace
        // is one nobody can review (P1-78, L0-TOOL-01).
        return this.refuseUnresolved(input, null, `unknown tool "${input.name}"`);
      }
      if (input.argumentRefusal !== undefined) return this.recordUnresolved(input, registered.actionClass, thrownOutcome(input.argumentRefusal));

      const nested = (input.parentToken ?? null) !== null;
      const routeDenial = this.init.registry.invocationDenial(input.name, input.agentId, nested);
      if (routeDenial !== undefined) return this.refuseUnresolved(input, registered.actionClass, routeDenial);
      const args = freezeToolArguments(input.arguments), definition = forCall(registered, args)!;
      // Capture the selected registration and route before approval or queue waits. The registry rechecks both at effect time.
      const available = this.init.registry.admissionCheck(input.name, input.agentId, nested);
      const callId = input.callId ?? randomUUID();
      const gate = [...this.gates].reverse().find((candidate) => candidate.gates({ name: definition.name, actionClass: definition.actionClass }));
      // Approved: a top-level call the gate granted carries its approvals; a sub-call under a bound gate is asked before it binds.
      const granted = (input.authority?.approvalRequestIds.length ?? 0) > 0, signedRule = granted ? null : this.signedRule({ ...input, arguments: args });
      const approved = granted || signedRule !== null || (gate !== undefined && (input.parentToken ?? null) !== null);
      const draft: ToolExecution = {
        token: `tok_${randomUUID()}`,
        callId,
        rootCallId: input.rootCallId ?? callId,
        name: definition.name,
        agentId: input.agentId,
        workspace: this.init.workspace,
        ...this.boundary(),
        actionClass: definition.actionClass,
        requestedMode: input.requestedMode,
        effectiveMode: this.entryMode(definition, input, approved),
        ...(signedRule === null ? {} : { signedRule }),
        arguments: args,
        parentToken: input.parentToken ?? null,
        ...(input.ownerStep === undefined ? {} : { ownerStep: Object.freeze({ ...input.ownerStep }) }),
        ...(input.background === undefined ? {} : { background: Object.freeze({ ...input.background }) }),
        ...(input.argumentCoercions === undefined ? {} : { argumentCoercions: input.argumentCoercions }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        ...(input.onApprovalWait === undefined ? {} : { onApprovalWait: input.onApprovalWait })
      };
      // Before entry, approval and guards (PXA-22): an invalid call is a failed call, recorded, never one anyone is asked about.
      const invalid = argumentSchemaError(definition.parameters, draft.arguments);
      if (invalid !== null) return this.recordUnresolved(input, definition.actionClass, thrownOutcome(invalid));
      const journal = this.init.journal;
      if (definition.requiresActionJournal && journal === undefined) {
        return this.refuseUnresolved(input, definition.actionClass, "journal_unavailable: the tool requires a durable action journal", "authorization");
      }

      // A journaled sub-call must be admitted before its bound gate can ask. Other paths keep their existing entry order.
      const journaled = journal !== undefined && this.authorizes(definition);
      const deferEntry = journaled
        && draft.parentToken !== null && gate !== undefined;
      const authorization = deferEntry ? null : await this.enter(draft, definition, input.authority, gate);
      const bound = authorization?.bound;
      let execution: ToolExecution = bound?.ok ? boundExecution(draft, bound) : draft;
      selectedDefinitions.set(execution, definition);
      selectedAvailability.set(execution, available);
      const release = await this.writeTurn(definition.actionClass, draft.signal);
      if (input.background !== undefined) release?.();
      const { running, started } = this.background;
      let outcome: ToolOutcome;
      try {
        outcome = release === null ? notDispatched()
          : journaled
          ? await this.runJournaled(journal, execution, definition.body, authorization,
            () => this.enter(draft, definition, input.authority, gate), (fresh) => {
              selectedDefinitions.delete(execution);
              selectedAvailability.delete(execution);
              execution = fresh;
              selectedDefinitions.set(execution, definition);
              selectedAvailability.set(execution, available);
            }, input)
          : await this.runStages(execution, definition.body, authorization!, input);
      } finally {
        release?.();
        selectedDefinitions.delete(execution);
        selectedAvailability.delete(execution);
      }
      if (outcome.denied === null && EXCLUSIVE_CLASSES.has(definition.actionClass) && (running > 0 || this.background.started > started)) {
        outcome = { ...outcome, beside: input.background === undefined ? "a background command was running" : "other changes did not wait for it" };
      }
      try {
        if (this.init.record !== undefined) {
          outcome = this.withOutputDigest(outcome);
          this.init.record(execution, outcome);
        }
      } catch (error) {
        // The guarantee belongs HERE, not to each recorder. A recorder that
        // threw would turn an evidence problem into a tool failure, and the
        // model would see a denial that policy never made. This call keeps its
        // real outcome (its effect may have happened); the failure latches, so
        // every later call is refused before any stage runs (P1-78).
        this.recorderFailure ??= lostEvidence(error);
        //
        // It was previously the caller's job, which made it untestable: proving
        // it required a recorder that genuinely failed, and every filesystem
        // sabotage I tried was survived by SQLite.
        //
        // A dispatched journaled call does not leave the gap silent (P1-03): its
        // chain is marked evidence-incomplete, which blocks this agent's later
        // journaled calls until reconciled. If even that mark fails, the journal
        // keeps the execution blocking in this process.
        const action = outcome.action;
        if (action !== undefined && (action.state === "completed" || action.state === "outcome_unknown")) {
          try {
            this.init.journal?.().markEvidenceIncomplete(action.executionId, "recorder_failed");
          } catch {
            // Held by the journal in its in-process unreconciled set.
          }
          return { ...outcome, action: { ...action, evidenceComplete: false } };
        }
      }
      return outcome;
    });
  }

  /**
   * This pipeline's write turn for an exclusive class (PXB-15): a release function, or null when `signal` aborted while
   * waiting. Turns are granted in arrival order; an abandoned wait passes its place on. Other classes never wait.
   */
  private async writeTurn(actionClass: string, signal: AbortSignal | undefined): Promise<(() => void) | null> {
    if (!EXCLUSIVE_CLASSES.has(actionClass)) return () => undefined;
    const previous = this.writeTail;
    let release!: () => void;
    const mine = new Promise<void>((resolve) => { release = resolve; });
    this.writeTail = previous.then(() => mine);
    if (signal === undefined) {
      await previous;
      return release;
    }
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<true>((resolve) => {
      onAbort = () => resolve(true);
      if (signal.aborted) resolve(true);
      else signal.addEventListener("abort", onAbort, { once: true });
    });
    const gaveUp = await Promise.race([previous.then(() => false), aborted]);
    signal.removeEventListener("abort", onAbort!);
    if (!gaveUp) return release;
    release();
    return null;
  }

  /**
   * A refusal before the call became an execution (visibility, or a latched recorder failure), recorded like any other
   * denial. A recorder that throws cannot change it, and latches like any failed record (see `execute`).
   */
  private refuseUnresolved(input: ToolCallInput, actionClass: RecordedToolCall["actionClass"], reason: string,
    stage: "visibility" | "authorization" = "visibility"): ToolOutcome {
    return this.recordUnresolved(input, actionClass, denialOutcome({ stage, reason, guardLabel: null }));
  }

  private boundary(): Pick<ToolExecution, "fileBoundary"> {
    return this.init.fileBoundary === undefined ? {} : { fileBoundary: this.init.fileBoundary };
  }

  private recordUnresolved(input: ToolCallInput, actionClass: RecordedToolCall["actionClass"], outcome: ToolOutcome): ToolOutcome {
    const callId = input.callId ?? randomUUID();
    try {
      this.init.record?.({ token: `tok_${randomUUID()}`, callId, rootCallId: input.rootCallId ?? callId, name: input.name, agentId: input.agentId,
        workspace: this.init.workspace, actionClass, requestedMode: input.requestedMode, effectiveMode: input.requestedMode,
        arguments: freezeToolArguments(input.arguments), parentToken: input.parentToken ?? null }, outcome);
    } catch (error) {
      this.recorderFailure ??= lostEvidence(error);
    }
    return outcome;
  }

  /**
   * Whether this call is denied by the mode itself.
   *
   * A SUB-call is never collapsed: it carries a parent token, which means it
   * came from inside `run_code` and is exactly the dispatch code mode exists
   * to route. Collapsing those would leave code mode able to call nothing at
   * all.
   */
  private collapses(input: ToolCallInput): boolean {
    if ((this.init.mode ?? "native") !== "code") return false;
    if (input.name === RUN_CODE_TOOL) return false;
    return (input.parentToken ?? null) === null;
  }

  /**
   * Decide the call's authority as it enters. A sub-call under a bound gate is asked here, before the record binds,
   * so the human wait is never inside the record's lifetime. Binding failures are held until after the guards, so a
   * guard's denial is still the one reported for a call the guards refuse.
   */
  private async enter(draft: ToolExecution, definition: ToolDefinition, supplied: ToolAuthority | undefined, gate: BoundApprovalGate | undefined): Promise<CallAuthorization> {
    const managed = this.init.managedApproval?.(draft) ?? null;
    const authorizes = this.authorizes(definition) || managed !== null;
    let authority = supplied;
    const forced = gate === undefined ? await this.forcedPermission(draft, definition) : null;
    if (forced !== null && "refused" in forced) return { refused: forced.refused, context: null, bound: null, required: false };
    const asking = forced?.gate ?? gate;
    if (asking !== undefined && draft.parentToken !== null) {
      const early = await this.earlyGuardDenial(draft, definition);
      if (early !== null) return { refused: early, context: null, bound: null, required: false };
      const intent = authorizes ? authorizationIntentFor(draft, this.init.authorizationContext?.()) : null;
      // An intent that cannot bind is not put to a human; the authorization stage denies it after the guards.
      const granted = intent?.ok === false ? undefined : await waitingOnApproval(draft, () => asking.ask(draft, intent)).catch((): null => null);
      // A new signed rule calls for fresh guards and a new intent before asking again, under the same gate.
      if (granted && "listChanged" in granted) return this.enter(draft, definition, supplied, asking);
      if (granted === null || (granted !== undefined && "refused" in granted)) {
        return { refused: { stage: "approval", reason: `approval not granted for this sub-call${granted === null ? "" : `.${granted.refused}`}`, guardLabel: null },
          context: null, bound: null, required: false };
      }
      authority = granted;
    }
    if (!authorizes) {
      // P2-23: an unbound call (a read or low-impact write) still passes lifecycle admission; suspended and retired agents are held.
      // Both checks always run (a kill released before the authorization stage must not let a held agent through); a kill,
      // the cause when it also suspended the agent, is the one reason reported.
      const killed = killSwitchDenial(draft.workspace, { kind: "tool", agentId: draft.agentId, actionClass: draft.actionClass });
      const lifecycle = lifecycleAdmission(draft.workspace, draft.agentId, { actionClass: draft.actionClass });
      const reason = killed ?? (lifecycle.ok ? null : `agent_not_active: ${lifecycle.reason}`);
      return { refused: reason === null ? null : { stage: "authorization", reason, guardLabel: null }, context: null, bound: null, required: false };
    }
    const context: AuthorizationContext = { ...(this.init.authorizationContext?.() ?? {}), ...(authority ? { authority } : {}) };
    const required = managed ?? ((asking !== undefined && draft.signedRule === undefined) || (this.init.boundApprovalRequiredFor?.has(draft.actionClass) ?? false));
    return { refused: null, context, bound: bindAuthorization(draft, context), required };
  }

  /**
   * HP-28 (review M1, M3, M4): a call no bound gate asks about still meets the PermissionRequest hooks whose matcher matches
   * it, when it is a Code Mode sub-call or when no approval gate is composed at all (a top-level call under a gate was
   * already put to them by the gate). Every guard runs first. A refusal stops the call; an "ask" goes to the bound gate
   * only when a person can answer it there, and is refused at once otherwise.
   */
  private async forcedPermission(draft: ToolExecution, definition: ToolDefinition): Promise<{ readonly refused: ToolDenial } | { readonly gate: BoundApprovalGate } | null> {
    if (draft.preApproval !== undefined || (draft.parentToken === null && this.gates.length > 0)
      || this.init.approvalRequiredFor?.has(draft.actionClass) === true || this.init.permissionHooksFor?.(draft.name) !== true) return null;
    const answer = await this.earlyGuardDenial(draft, definition, false);
    if (answer === null) return null;
    if (answer !== "ask") return { refused: answer };
    const gate = draft.parentToken === null ? undefined : [...this.gates].reverse().find(candidate => candidate.forcedQuestions === true);
    return gate === undefined ? { refused: NOBODY_TO_ASK } : { gate };
  }

  /** Bind the fresh record to this pipeline's already committed reservation; never import caller-supplied IDs. */
  private bindJournalAdmission(authorization: CallAuthorization, request: ActionRequest): CallAuthorization {
    const bound = authorization.bound;
    if (!bound?.ok) return authorization;
    // The request's session/parent attribution is immutable too. A changed composition must not silently relabel it.
    if (bound.record.session.sessionId !== request.sessionId || bound.record.delegation.parentExecutionId !== request.parentExecutionId) {
      return { ...authorization, bound: { ok: false, failures: ["approval_intent_mismatch"],
        reason: "the authorization context no longer names the requested session and parent" } };
    }
    try {
      const record = carryBoundPrincipal(bound.record, assertContract("authorization-record", { ...bound.record,
        executionId: request.executionId, idempotencyKey: request.idempotencyKey }));
      return { ...authorization, bound: { ...bound, record, digest: authorizationRecordDigest(record) } };
    } catch (error) {
      return { ...authorization, bound: { ok: false, failures: ["authority_store_unavailable"],
        reason: `the journal admission could not bind the fresh authorization: ${String(error)}` } };
    }
  }

  /** A record that did not bind, or a required approval that is missing: a denial before anything is authorized. */
  private bindingDenial({ bound, context, required }: CallAuthorization): { readonly reason: string; readonly code: string } | null {
    if (bound === null || context === null) return null;
    if (!bound.ok) return { reason: `${bound.failures.join(", ")}: ${bound.reason}`, code: bound.failures.join(",") };
    if (required !== false && bound.record.authority.approvals.length === 0) {
      return { reason: `approval_missing: ${typeof required === "string" ? required : "this composition requires a signed approval named through the authority channel"}`, code: "approval_missing" };
    }
    return null;
  }

  /** The authorization stage: a reason to deny, or null. Synchronous, so nothing runs between it and the body. */
  private authorizationDenial(execution: ToolExecution, authorization: CallAuthorization): string | null {
    // P2-26: every class, bound or not, meets the kill switch here; a dispatched body is never interrupted, the next call is refused.
    const killed = killSwitchDenial(execution.workspace, { kind: "tool", agentId: execution.agentId, actionClass: execution.actionClass });
    if (killed !== null) return killed;
    const binding = this.bindingDenial(authorization);
    if (binding !== null) return binding.reason;
    const { bound, context } = authorization;
    // AXR-03: an unbound class (a read or low-impact write) meets the freezes here; the recheck covers bound ones.
    if (bound === null) return unboundFreezeDenial(execution);
    if (context === null || !bound.ok) return null;
    const recheck = recheckAuthorization(bound.record, execution, context);
    return recheck.ok ? null : recheck.failures.join(", ");
  }

  /** A thrown body's message after the same output filters: an error that quotes a secret (a confined shell's stderr) is redacted too. */
  private thrown(execution: ToolExecution, error: unknown): ToolOutcome {
    const raw = fileFailure(execution, thrownOutcome(error), error);
    const output = (this.init.filters ?? []).reduce((text, filter) => filter(text, execution), raw.output);
    return output === raw.output ? raw : { ...raw, output };
  }

  /** The body's result after the output filters. A filter may rewrite output and nothing else. */
  private bodyOutcome(execution: ToolExecution, body: ToolBodyResult): ToolOutcome {
    const result = fileFailure(execution, body);
    // A body that states no result is a failed call, never a success by default (DXC-02).
    if (typeof result.ok !== "boolean") throw new Error(`tool "${execution.name}" returned no ok status; recorded as a failed call`);
    const output = (this.init.filters ?? []).reduce((text, filter) => filter(text, execution), result.output);
    return {
      ok: result.ok,
      exitCode: result.exitCode ?? null,
      timedOut: result.timedOut ?? false,
      denied: null,
      output,
      ...(result.effect === undefined ? {} : { effect: result.effect }),
      ...(result.fileChanges === undefined || result.fileChanges.length === 0 ? {} : { fileChanges: result.fileChanges }),
      ...(result.refusal === undefined ? {} : { refusal: result.refusal }), ...(result.ok && result.pictures?.length ? { pictures: result.pictures } : {}),
      bytes: result.bytes ?? Buffer.byteLength(output, "utf8")
    };
  }

  private async runStages(execution: ToolExecution, body: ToolBody, authorization: CallAuthorization,
    checks: Pick<ToolCallInput, "beforeEffect" | "refusedBeforeApproval">): Promise<ToolOutcome> {
    if (authorization.refused !== null) return denialOutcome(authorization.refused);
    const approval = await this.askApproval(execution);
    if (approval !== null) return approval;
    if (checks.refusedBeforeApproval) return denialOutcome(checks.refusedBeforeApproval);
    await this.init.prepareGuards?.(execution);
    const denied = this.init.registry.guardReason(execution);
    if (denied) {
      return denialOutcome({ stage: "guard", reason: denied.reason, guardLabel: denied.label });
    }

    if (selectedAvailability.get(execution)?.() !== true) {
      return denialOutcome({ stage: "visibility", reason: "tool registration, invocation route or step availability was revoked", guardLabel: null });
    }
    const unauthorized = this.authorizationDenial(execution, authorization);
    if (unauthorized !== null) return denialOutcome({ stage: "authorization", reason: unauthorized, guardLabel: null });
    // Read again after the approval wait: a call cancelled while it waited (a timed-out program's sub-call) never runs.
    if (execution.signal?.aborted) return notDispatched();

    const effectDenial = effectGuardDenial(checks.beforeEffect);
    if (effectDenial !== null) return denialOutcome(effectDenial);

    try {
      return this.bodyOutcome(execution, await this.dispatch(execution, body, authorization));
    } catch (error: unknown) {
      return this.thrown(execution, error);
    }
  }

  /**
   * The stages of a journaled call (P1-03), each state a receipt. After bounded asynchronous guard preparation, the
   * guard decisions through dispatch are synchronous: no cancellation, block, recheck or intent can change in this process between the last
   * check and dispatch, and `start` re-reads the block in its transaction against other processes. Everything read
   * before the wait is read again after it: the block here, the record's facts and approvals by the recheck.
   */
  private async runJournaled(open: () => ActionJournal, execution: ToolExecution, body: ToolBody,
    authorization: CallAuthorization | null, enter: () => Promise<CallAuthorization>, selectExecution: (execution: ToolExecution) => void,
    checks: Pick<ToolCallInput, "beforeEffect" | "refusedBeforeApproval">): Promise<ToolOutcome> {
    const initial = authorization?.bound;
    const executionId = initial?.ok ? initial.record.executionId : `exec_${randomUUID()}`;
    const idempotencyKey = initial?.ok ? initial.record.idempotencyKey : authorization === null ? mintIdempotencyKey() : null;
    let head: ReceiptState = "requested";
    const action = (state: ReceiptState, evidenceComplete = true) => ({ executionId, state, evidenceComplete });
    const unavailable = (error: unknown): ToolDenial => ({ stage: "authorization", guardLabel: null,
      reason: error instanceof Error && /^journal_(unavailable|integrity_failed)/.test(error.message) ? error.message : `journal_unavailable: ${String(error)}` });
    let journal: ActionJournal;
    let request: ActionRequest;
    try {
      const context = authorization === null ? this.init.authorizationContext?.() : authorization.context;
      journal = open();
      request = { executionId, agentId: execution.agentId, toolName: execution.name, actionClass: execution.actionClass,
        sessionId: context?.sessionId ?? null, callId: execution.callId,
        parentExecutionId: context?.delegation?.parentExecutionId ?? null, idempotencyKey };
      journal.request(request);
    } catch (error) {
      return denialOutcome(unavailable(error)); // Failure row 1: nothing requested, nothing dispatched.
    }
    const deny = (denied: ToolDenial, reasonCode: string): ToolOutcome => {
      try {
        journal.deny(executionId, reasonCode);
        return { ...denialOutcome(denied), action: action("denied") };
      } catch {
        // Still denied. The receipt is missing, so the evidence is incomplete; recovery cancels the row once this process ends.
        return { ...denialOutcome(denied), action: action(head, false) };
      }
    };
    const blocked = (blockedBy: string, code: BlockCode = "blocked_by_unreconciled"): ToolOutcome =>
      deny({ stage: "authorization", guardLabel: null, reason: blockReason(code, blockedBy) }, `${code}:${blockedBy}`);
    const cancelled = (): ToolOutcome => {
      try {
        journal.cancel(executionId, "aborted_before_dispatch");
        return { ok: false, exitCode: null, timedOut: false, denied: null, output: "", bytes: 0, action: action("cancelled") };
      } catch (error) {
        return deny(unavailable(error), "journal_unavailable");
      }
    };
    /** The block as it is now: an id that blocks this call, null for none, or a denial when the journal cannot say. */
    const blockingNow = (): string | ToolOutcome | null => {
      try {
        return journal.blockingExecutions({ workspaceId: journal.workspaceId, agentId: execution.agentId }).find((id) => id !== executionId) ?? null;
      } catch (error) {
        return deny(unavailable(error), "journal_unavailable");
      }
    };
    const early = blockingNow();
    if (early !== null) return typeof early === "string" ? blocked(early) : early;
    if (authorization === null) {
      if (execution.signal?.aborted) return cancelled();
      try {
        // No authorization record lives across the bound gate's human wait. All authority, facts and times are fresh.
        authorization = this.bindJournalAdmission(await enter(), request);
      } catch (error) {
        // The journal is fine here: deciding the call's authority threw (its context or gate), so say that.
        return deny({ stage: "authorization", guardLabel: null, reason: `authority_store_unavailable: the call's authority could not be decided: ${String(error)}` },
          "authorization_denied:authority_store_unavailable");
      }
      const fresh = authorization.bound;
      if (fresh?.ok) {
        execution = boundExecution(execution, fresh);
        selectExecution(execution); // Guards, body, selected-definition lookup and recorder all use these final IDs/digest.
      }
    }
    const bound = authorization.bound;
    if (authorization.refused !== null) return deny(authorization.refused, refusalCode(authorization.refused));
    const approval = await this.askApproval(execution);
    if (approval?.denied) return deny(approval.denied, refusalCode(approval.denied));
    if (checks.refusedBeforeApproval) return deny(checks.refusedBeforeApproval, refusalCode(checks.refusedBeforeApproval));
    await this.init.prepareGuards?.(execution);
    const guard = this.init.registry.guardReason(execution);
    if (guard) return deny({ stage: "guard", reason: guard.reason, guardLabel: guard.label }, `guard_denied:${guard.label}`);
    if (selectedAvailability.get(execution)?.() !== true) {
      return deny({ stage: "visibility", reason: "tool registration, invocation route or step availability was revoked", guardLabel: null }, "tool_availability_revoked");
    }
    const binding = this.bindingDenial(authorization);
    if (binding !== null || bound === null || !bound.ok || authorization.context === null) {
      return deny({ stage: "authorization", reason: binding?.reason ?? "authorization record missing", guardLabel: null },
        `authorization_denied:${binding?.code ?? "record_missing"}`);
    }
    if (execution.signal?.aborted) return cancelled();
    try {
      journal.authorize(executionId, bound.digest);
      head = "authorized";
    } catch (error) {
      return deny(unavailable(error), "journal_unavailable");
    }
    // Read again after the approval wait, before the recheck spends any approval. `start` reads it once more, atomically.
    const late = blockingNow();
    if (late !== null) return typeof late === "string" ? blocked(late) : late;
    const recheck = recheckAuthorization(bound.record, execution, authorization.context);
    if (!recheck.ok) {
      return deny({ stage: "authorization", reason: recheck.failures.join(", "), guardLabel: null }, `recheck_failed:${recheck.failures.join(",")}`);
    }
    const effectDenial = effectGuardDenial(checks.beforeEffect);
    if (effectDenial !== null) return deny(effectDenial, "guard_denied:trusted-before-effect");
    try {
      journal.start(executionId, bound.record);
    } catch (error) {
      if (error instanceof ActionBlocked) return blocked(error.blockedBy, error.code); // Unreconciled meanwhile, or a duplicate intent.
      return deny(unavailable(error), "journal_unavailable"); // The intent is not durable, so nothing is dispatched.
    }
    return this.dispatchJournaled(journal, execution, body, action, authorization);
  }

  private async dispatch(execution: ToolExecution, body: ToolBody, { bound, context }: CallAuthorization): Promise<ToolBodyResult> {
    const own = execution.background === undefined ? 0 : 1;
    this.background = { running: this.background.running + own, started: this.background.started + own };
    try {
      return await dispatchWithSecretScope(execution, body, () => Boolean(bound?.ok && context &&
        selectedAvailability.get(execution)?.() === true && activeEffectStillAllowed(bound.record, execution, context)));
    } finally { this.background = { ...this.background, running: this.background.running - own }; }
  }

  /** Run the body after `started`, then record `completed` or `outcome_unknown`. Never retried, never replayed. */
  private async dispatchJournaled(journal: ActionJournal, execution: ToolExecution, body: ToolBody,
    action: (state: ReceiptState, evidenceComplete?: boolean) => NonNullable<ToolOutcome["action"]>,
    authorization: CallAuthorization): Promise<ToolOutcome> {
    const executionId = action("started").executionId;
    const heartbeat = setInterval(() => {
      try {
        journal.heartbeat(executionId);
      } catch {
        // A missed heartbeat only makes recovery on another host treat this execution as unknown sooner: the safe direction.
      }
    }, HEARTBEAT_MS);
    heartbeat.unref();
    let settled: { readonly result: ToolBodyResult } | { readonly error: unknown };
    try {
      settled = { result: await this.dispatch(execution, body, authorization) };
    } catch (error: unknown) {
      settled = { error };
    } finally {
      clearInterval(heartbeat);
    }
    let outcome: ToolOutcome;
    try {
      outcome = "result" in settled ? this.bodyOutcome(execution, settled.result) : this.thrown(execution, settled.error);
    } catch (error: unknown) {
      outcome = this.thrown(execution, error);
    }
    const verdict = effectVerdict(execution.actionClass, settled);
    try {
      if (verdict.state === "completed") {
        // A keyed digest needs the token keys; if they cannot load, the receipt is not written (it stays `started`).
        const digested = this.withOutputDigest(outcome);
        outcome = digested;
        const ref = "result" in settled ? settled.result.externalRef : undefined;
        journal.complete(executionId, { effect: verdict.effect, outcomeDigest: outcomeDigest(digested), reasonCode: verdict.reasonCode,
          externalRef: typeof ref === "string" && ref.length > 0 && ref.length <= 512 ? ref : null });
      } else {
        journal.markUnknown(executionId, verdict.reasonCode);
      }
      return { ...outcome, action: action(verdict.state) };
    } catch {
      // The effect may have happened and its receipt is not written: the row stays `started` for recovery, and the
      // journal keeps this execution blocking the agent's journaled calls in this process.
      return { ...outcome, action: action("started", false) };
    }
  }

  /** How evidence binds this call's output, decided once and carried on the outcome, so receipt and stdout row agree. */
  private withOutputDigest(outcome: ToolOutcome): DigestedOutcome {
    return { ...outcome, outputDigest: outcome.outputDigest ?? outputDigestFor(this.init.workspace, sha256Hex(outcome.output)) };
  }

  /** Returns a denial outcome, or null to continue. */
  private async askApproval(execution: ToolExecution): Promise<ToolOutcome | null> {
    if (!this.init.approvalRequiredFor?.has(execution.actionClass)) return null;
    if (!this.init.approve) {
      // Composition asked for approval on this class and supplied no answerer.
      // Proceeding would mean treating an unanswerable question as a yes.
      return denialOutcome({
        stage: "approval",
        reason: `no approval answerer is composed for ${execution.actionClass}`,
        guardLabel: null
      });
    }
    const early = await this.earlyGuardDenial(execution, selectedDefinitions.get(execution)!); if (early !== null) return denialOutcome(early);
    const approve = this.init.approve;
    const answer = await waitingOnApproval(execution, () => approve(execution)).catch((): ToolApprovalAnswer => "unavailable");
    if (answer === "allow") return null;
    return denialOutcome({
      stage: "approval",
      reason: answer === "deny" ? "approval denied" : "approval unavailable",
      guardLabel: null
    });
  }
}

/** The journal's reason code for a refusal before the guard stage. */ const refusalCode = (denied: ToolDenial): string => denied.stage === "guard" ? `guard_denied:${denied.guardLabel ?? "unlabelled"}` : "approval_denied";
