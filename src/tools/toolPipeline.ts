import { randomUUID } from "node:crypto";
import type { ActionJournal, ActionRequest } from "../actions/actionJournal.js";
import { authorizationRecordDigest } from "../actions/authorizationRecord.js";
import { mintIdempotencyKey } from "../actions/idempotency.js";
import { assertContract } from "../contracts/index.js";
import {
  authorizationIntentFor, bindAuthorization, carryBoundPrincipal, recheckAuthorization,
  type AuthorizationContext, type AuthorizationIntentResult, type BindResult
} from "../actions/authorize.js";
import { ActionBlocked, blockReason, type BlockCode, type EffectState, type ReceiptState } from "../actions/receiptStates.js";
import { ACTION_CLASSES } from "../governor/actionCatalog.js";
import type { ActionClass } from "../types.js";
import { lifecycleAdmission } from "../lifecycle/reassessment.js";
import { withWorkspaceScope } from "../enforce/evidenceEmitter.js";
import { sha256Hex } from "../utils/hash.js";
import { outputDigestFor } from "../dataflow/tokenVault.js";
import { argumentSchemaError, freezeToolArguments } from "./toolArguments.js";
import {
  denialOutcome, effectGuardDenial, effectVerdict, notDispatched, outcomeDigest, thrownOutcome, unboundFreezeDenial, waitingOnApproval,
  type DigestedOutcome
} from "./toolOutcomes.js";
import type { ToolRegistry } from "./toolRegistry.js";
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

/** Answers "may this call proceed", asked before guards. */
export type ToolApprovalAsker = (execution: ToolExecution) => Promise<ToolApprovalAnswer>;

/**
 * Three-valued on purpose. `unavailable` is what a missing or broken answerer
 * produces, and it denies — an approval nobody answered is not a grant.
 */
export type ToolApprovalAnswer = "allow" | "deny" | "unavailable";

/** Rewrites output after the body. Cannot change whether the call was denied. */
export type ToolOutputFilter = (output: string, execution: ToolExecution) => string;

/**
 * The reserved transport for Code Mode.
 *
 * Reserved rather than conventional: under `mode: "code"` this is the only
 * name a turn may call directly, so it cannot be a tool a plugin happens to
 * register under.
 */
export const RUN_CODE_TOOL = "run_code";

/**
 * `native` is one tool call per turn. `code` collapses every direct call onto
 * `run_code`, which dispatches the rest as SUB-CALLS through this same
 * pipeline.
 */
export type ToolDispatchMode = "native" | "code";

/**
 * Classes whose calls must not overlap.
 *
 * A read can run beside anything. Two writes to the same workspace cannot: read-before-edit would see one of them land
 * between another's check and its write, and the resulting file is neither of the edits asked for. The native seam runs
 * these as step barriers; the pipeline also serializes their bodies, so a Code Mode sub-call (whose `run_code` is a
 * parallel read) meets the same invariant (PXB-15).
 */
export const EXCLUSIVE_CLASSES: ReadonlySet<string> = new Set(["WRITE_LOW", "WRITE_HIGH", "DEPLOY", "SECURITY", "FINANCIAL", "IDENTITY"]);

/** Classes bound to an authorization record by default: every class except reads and low-impact writes. */
export const DEFAULT_AUTHORIZE_CLASSES: ReadonlySet<string> = new Set(
  ACTION_CLASSES.filter((actionClass) => actionClass !== "READ_ONLY" && actionClass !== "WRITE_LOW"));

/** Approvals named by trusted composition: the approval gate, the pipeline's own gate stage, ToolHub. */
export interface ToolAuthority {
  readonly approvalRequestIds: readonly string[];
}

/**
 * An approval gate composed in front of this pipeline (P1-02). Once one is bound, a call it gates in an authorized
 * class needs a signed approval named through `authority`, whatever path the call took, and a Code Mode sub-call is
 * asked on its own instead of riding on the `run_code` approval.
 */
