/**
 * Human-in-the-loop for tool calls, as a seam wrapper (plan P3.3, stage 4).
 *
 * WHAT THIS IS, AND WHAT IT IS NOT. It is the smallest honest thing that makes
 * the P3.3 exit criterion — "the loop has identity, context, and
 * human-in-the-loop" — true of a RUN rather than of a library: a tool seam that
 * asks `ctx.amcApproval` before it dispatches, and blocks the call until a
 * signed decision exists. It is NOT the P4.1 execution pipeline: there are no
 * pre-execute guards, no monotonic ordering rules, no nested tokens, and no
 * per-tool policy. P4.1 replaces this wrapper with the real pipeline, and the
 * approval step there is the same `ApprovalAsk` this one builds.
 *
 * DENIAL IS AN OUTCOME, NOT AN EXCEPTION. A refused call comes back as a normal
 * `ToolCallOutcome` with `outcome: "DENIED"` and `denied: true`, so the loop
 * writes the `tool/result` row it writes for every other call and the model gets
 * an answer it can act on. Throwing instead would end the turn as an error and
 * leave the model never learning that permission was the problem — the one fact
 * it needs in order to stop trying.
 *
 * A refusal has no authority. Detached sessions record it through the pipeline's
 * guarded denial path. No refusal may reach a tool body.
 *
 * AN APPROVAL BINDS THE CALL THAT RUNS (P1-02). Over a pipeline-backed seam, a
 * call in an authorized class is asked under the TOOL'S OWN signed class, about
 * its authorization intent: the normalized arguments' digest, the amount,
 * recipient, destination and resource, and the deployment digest. The granted
 * engine request goes to the pipeline through `authority`, and the pipeline
 * rechecks it against the exact call as the last step before the body. The gate
 * also binds itself to the pipeline, so every Code Mode sub-call is asked on its
 * own and no gated call in an authorized class runs without a signed approval.
 *
 * SCHEMAS AND EXECUTION MODE PASS STRAIGHT THROUGH. A gate that hid tools from
 * the model would be a different feature (and a worse one: the model would work
 * around a capability it cannot see instead of asking for it), and a gate that
 * forced every gated call exclusive would serialize work for a reason that has
 * nothing to do with the tools.
 */
import { AFTER_WEB } from "../enforce/ownChatInput.js";
import { NOBODY_TO_ASK, type BoundApprovalGate } from "../tools/toolPipelineTypes.js";
import type { AuthorizationIntentResult } from "../actions/authorize.js";
import { remarkSentence, saidSentence } from "../approvals/seam/denialWords.js";
import { managedApprovalRequirement } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { RECORD_TOOL_NAMES } from "../setup/startingRules.js";
import type { ApprovalMode } from "../approvals/approvalModes.js";
import type { ActionClass } from "../types.js";
import type {
  ApprovalAsk,
  ApprovalAskDisplay,
  ApprovalDecision,
  ApprovalRiskTier
} from "../approvals/seam/approvalSeamTypes.js";
import type { ToolSchema } from "../llm/request/requestSpec.js";
import type { AgentToolSeam, ToolCallOutcome, ToolCallRequest } from "./toolSeam.js";

/**
 * The part of the approval seam a gate uses.
 *
 * Narrowed to one method so BOTH the concrete `ApprovalSeam` and the composed
 * `amcApproval` facade satisfy it — the same reason `LoopLlm` is narrow, and the
 * reason this module can live outside src/kernel/ at all.
 */
export interface ToolApprovalSeam {
  request(ask: ApprovalAsk): Promise<ApprovalDecision>;
}

