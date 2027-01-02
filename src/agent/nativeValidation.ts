import { randomUUID, createHash } from "node:crypto";
import { beginFileCheck, fileCheckArguments, fileExpectation } from "../tools/builtin/fileAcceptance.js";
import type { SessionService } from "../session/sessionService.js";
import type { AgentToolSeam, ToolCallOutcome } from "./toolSeam.js";

/** HL-11: check layers in run order. A check with no layer counts as `runtime`. */
const CHECK_LAYERS = ["static", "runtime", "system"] as const;
type CheckLayer = typeof CHECK_LAYERS[number];
const layerRank = (check: { readonly layer?: CheckLayer }): number => CHECK_LAYERS.indexOf(check.layer ?? "runtime");
/** HL-11: the reason a check carries when it was not run because a check in a lower layer failed. */
const EARLIER_LAYER_FAILED = "earlier-layer-failed";
export const skippedForLayer = (check: Pick<NativeValidationCheckResult, "status" | "reason">): boolean =>
  check.status === "unavailable" && check.reason === EARLIER_LAYER_FAILED;

/** HL-11: a check's `fix` line: 1 to 500 characters, not only spaces, no control characters (the rule for `title`). Shared by the schema and the freeze. */
export const validCheckFix = (fix: unknown): boolean => typeof fix === "string" && fix.trim() !== "" && fix.length <= 500 && !/[\x00-\x1f\x7f]/.test(fix);

/** Operator-selected public checks; not instructions or tools selected by a model. */
export interface NativeValidationCheck {
  readonly id: string;
  readonly title: string;
  readonly command: string;
  readonly timeoutMs: number;
  readonly layer?: CheckLayer;
  /** HL-11: a line from the signed check list telling the model how to fix a failure. */
  readonly fix?: string;
}
/** Explicit operator opt-in. Limits admit reported usage; they cannot guarantee future provider pricing. */
export interface NativeValidationRepairPolicy {
  readonly maxRounds: number;
  readonly maxRequests: number;
  readonly maxTokens: number;
  readonly timeoutMs: number;
  readonly allowedEditPaths: readonly string[];
  readonly maxCostUsd?: number;
}
export interface NativeValidationPlan {
  readonly configSha256: string;
  readonly repair?: NativeValidationRepairPolicy;
  readonly checks: readonly NativeValidationCheck[];
}
export type NativeValidationStatus = "not-requested" | "pending" | "passed" | "failed" | "unavailable";
export interface NativeValidationCheckResult {
  readonly id: string;
  readonly title: string;
  readonly status: Exclude<NativeValidationStatus, "not-requested">;
  readonly callId: string | null;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly reason: string | null;
  readonly outputEventId: string | null;
}
export interface NativeValidationResult {
  readonly status: NativeValidationStatus;
  readonly turn: number | null;
  readonly configSha256: string | null;
  readonly checks: readonly NativeValidationCheckResult[];
}

/** Snapshot the reviewed plan before any prompt executes. No file discovery or grants. */
export function freezeNativeValidationPlan(plan: NativeValidationPlan): NativeValidationPlan {
  if (plan === null || typeof plan !== "object" || Array.isArray(plan)) throw new Error("Invalid native validation plan.");
  const { configSha256, checks: requestedChecks, repair: requestedRepair } = plan;
  if (typeof configSha256 !== "string" || !/^[a-f0-9]{64}$/.test(configSha256)
    || !Array.isArray(requestedChecks) || requestedChecks.length < 1 || requestedChecks.length > 8) throw new Error("Invalid native validation plan.");
  const ids = new Set<string>();
  const checks: NativeValidationCheck[] = [];
  for (let index = 0; index < requestedChecks.length; index += 1) {
    // Sparse or inherited slots are not selected checks; never skip or fill them.
    if (!Object.hasOwn(requestedChecks, index)) throw new Error("Invalid native validation check.");
    const check = requestedChecks[index];
    if (check === null || typeof check !== "object" || Array.isArray(check)) throw new Error("Invalid native validation check.");
    const { id, title, command, timeoutMs, layer, fix } = check;
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || ids.has(id)
      || typeof title !== "string" || !title.trim() || title.length > 160 || /[\x00-\x1f\x7f]/.test(title)
      || typeof command !== "string" || !command.trim() || Buffer.byteLength(command) > 8192 || command.includes("\0")
      || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000
      || (layer !== undefined && !CHECK_LAYERS.includes(layer)) || (index > 0 && layerRank(check) < layerRank(checks[index - 1]!))
      || (fix !== undefined && !validCheckFix(fix))) throw new Error("Invalid native validation check.");
    ids.add(id);
    fileExpectation(command);
    checks.push(Object.freeze({ id, title, command, timeoutMs, ...(layer === undefined ? {} : { layer }), ...(fix === undefined ? {} : { fix }) }));
  }
  const repair = requestedRepair === undefined ? undefined : freezeNativeValidationRepairPolicy(requestedRepair);
  return Object.freeze({ configSha256, checks: Object.freeze(checks), ...(repair === undefined ? {} : { repair }) });
}