export interface BoundApprovalGate {
  /** Whether the gate asks about this call, by name and signed class (SH-SANDBOX-04 modes gate by class). */
  gates(call: { readonly name: string; readonly actionClass: ActionClass }): boolean;
  /** Asks about one sub-call. Resolves to the signed requests that granted it, or null when it was not granted. */
  ask(execution: ToolExecution, intent: AuthorizationIntentResult | null): Promise<ToolAuthority | null>;
}

export interface ToolPipelineInit {
  /** Bounded asynchronous guard preparation; synchronous guards still decide after every wait. */
  readonly prepareGuards?: (execution: ToolExecution) => Promise<void>;
  /** HP-28 PermissionRequest hooks, after every guard passed and before a person is asked; never an allow. */
  readonly beforeAsk?: (execution: ToolExecution, gated: boolean) => Promise<ToolDenial | "ask" | null>;
  readonly registry: ToolRegistry;
  readonly workspace: string;
  /** Defaults to `native`. */
  readonly mode?: ToolDispatchMode;
  /** Omitted means no tool requires approval in this composition. */
  readonly approve?: ToolApprovalAsker;
  /** Action classes that must be approved before guards are consulted. */
  readonly approvalRequiredFor?: ReadonlySet<string>;
  readonly filters?: readonly ToolOutputFilter[];
  /** Called exactly once per call, after the outcome is final; a visibility refusal is recorded too (P1-78). */
  readonly record?: (execution: RecordedToolCall, outcome: ToolOutcome) => void;
  /** Classes whose calls are bound to an authorization record and rechecked before the body. */
  readonly authorizeClasses?: ReadonlySet<string>;
  /** Authorized classes that need a signed approval through `authority` even with no gate bound (hooks, ToolHub). */
  readonly boundApprovalRequiredFor?: ReadonlySet<string>;
  /** HP-22: read per call, the organisation floor's reason this call needs a signed approval, or null. */
  readonly managedApproval?: (draft: ToolExecution) => string | null;
  /** Who is acting, for the record. Read per call, because the CLI binds its session after composing. */
  readonly authorizationContext?: () => Omit<AuthorizationContext, "authority">;
  /**
   * The action journal (P1-03), read when a journaled call enters, so a composition can open it on first use. Calls in
   * the authorized classes are journaled. A journal that cannot be read or opened denies the call `journal_unavailable`.
   */
  readonly journal?: () => ActionJournal;
  /**
   * The mode a call enters with (AXR-02: the signed Action Policy's downgrade). It can only turn EXECUTE into SIMULATE.
   * `approved` says the call is bound to a person's approval (carried, or asked by a bound gate before it binds); only
   * an authorized class gets it, so the authorization stage rechecks that approval against the call before the body.
   */
  readonly narrowMode?: (call: { readonly name: string; readonly agentId: string; readonly actionClass: ActionClass; readonly requestedMode: ToolMode;
    readonly approved: boolean }) => ToolMode;
}

export interface ToolCallInput extends Pick<ToolExecution, "argumentCoercions"> {
  /** Trusted native session step that owns any work this call starts. */
  readonly ownerStep?: ToolExecution["ownerStep"];
  /** The turn's cancellation signal, for a body long enough to need one. */
  readonly signal?: AbortSignal;
  /** See `ToolExecution.onApprovalWait`. */
  readonly onApprovalWait?: (waiting: boolean) => void;
  readonly name: string;
  readonly agentId: string;
  readonly arguments: Record<string, unknown>;
  readonly requestedMode: ToolMode;
  readonly callId?: string;
  readonly rootCallId?: string;
  readonly parentToken?: string | null;
  /** Set only by trusted composition, after an approval was granted. Arguments never grant anything. */
  readonly authority?: ToolAuthority;
  /** Trusted narrowing guard after all approval waits and immediately before the body; null alone permits dispatch. */
  readonly beforeEffect?: () => string | null;
  /** Trusted composition only (UX-03): the guards' early refusal, recorded as this call's denial. */
  readonly refusedBeforeApproval?: ToolDenial;
  /** Trusted composition only (HP-14): why the call's arguments cannot be read as one call; recorded as a failed call. */
  readonly argumentRefusal?: string;
}