export interface ToolApprovalGateOptions {
  /** Detached Studio calls also require the signed surface rule and stop at the first unsuccessful call. */
  readonly detached?: true;
  /** Selects the signed policy rule: how many approvers, which roles, what TTL. */
  readonly actionClass: ActionClass;
  readonly riskTier: ApprovalRiskTier;
  /** Canonical tool names and classes supplied by reviewed MCP composition; native tools retain the configured fallback. */
  readonly reviewedActionClasses?: Readonly<Record<string, ActionClass>>;
  /**
   * Which tools are gated. OMITTED MEANS ALL OF THEM.
   *
   * The default is the strict one on purpose: a gate that had to be told what to
   * protect would leave every tool added after it was configured ungoverned, and
   * nobody would notice until the new tool ran unapproved. Naming tools here is
   * the operator's deliberate NARROWING, and it is visible in the composition.
   */
  readonly toolNames?: readonly string[];
  /**
   * Which action classes are gated (SH-SANDBOX-04 approval modes). OMITTED MEANS ALL OF THEM, like `toolNames`. A tool
   * whose class the seam cannot name is gated: an unknown class is never the ungated one.
   */
  readonly gatesClasses?: ReadonlySet<ActionClass>;
  /** Tools never asked about even when their class is gated (a mode's `ask_user`). */
  readonly exemptToolNames?: readonly string[];
  /**
   * `untrusted` asks before every step (`beforeEveryStep`): for one message, in a set-up and in the terminal alike. A person
   * answers each question, also one about reading: no signed exception and no yes for the chat answers it, and one yes is the least.
   */
  readonly mode?: ApprovalMode;
  /**
   * HP-28 (review M4): a person can answer a question this gate would not have asked, such as a PermissionRequest hook's
   * "ask" (a terminal or the chat approval channel). Absent: such an "ask" is refused at once instead of waiting.
   */
  readonly forcedQuestions?: boolean;
  /** Nobody is asked: the approval seam of this gate refuses at once what needs a yes (`--approval-mode refuse`). */
  readonly refuses?: true;
  /** Only a chat of AMC composes it: the signed rule that takes the question away before a command (src/rules/commandQuestions.ts). A chat that asks before everything has none. */
  readonly signedRule?: NonNullable<BoundApprovalGate["signedRule"]>;
  /** False in an editor: the reason of a yes there can be one that an operator set for every answer, so the AI does not get it as words of the person. */
  readonly remarks?: false;
}

/** A chat that asks before every step. */
const beforeEveryStep = ({ mode }: ToolApprovalGateOptions): boolean => mode === "untrusted";

/** Whether this call must be approved. Omitting both lists gates everything; a class nobody can name is gated; a class the organisation floor requires is always gated. */
export function isGated(options: ToolApprovalGateOptions, toolName: string, actionClass: ActionClass | null): boolean {
  // HP-22: a class the organisation floor requires approval for is always asked, whatever the gate narrows.
  if (managedApprovalRequirement(loadManagedState(), toolName, null, actionClass) !== null) return true;
  // One question for one start: the command inside job_start is asked about as bash, when this gate asks about bash.
  if (toolName === "job_start" && isGated(options, "bash", actionClass)) return false;
  if (options.exemptToolNames?.includes(toolName)) return false;
  // The tools that only write into the record of the chat change nothing that a yes could be about.
  if (beforeEveryStep(options) && actionClass === "READ_ONLY" && RECORD_TOOL_NAMES.includes(toolName)) return false;
  if (options.toolNames !== undefined && !options.toolNames.includes(toolName)) return false;
  return options.gatesClasses === undefined || actionClass === null || options.gatesClasses.has(actionClass);
}

/** What the model is told when permission was not granted. */
function refusalText(decision: ApprovalDecision, toolName: string): string {
  return (
    `[amc:approval] "${toolName}" was not approved (answer: ${decision.answer}, ` +
    `decided by: ${decision.answeredBy}). Reason: ${decision.reason} ` +
    `Approval id: ${decision.approvalId}.${saidSentence(decision.said)}`
  );
}