export function freezeNativeValidationRepairPolicy(policy: NativeValidationRepairPolicy): NativeValidationRepairPolicy {
  if (policy === null || typeof policy !== "object" || Array.isArray(policy)) throw new Error("Invalid native validation repair policy.");
  const { maxRounds, maxRequests, maxTokens, timeoutMs, allowedEditPaths, maxCostUsd } = policy;
  const paths = Array.isArray(allowedEditPaths) ? Array.from(allowedEditPaths) : [];
  if (Object.keys(policy).some(key => !["maxRounds", "maxRequests", "maxTokens", "timeoutMs", "allowedEditPaths", "maxCostUsd"].includes(key))
    || !Number.isSafeInteger(maxRounds) || maxRounds < 0 || maxRounds > 8
    || !Number.isSafeInteger(maxRequests) || maxRequests < 1 || maxRequests > 64
    || !Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 1_000_000
    || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000
    || !Array.isArray(allowedEditPaths) || paths.length < 1 || paths.length > 32
    || new Set(paths).size !== paths.length
    || paths.some(path => typeof path !== "string" || !path.trim() || path.length > 1024 || /[\x00-\x1f\x7f]/.test(path))
    || (maxCostUsd !== undefined && (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0))) throw new Error("Invalid native validation repair policy.");
  return Object.freeze({ maxRounds, maxRequests, maxTokens, timeoutMs, allowedEditPaths: Object.freeze(paths), ...(maxCostUsd === undefined ? {} : { maxCostUsd }) });
}

export function validationCheckPending(check: Pick<NativeValidationCheck, "id" | "title">): NativeValidationCheckResult {
  return { id: check.id, title: check.title, status: "pending", callId: null, exitCode: null, timedOut: false, reason: null, outputEventId: null };
}
export function validationAggregate(checks: readonly NativeValidationCheckResult[]): Exclude<NativeValidationStatus, "not-requested"> {
  if (checks.some(check => check.status === "failed")) return "failed";
  if (checks.some(check => check.status === "pending")) return "pending";
  if (checks.some(check => check.status === "unavailable") || checks.length === 0) return "unavailable";
  return "passed";
}

interface ValidationTurnInput {
  readonly session: SessionService;
  readonly tools: Pick<AgentToolSeam, "execute" | "supportsEffectGuard">;
  readonly plan: NativeValidationPlan;
  readonly turn: number;
  readonly signal: AbortSignal;
  readonly abandonGraceMs: number;
  readonly round?: number;
  /** HL-08: the baseline run before a turn's first change records under its own kind, which the status ignores. HL-10: so do goal checks. */
  readonly kind?: "native-validation" | "native-verify-baseline" | "native-goal-check";
}

/**
 * Calls the validation path itself is running right now, by call id, with the check's title (HP-04 review). An approval
 * prompt labels a call as AMC's configured check only from this map, which only this module writes, never from the
 * call id's text or the command: a model call cannot get the label whatever it names itself or runs.
 */