/** What the authorization stage needs, decided when the call entered. */
interface CallAuthorization {
  /** A sub-call the bound gate refused, denied at the approval stage. */
  readonly refused: ToolDenial | null;
  readonly context: AuthorizationContext | null;
  readonly bound: BindResult | null;
  /** A bound gate gates this call, so it needs a signed approval; a string is the organisation floor's reason (HP-22). */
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
    const definition = this.init.registry.visible(input.agentId).get(input.name);
    // HP-22: a class the organisation floor requires approval for is bound too, so the person approves this exact call.
    if (!definition || (!this.authorizes(definition.actionClass) && (this.init.managedApproval?.({ name: definition.name, actionClass: definition.actionClass } as ToolExecution) ?? null) === null)) return null;
    return authorizationIntentFor({ workspace: this.init.workspace, name: definition.name, actionClass: definition.actionClass,
      // The intent a person is asked to approve is the call as it runs once approved.
      effectiveMode: this.entryMode(definition.name, definition.actionClass, input, true), arguments: input.arguments }, this.init.authorizationContext?.());
  }

  /** UX-03: the guards' refusal before anyone is asked, or null to ask (a route or schema refusal is reported when it runs). */
  /** HP-28: `gated: false` asks the PermissionRequest hooks about a call no question covers; only then can it answer "ask". */
  async denialBeforeApproval(input: Pick<ToolCallInput, "name" | "agentId" | "arguments" | "requestedMode" | "parentToken" | "callId" | "signal">, gated = true): Promise<ToolDenial | "ask" | null> {
    const definition = this.init.registry.visible(input.agentId).get(input.name), arguments_ = freezeToolArguments(input.arguments), callId = input.callId ?? randomUUID();
    if (!definition || this.init.registry.invocationDenial(input.name, input.agentId, (input.parentToken ?? null) !== null) !== undefined
      || argumentSchemaError(definition.parameters, arguments_) !== null) return null;
    return this.earlyGuardDenial({ token: `tok_${randomUUID()}`, callId, rootCallId: callId, name: definition.name, agentId: input.agentId,
      workspace: this.init.workspace, actionClass: definition.actionClass, requestedMode: input.requestedMode, effectiveMode: this.entryMode(definition.name, definition.actionClass, input, true),
      arguments: arguments_, parentToken: input.parentToken ?? null, ...(input.signal === undefined ? {} : { signal: input.signal }) }, gated);
  }

  /** The early look at one execution: entry refusals, then every guard, on a SIMULATE copy bound like the real call. */
  private async earlyGuardDenial(execution: ToolExecution, gated?: true): Promise<ToolDenial | null>;
  private async earlyGuardDenial(execution: ToolExecution, gated: boolean): Promise<ToolDenial | "ask" | null>;
  private async earlyGuardDenial(execution: ToolExecution, gated = true): Promise<ToolDenial | "ask" | null> {
    const draft: ToolExecution = { ...execution, effectiveMode: "SIMULATE", preApproval: { mode: execution.effectiveMode } }, entered = await this.enter(draft, undefined, undefined);
    if (entered.refused !== null) return entered.refused;
    const look = entered.bound?.ok ? boundExecution(draft, entered.bound) : draft;
    // Selected like the real call (the sandbox permit reads it); a look that cannot finish only asks: the later stage decides.
    selectedDefinitions.set(look, selectedDefinitions.get(execution) ?? this.init.registry.visible(execution.agentId).get(execution.name)!);
    selectedAvailability.set(look, selectedAvailability.get(execution) ?? this.init.registry.admissionCheck(execution.name, execution.agentId, execution.parentToken !== null));
    const denied = await Promise.resolve(this.init.prepareGuards?.(look)).then(() => this.init.registry.guardReason(look)).catch(() => undefined)
      .finally(() => { selectedDefinitions.delete(look); selectedAvailability.delete(look); });
    if (denied) return { stage: "guard", reason: denied.reason, guardLabel: denied.label };
    const hooked = await this.init.beforeAsk?.(look, gated) ?? null; // HP-28: every guard first, so no hook sees a refused call
    return gated && hooked === "ask" ? null : hooked;
  }

  private entryMode(name: string, actionClass: ActionClass, input: Pick<ToolCallInput, "agentId" | "requestedMode">, approved: boolean): ToolMode {
    return input.requestedMode === "EXECUTE" && this.init.narrowMode?.({ name, agentId: input.agentId, actionClass, requestedMode: "EXECUTE",
      approved: approved && this.authorizes(actionClass) }) === "SIMULATE" ? "SIMULATE" : input.requestedMode;
  }

  private authorizes(actionClass: string): boolean {
    return (this.init.authorizeClasses ?? DEFAULT_AUTHORIZE_CLASSES).has(actionClass);
  }

  async execute(input: ToolCallInput): Promise<ToolOutcome> {
    return withWorkspaceScope(this.init.workspace, async () => {
      const visible = this.init.registry.visible(input.agentId);
      const definition = visible.get(input.name);
      if (this.recorderFailure !== null) return this.refuseUnresolved(input, definition?.actionClass ?? null, this.recorderFailure, "authorization");
      if (this.collapses(input)) {
        // Terminates HERE, before pre-execute policy and before guards.
        //
        // A collapsed call can only ever fail, and letting the policy pipeline
        // observe it would mean asking a human to approve — and recording an
        // approval for — something that was never going to run. It would also
        // spend budget and produce guard decisions about a call that does not
        // exist in any meaningful sense. The refusal itself is still recorded.
        return this.refuseUnresolved(input, definition?.actionClass ?? null,
          `"${input.name}" cannot be called directly under code mode; dispatch it from inside ${RUN_CODE_TOOL}`);
      }
      if (!definition) {
        // No guard sees a call that resolved to no tool, but the refusal is recorded: a call that leaves no trace
        // is one nobody can review (P1-78, L0-TOOL-01).
        return this.refuseUnresolved(input, null, `unknown tool "${input.name}"`);
      }
      if (input.argumentRefusal !== undefined) return this.recordUnresolved(input, definition.actionClass, thrownOutcome(input.argumentRefusal));

      const nested = (input.parentToken ?? null) !== null;
      const routeDenial = this.init.registry.invocationDenial(input.name, input.agentId, nested);
      if (routeDenial !== undefined) return this.refuseUnresolved(input, definition.actionClass, routeDenial);
      // Capture the selected registration and route before approval or queue waits. The registry rechecks both at effect time.
      const available = this.init.registry.admissionCheck(input.name, input.agentId, nested);
      const callId = input.callId ?? randomUUID();
      const gate = [...this.gates].reverse().find((candidate) => candidate.gates({ name: definition.name, actionClass: definition.actionClass }));
      // Approved: a top-level call the gate granted carries its approvals; a sub-call under a bound gate is asked before it binds.
      const approved = (input.authority?.approvalRequestIds.length ?? 0) > 0 || (gate !== undefined && (input.parentToken ?? null) !== null);
      const draft: ToolExecution = {
        token: `tok_${randomUUID()}`,
        callId,
        rootCallId: input.rootCallId ?? callId,
        name: definition.name,
        agentId: input.agentId,
        workspace: this.init.workspace,
        actionClass: definition.actionClass,
        requestedMode: input.requestedMode,
        effectiveMode: this.entryMode(definition.name, definition.actionClass, input, approved),
        arguments: freezeToolArguments(input.arguments),
        parentToken: input.parentToken ?? null,
        ...(input.ownerStep === undefined ? {} : { ownerStep: Object.freeze({ ...input.ownerStep }) }),
        ...(input.argumentCoercions === undefined ? {} : { argumentCoercions: input.argumentCoercions }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        ...(input.onApprovalWait === undefined ? {} : { onApprovalWait: input.onApprovalWait })
      };
      // Before entry, approval and guards (PXA-22): an invalid call is a failed call, recorded, never one anyone is asked about.
      const invalid = argumentSchemaError(definition.parameters, draft.arguments);
      if (invalid !== null) return this.recordUnresolved(input, definition.actionClass, thrownOutcome(invalid));

      // A journaled sub-call must be admitted before its bound gate can ask. Other paths keep their existing entry order.
      const deferEntry = this.init.journal !== undefined && this.authorizes(definition.actionClass)
        && draft.parentToken !== null && gate !== undefined;
      const authorization = deferEntry ? null : await this.enter(draft, input.authority, gate);
      const bound = authorization?.bound;
      let execution: ToolExecution = bound?.ok ? boundExecution(draft, bound) : draft;
      selectedDefinitions.set(execution, definition);
      selectedAvailability.set(execution, available);
      const release = await this.writeTurn(definition.actionClass, draft.signal);
      let outcome: ToolOutcome;
      try {
        outcome = release === null ? notDispatched()
          : this.init.journal !== undefined && this.authorizes(definition.actionClass)
          ? await this.runJournaled(this.init.journal, execution, definition.body, authorization,
            () => this.enter(draft, input.authority, gate), (fresh) => {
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
  private async enter(draft: ToolExecution, supplied: ToolAuthority | undefined, gate: BoundApprovalGate | undefined): Promise<CallAuthorization> {
    const managed = this.init.managedApproval?.(draft) ?? null;
    const authorizes = this.authorizes(draft.actionClass) || managed !== null;
    let authority = supplied;
    if (gate !== undefined && draft.parentToken !== null) {
      const early = await this.earlyGuardDenial(draft);
      if (early !== null) return { refused: early, context: null, bound: null, required: false };
      const intent = authorizes ? authorizationIntentFor(draft, this.init.authorizationContext?.()) : null;
      // An intent that cannot bind is not put to a human; the authorization stage denies it after the guards.
      const granted = intent?.ok === false ? undefined : await waitingOnApproval(draft, () => gate.ask(draft, intent)).catch((): null => null);
      if (granted === null) {
        return { refused: { stage: "approval", reason: "approval not granted for this sub-call", guardLabel: null },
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
    const required = managed ?? (gate !== undefined || (this.init.boundApprovalRequiredFor?.has(draft.actionClass) ?? false));
    return { refused: null, context, bound: bindAuthorization(draft, context), required };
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
    const raw = thrownOutcome(error);
    const output = (this.init.filters ?? []).reduce((text, filter) => filter(text, execution), raw.output);
    return output === raw.output ? raw : { ...raw, output };
  }

  /** The body's result after the output filters. A filter may rewrite output and nothing else. */
  private bodyOutcome(execution: ToolExecution, result: ToolBodyResult): ToolOutcome {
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
      ...(result.refusal === undefined ? {} : { refusal: result.refusal }),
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
      return this.bodyOutcome(execution, await body(execution));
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
    return this.dispatchJournaled(journal, execution, body, action);
  }

  /** Run the body after `started`, then record `completed` or `outcome_unknown`. Never retried, never replayed. */
  private async dispatchJournaled(journal: ActionJournal, execution: ToolExecution, body: ToolBody,
    action: (state: ReceiptState, evidenceComplete?: boolean) => NonNullable<ToolOutcome["action"]>): Promise<ToolOutcome> {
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
      settled = { result: await body(execution) };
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
    const early = await this.earlyGuardDenial(execution); if (early !== null) return denialOutcome(early);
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