/** One question: about the authorization intent when the call has one, else about the raw call as before. */
async function ask(approval: ToolApprovalSeam, options: ToolApprovalGateOptions, call: {
  readonly callId: string; readonly toolName: string; readonly where: string; readonly signal?: AbortSignal;
  /** Only a chat that asks before every step asks about this call, and it only reads: then the rule for reading counts. */
  readonly onlyReads: boolean;
  readonly intent: AuthorizationIntentResult | null; readonly legacyPayload: Record<string, unknown>;
  readonly display: ApprovalAskDisplay; readonly mayStand?: boolean; readonly argumentCoercions?: ToolCallRequest["argumentCoercions"];
}): Promise<ApprovalDecision> {
  const intent = call.intent?.ok === true ? call.intent : null;
  const reviewed = options.reviewedActionClasses;
  const reviewedClass = reviewed && Object.hasOwn(reviewed, call.toolName) ? reviewed[call.toolName] : undefined;
  return approval.request({
    toolCallId: call.callId,
    toolName: call.toolName,
    // An authorized class is approved under its own signed rule; a grant under another class never matches it.
    actionClass: intent?.payload.actionClass ?? reviewedClass ?? (call.onlyReads ? "READ_ONLY" : options.actionClass),
    ...(options.detached ? { classFloor: options.actionClass, humanRequired: true as const } : beforeEveryStep(options) ? { humanRequired: true as const } : {}),
    riskTier: options.riskTier,
    question: intent === null ? `The agent wants to call "${call.toolName}" ${call.where}.` : `${intent.question} ${call.where}.${intent.afterWeb === undefined ? "" : ` ${AFTER_WEB}`}`,
    // Hashed into the engine request's `intentHash`, so the grant is bound to THESE facts and a later call with
    // different ones cannot spend it.
    intentPayload: intent?.payload ?? call.legacyPayload,
    ...(intent?.reviewFiles ? { reviewFiles: intent.reviewFiles } : {}),
    // Not hashed, not stored: what a person at a prompt is shown.
    display: intent?.afterWeb === undefined ? call.display : { ...call.display, afterWeb: true },
    ...(call.mayStand === true && options.detached !== true ? { mayStand: true as const } : {}),
    ...(call.argumentCoercions === undefined ? {} : { argumentCoercions: call.argumentCoercions }),
    // The turn's signal, so a cancelled turn withdraws the question instead of leaving a live grant behind.
    ...(call.signal === undefined ? {} : { signal: call.signal })
  });
}

/**
 * Gate a tool seam on the approval seam.
 *
 * @param inner - the seam that actually runs the tools.
 * @param approval - the composed approval seam; its `request` BLOCKS.
 * @param options - which action class the calls are decided under, and which
 * tools are gated.
 * @returns a seam with the same catalogue and an approval in front of `execute`.
 */