const runningChecks = new Map<string, string>();
/** The approval-raised IPC field for a call: `{ harnessCheck: title }` only while the validation path runs that call. */
export function harnessCheckLabel(callId: string): { readonly harnessCheck?: string } {
  const title = runningChecks.get(callId);
  return title === undefined ? {} : { harnessCheck: title };
}

/** Evidence-only validation: never adds an invented assistant call to the conversation. */
export class NativeValidationTurn {
  private readonly checks: NativeValidationCheckResult[];
  private finished = false;
  constructor(private readonly input: ValidationTurnInput) {
    this.checks = input.plan.checks.map(validationCheckPending);
    this.record("requested", { checks: this.checks.map(({ id, title }) => ({ id, title })) });
  }

  private record(phase: string, meta: Record<string, unknown>, payload = ""): string {
    return this.input.session.recordProjectedEvidence({ eventType: "audit", payload, meta: {
      kind: this.input.kind ?? "native-validation", version: 1, ...(this.input.round === undefined ? {} : { round: this.input.round }), phase, turn: this.input.turn, configSha256: this.input.plan.configSha256, ...meta
    } }).eventId;
  }

  get results(): readonly NativeValidationCheckResult[] { return this.checks; }

  /** Only a normal completed model turn or bounded repair reaches this method. */
  async run(step: number): Promise<void> {
    let failedLayer = Infinity;
    for (let index = 0; index < this.input.plan.checks.length; index++) {
      this.input.signal.throwIfAborted();
      const check = this.input.plan.checks[index]!;
      // HL-11: once a layer has a failure, checks in later layers are not run (they finish unavailable, earlier-layer-failed).
      if (layerRank(check) > failedLayer) { this.finish(EARLIER_LAYER_FAILED); return; }
      const callId = `validation-${randomUUID()}`;
      this.checks[index] = { ...this.checks[index]!, callId };
      const file = fileExpectation(check.command);
      const toolName = file ? "fs.read" : "bash";
      const rawArguments = JSON.stringify(file ? fileCheckArguments(file.path) : { command: check.command, timeoutMs: check.timeoutMs });
      this.record("check-start", { checkId: check.id, callId, toolName, argumentsSha256: createHash("sha256").update(rawArguments).digest("hex"),
        ...(file ? { expectedSha256: file.expected } : {}) });
      const finishRead = file ? beginFileCheck({ workspace: this.input.session.workspace, sessionId: this.input.session.sessionId,
        turn: this.input.turn, step, callId, path: file.path }) : undefined;
      runningChecks.set(callId, check.title);
      let outcome: ToolCallOutcome;
      let observed: string | undefined;
      try { outcome = await boundedCheck(this.input, callId, toolName, rawArguments, step, check.timeoutMs); }
      finally { observed = finishRead?.(); runningChecks.delete(callId); }
      if (file) {
        const matched = observed === file.expected;
        const valid = observed !== undefined && outcome.outcome === "OK" && !outcome.denied && !outcome.timedOut;
        outcome = { ...outcome, exitCode: valid ? (matched ? 0 : 1) : null, content: !valid ? "File comparison unavailable."
          : matched ? "The file matches the expected SHA-256 digest." : "The file differs from the expected SHA-256 digest." };
      }
      const cancelled = this.input.signal.aborted || outcome.outcome === "CANCELLED";
      const knownExit = typeof outcome.exitCode === "number" && Number.isInteger(outcome.exitCode);
      const status = cancelled || outcome.denied || outcome.timedOut || !knownExit || outcome.outcome === "TOOL_OUTCOME_UNKNOWN"
        ? "unavailable" : outcome.exitCode !== 0 ? "failed" : outcome.outcome === "OK" ? "passed" : "unavailable";
      const dayLimit = outcome.denied && String(outcome.content).includes("daily tool budget exhausted"); // dailyToolBudgetRefusal
      const reason = cancelled ? "cancelled" : dayLimit ? "day-limit" : outcome.denied ? "execution-denied" : outcome.timedOut ? "deadline-exceeded"
        : !knownExit || outcome.outcome === "TOOL_OUTCOME_UNKNOWN" ? "execution-unavailable" : status === "failed" ? "nonzero-exit" : status === "passed" ? null : "execution-unavailable";
      const result: NativeValidationCheckResult = { id: check.id, title: check.title, status, callId,
        exitCode: knownExit ? outcome.exitCode : null, timedOut: outcome.timedOut, reason, outputEventId: null };
      const outputEventId = this.record("check-result", { checkId: check.id, callId, status, exitCode: result.exitCode,
        timedOut: result.timedOut, reason, toolOutcome: outcome.outcome, ...(observed ? { observedSha256: observed } : {}) },
        typeof outcome.content === "string" ? outcome.content : outcome.content.toString("utf8"));
      this.checks[index] = { ...result, outputEventId };
      if (status === "failed") failedLayer = Math.min(failedLayer, layerRank(check));
      this.input.signal.throwIfAborted();
      // An unresolved/cancelled process must not overlap a later check.
      if (status === "unavailable") break;
    }
    this.finish("prior-check-unavailable");
  }