export function gateToolCallsOnApproval(
  inner: AgentToolSeam,
  approval: ToolApprovalSeam,
  options: ToolApprovalGateOptions
): AgentToolSeam {
  const classOf = (toolName: string, rawArguments?: string): ActionClass | null => {
    const reviewed = options.reviewedActionClasses;
    return reviewed && Object.hasOwn(reviewed, toolName) ? reviewed[toolName]! : inner.actionClassOf?.(toolName, rawArguments) ?? null;
  };
  const asks = (toolName: string, actionClass: ActionClass | null): boolean => isGated(options, toolName, actionClass) || (inner.needsPerson?.(toolName) ?? null) !== null;
  // A read that somebody else wants a person for (the organisation, the rules of the agent, a hook) keeps the stricter rule.
  const onlyReads = (toolName: string, actionClass: ActionClass | null): boolean => beforeEveryStep(options) && actionClass === "READ_ONLY"
    && (inner.needsPerson?.(toolName) ?? null) === null && managedApprovalRequirement(loadManagedState(), toolName, null, actionClass) === null
    && inner.extensionHooks?.handles?.("PermissionRequest", toolName) !== true;
  inner.bindApprovalGate?.({
    gates: (call) => asks(call.name, call.actionClass),
    ...(options.forcedQuestions === true ? { forcedQuestions: true } : {}),
    ...(options.signedRule === undefined || options.gatesClasses?.has("READ_ONLY") !== false ? {} : { signedRule: options.signedRule }),
    ask: async (execution, intent) => {
      const decision = await ask(approval, options, { callId: execution.callId, toolName: execution.name, onlyReads: onlyReads(execution.name, execution.actionClass), intent,
        where: execution.background === undefined ? `from inside the program of call ${execution.rootCallId}`
          : `in the background, for up to ${Math.ceil(execution.background.timeoutMs / 60_000)} minutes`, signal: execution.signal,
        legacyPayload: { toolName: execution.name, arguments: execution.arguments }, display: { arguments: execution.arguments,
          ...(execution.background === undefined ? {} : { backgroundMs: execution.background.timeoutMs }) } });
      if (execution.signal?.aborted) return null;
      if (decision.listChanged === true) return { listChanged: true };
      return decision.proceed ? { approvalRequestIds: decision.approvalRequestId === null ? [] : [decision.approvalRequestId] }
        : options.refuses ? { refused: ` ${decision.reason}` } : decision.said === undefined ? null : { refused: saidSentence(decision.said) };
    }
  });
  const cancelled = (): ToolCallOutcome => ({ outcome: "CANCELLED", content: "", exitCode: null, timedOut: false, denied: false });
  const gate: AgentToolSeam = {
    ...(inner.extensionHooks === undefined ? {} : { extensionHooks: inner.extensionHooks }),
    ...(inner.expectedToolsDigest === undefined ? {} : { expectedToolsDigest: inner.expectedToolsDigest }),
    ...(inner.supportsEffectGuard === true ? { supportsEffectGuard: true as const } : {}),
    ...(inner.harness === undefined ? {} : { harness: inner.harness }),
    ...(inner.shutdown === undefined ? {} : { shutdown: () => inner.shutdown!() }),
    ...(inner.recheckShellCleanup === undefined ? {} : { recheckShellCleanup: turn => inner.recheckShellCleanup!(turn) }),
    ...(inner.hasOwnedWork === undefined ? {} : { hasOwnedWork: () => inner.hasOwnedWork!() }),
    ...(inner.hasBackgroundWork === undefined ? {} : { hasBackgroundWork: () => inner.hasBackgroundWork!() }),
    ...(inner.prepareStep === undefined ? {} : { prepareStep: inner.prepareStep.bind(inner) }),
    ...(inner.recordUnofferedCall === undefined ? {} : { recordUnofferedCall: inner.recordUnofferedCall.bind(inner) }),
    ...(inner.actionClassOf === undefined ? {} : { actionClassOf: inner.actionClassOf.bind(inner) }),
    ...(inner.denialBeforeApproval === undefined ? {} : { denialBeforeApproval: (request: ToolCallRequest, gated?: boolean) => inner.denialBeforeApproval!(request, gated) }),
    ...(inner.coerceArguments === undefined ? {} : { coerceArguments: (request: ToolCallRequest) => inner.coerceArguments!(request) }),
    asksBeforeRunning: (toolName: string): boolean => asks(toolName, classOf(toolName)),
    ...(options.detached ? { stopOnToolFailure: true as const } : {}),
    schemas: (): readonly ToolSchema[] | null => inner.schemas(),
    executionMode: (request: ToolCallRequest): "parallel" | "exclusive" =>
      inner.executionMode(request),
    execute: async (request: ToolCallRequest): Promise<ToolCallOutcome> => {
      if (request.signal.aborted) return cancelled();
      // A call whose arguments cannot be read as one call (HP-14) fails in the pipeline; nobody is asked about it.
      if (request.argumentRefusal !== undefined) return inner.execute(request);
      const gated = asks(request.toolName, classOf(request.toolName, request.rawArguments)) && (inner.signedRule?.(request) ?? null) === null;
      // HP-28: a call no question covers is put to the PermissionRequest hooks, when there are any; "ask" puts it to a person.
      const asked = !gated && inner.supportsEffectGuard === true && inner.extensionHooks?.handles?.("PermissionRequest", request.toolName) === true
        ? await inner.denialBeforeApproval?.(request, false) ?? null : null;
      // Review M4: a hook's "ask" that nobody here can answer is refused at once; it never leaves a request pending.
      const forced = asked === "ask" && options.forcedQuestions !== true ? NOBODY_TO_ASK : asked;
      if (!gated && forced === null) return inner.execute(request);

      const intent = inner.authorizationIntent?.(request) ?? null;
      // A call whose intent cannot bind is not put to a human: the pipeline denies it with the reason.
      if (intent?.ok === false) return inner.execute(request);
      // UX-03: a call the automatic checks refuse is not put to a person. It still goes through `execute`, which records
      // the guards' refusal; its effect guard refuses too, so the call cannot run unasked if they change their answer.
      const early = forced ?? (inner.supportsEffectGuard === true ? await inner.denialBeforeApproval?.(request) ?? null : null);
      if (early !== null && early !== "ask") {
        // The pipeline records the early refusal as the call's denial; the effect guard is the backstop if a wrapper drops it.
        return inner.execute({ ...request, refusedBeforeApproval: early,
          beforeEffect: () => `not run: the automatic checks refused it before anyone was asked (${early.reason})` });
      }
      const decision = await ask(approval, options, { callId: request.callId, toolName: request.toolName, onlyReads: onlyReads(request.toolName, classOf(request.toolName, request.rawArguments)), intent,
        where: `during turn ${request.turn}, step ${request.step}`, signal: request.signal,
        // Without an intent, the model's own arguments, verbatim.
        legacyPayload: { toolName: request.toolName, rawArguments: request.rawArguments }, display: { rawArguments: request.rawArguments },
        // Never in a chat that asks before everything (no list means all kinds), nor where a hook or a rule asked for a person.
        mayStand: forced !== "ask" && options.gatesClasses !== undefined && !options.gatesClasses.has("READ_ONLY") && (inner.needsPerson?.(request.toolName) ?? null) === null
          && managedApprovalRequirement(loadManagedState(), request.toolName, null, classOf(request.toolName, request.rawArguments)) === null,
        ...(request.argumentCoercions === undefined ? {} : { argumentCoercions: request.argumentCoercions }) });

      if (request.signal.aborted) return cancelled();
      // Nothing was granted. The call starts from the top: a new rule lets it run or stops it, or the person is asked again.
      if (decision.listChanged === true) return gate.execute(request);
      if (!decision.proceed) {
        if (options.detached && inner.supportsEffectGuard) {
          const reason = decision.answer === "deny" ? "approval denied" : "approval unavailable";
          // Identical refusal path to preflight, with a second, always-denying guard immediately before any effect.
          await inner.execute({ ...request, refusedBeforeApproval: { stage: "approval", guardLabel: null, reason },
            beforeEffect: () => reason });
        }
        return {
          outcome: "DENIED",
          content: refusalText(decision, request.toolName),
          exitCode: null,
          timedOut: false,
          denied: true
        };
      }
      // The only place a top-level call gains authority: after a grant, naming the engine request that granted it.
      const outcome = await inner.execute({ ...request,
        authority: { approvalRequestIds: decision.approvalRequestId === null ? [] : [decision.approvalRequestId] } });
      if (decision.said === undefined || options.remarks === false) return outcome;
      const remark = remarkSentence(decision.said), text = typeof outcome.content === "string";
      // The words of a refusal stay first: people and pages read there why the step did not run.
      const parts = outcome.denied ? [outcome.content, "\n", remark] : [remark, outcome.content];
      return { ...outcome, content: text ? parts.join("") : Buffer.concat(parts.map((part) => Buffer.from(part as string))) };
    }
  };
  return gate;
}