  /** Also called from the turn's finally, so unexecuted selected checks never look passed. */
  finish(reason: string): void {
    if (this.finished) return;
    for (let index = 0; index < this.checks.length; index++) {
      const check = this.checks[index]!;
      if (check.status === "pending") this.checks[index] = { ...check, status: "unavailable", reason };
    }
    this.record("finished", { status: validationAggregate(this.checks), checks: this.checks });
    this.finished = true;
  }
}

/**
 * Bound execution and cancellation waiting without claiming an unobserved outcome. The time of a check begins with its
 * start. A person who thinks about the yes for longer than that still gets the whole check.
 */
async function boundedCheck(input: ValidationTurnInput, callId: string, toolName: string, rawArguments: string, step: number, timeoutMs: number): Promise<ToolCallOutcome> {
  let expires = Infinity;
  const abort = new AbortController();
  let timeout = false;
  let grace: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let abandon!: (outcome: ToolCallOutcome) => void;
  const abandoned = new Promise<ToolCallOutcome>(resolve => { abandon = resolve; });
  const stop = (): void => {
    if (abort.signal.aborted) return;
    abort.abort(input.signal.reason ?? new Error("Native validation deadline exceeded."));
    grace = setTimeout(() => abandon({ outcome: "TOOL_OUTCOME_UNKNOWN", content: "Validation stopped waiting; execution outcome is unknown.", exitCode: null, timedOut: timeout, denied: false }), Math.max(0, input.abandonGraceMs));
  };
  const begin = (): null => {
    if (deadline === undefined && !abort.signal.aborted) {
      expires = performance.now() + timeoutMs;
      deadline = setTimeout(() => { timeout = true; stop(); }, timeoutMs);
    }
    return null;
  };
  input.signal.addEventListener("abort", stop, { once: true });
  // Only a seam with the effect guard says when a call really starts, after every wait for a person.
  const saysStart = input.tools.supportsEffectGuard === true;
  if (input.signal.aborted) stop(); else if (!saysStart) begin();
  try {
    const execution = Promise.resolve().then(() => {
      if (performance.now() >= expires) { timeout = true; stop(); }
      if (abort.signal.aborted) return { outcome: "CANCELLED", content: "Validation was cancelled before dispatch.", exitCode: null, timedOut: timeout, denied: false } as const;
      return input.tools.execute({ callId, toolName, rawArguments, sessionId: input.session.sessionId,
        turn: input.turn, step, parentToken: null, dispatch: "native", signal: abort.signal, ...(saysStart ? { beforeEffect: begin } : {}) });
    }).catch((): ToolCallOutcome => ({ outcome: "TOOL_OUTCOME_UNKNOWN", content: "The validation execution seam failed; no outcome can be established.", exitCode: null, timedOut: timeout, denied: false }));
    const result = await Promise.race([execution, abandoned]);
    // Synchronous file work can finish its promise before the timer has a chance to run.
    return timeout || performance.now() >= expires ? { ...result, timedOut: true } : result;
  } finally {
    input.signal.removeEventListener("abort", stop);
    clearTimeout(deadline); clearTimeout(grace);
  }
}
