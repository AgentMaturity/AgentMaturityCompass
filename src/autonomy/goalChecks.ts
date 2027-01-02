/**
 * HL-10: goal rounds that stop on evidence. The parent runs the run's check plan (the `--validate` selection, else the
 * signed `tools.afterEdits.checks`) through NativeValidationTurn on its own session and tool seam, inside a turn the
 * parent opens for the check with the session's public turn methods: the approval gate can only ask inside an open
 * turn. Hands-off paths are compared by digest: detection only, nothing prevents the write.
 */
import { createHash } from "node:crypto";
import { lstatSync, readSync } from "node:fs";
import { join } from "node:path";
import { readEventPayload } from "../session/eventPayload.js";
import type { SessionService } from "../session/sessionService.js";
import { isPlainRelativePath, readContainedStream } from "../utils/containedFs.js";
import { checkFeedback, outputTail } from "../agent/checkFeedback.js";
import { skippedForLayer, NativeValidationTurn, type NativeValidationCheckResult, type NativeValidationPlan } from "../agent/nativeValidation.js";
import type { AgentToolSeam } from "../agent/toolSeam.js";
import { resolveVerifyOnStop, workspaceAfterEditChecks } from "../agent/verifyOnStop.js";
import { compareWatch, recordWatchChange, takeWatchSnapshot } from "../agent/verifyWatch.js";
import { DEFAULT_AGENT_LOOP_CONFIG } from "../agent/loopTypes.js";
import type { RoundCheckResult, RoundSummary } from "./goalRounds.js";

/** The kind of every row a goal check writes; verify-on-stop and the `--validate` projection read other kinds. */
const GOAL_CHECK_KIND = "native-goal-check";
const SAME_FAILURE_ROUNDS = 3;
const DIGEST_OUTPUT_BYTES = 4096;
const ISO_TIMESTAMP = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g;
/** A number directly followed by a time unit (a duration); bare numbers such as failure counts are kept. */
const DURATION = /\d+(?:\.\d+)?\s?(?:seconds|secs|sec|min|ms|s|m)\b/g;
export const SAME_FAILURE_REASON = "the failing checks, their exit codes, timed-out flags and the last 4096 bytes of each one's normalised output were equal three rounds running";

type CheckSession = Pick<SessionService, "workspace" | "readEvents" | "recordProjectedEvidence" | "startTurn" | "endTurn" | "sealTurn">;
interface CheckRun { readonly session: CheckSession; readonly tools: Pick<AgentToolSeam, "execute" | "supportsEffectGuard">; readonly signal: AbortSignal; readonly abandonGraceMs: number }

/** sha256 over each failing check's id, exit code, timed-out flag and the last 4096 bytes of its normalised output. */
function failureDigest(failures: readonly { readonly id: string; readonly exitCode: number | null; readonly timedOut: boolean; readonly output: string }[]): string {
  const parts = failures.map(failure => {
    const normalised = failure.output.replace(ISO_TIMESTAMP, "<time>").replace(DURATION, "<duration>").replace(/\s+/g, " ");
    return { id: failure.id, exitCode: failure.exitCode, timedOut: failure.timedOut, output: outputTail(Buffer.from(normalised, "utf8"), DIGEST_OUTPUT_BYTES) };
  });
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/**
 * Null for a plain relative workspace path that is a regular file or missing, else why it is refused. Each existing
 * segment is checked with lstat, so a symlink (the path or a parent) and a directory are refused.
 */
export function handsOffPathProblem(workspace: string, path: string): string | null {
  const quoted = JSON.stringify(path);
  if (!isPlainRelativePath(path)) return `--goal-hands-off ${quoted} is not a plain relative path inside the workspace (name segments of letters, digits, ".", "_" or "-" joined by "/"; no globs, no "..", not absolute)`;
  const parts = path.split("/");
  for (let index = 0; index < parts.length; index++) {
    let stat;
    try { stat = lstatSync(join(workspace, ...parts.slice(0, index + 1))); } catch { return null; } // missing from here on: recorded as missing
    if (stat.isSymbolicLink()) return `--goal-hands-off ${quoted}: ${JSON.stringify(parts.slice(0, index + 1).join("/"))} is a symlink, which is never followed`;
    if (index === parts.length - 1 && stat.isDirectory()) return `--goal-hands-off ${quoted} is a directory; name files`;
  }
  return null;
}

/** Per path: the sha256 of a regular file, "missing", or "not-a-regular-file" (a symlink is never followed). */
export function snapshotHandsOff(workspace: string, paths: readonly string[]): ReadonlyMap<string, string> {
  return new Map(paths.map(path => {
    try {
      return [path, readContainedStream(workspace, path, fd => hashDescriptor(fd)) ?? "missing"];
    } catch { return [path, "not-a-regular-file"]; }
  }));
}

function hashDescriptor(fd: number): string {
  const hash = createHash("sha256"), chunk = Buffer.alloc(65_536);
  for (let read = readSync(fd, chunk); read > 0; read = readSync(fd, chunk)) hash.update(chunk.subarray(0, read));
  return hash.digest("hex");
}

/**
 * Open a root turn, run the plan in it through NativeValidationTurn, decide inside the turn, close and seal it. The
 * turn ends cancelled when the run was cancelled, as an error when the check threw or timed out, else complete. A
 * throw while cancelled is passed on, so the driver stops cancelled.
 */
async function runInRootTurn(run: CheckRun, plan: NativeValidationPlan,
  decide: (turn: number, results: readonly NativeValidationCheckResult[], thrown: unknown) => RoundCheckResult): Promise<RoundCheckResult> {
  const { turn } = run.session.startTurn({ trigger: "followup" });
  let thrown: unknown = null, results: readonly NativeValidationCheckResult[] = [];
  try {
    try {
      const check = new NativeValidationTurn({ session: run.session as SessionService, tools: run.tools, plan, turn, signal: run.signal, abandonGraceMs: run.abandonGraceMs, kind: GOAL_CHECK_KIND });
      try { await check.run(1); } finally { check.finish(run.signal.aborted ? "cancelled" : "goal-check-ended"); results = check.results; }
    } catch (error) { thrown = error ?? new Error("the check failed"); }
    const decision = decide(turn, results, thrown);
    if (thrown !== null && run.signal.aborted) throw thrown;
    return decision;
  } finally {
    run.session.endTurn(run.signal.aborted ? { reason: "cancelled", cause: { kind: "user" } }
      : thrown !== null || results.some(result => result.timedOut) ? { reason: "error" } : { reason: "complete" });
    run.session.sealTurn();
  }
}

const outputOf = (session: CheckSession, result: NativeValidationCheckResult): string => {
  const row = session.readEvents().find(candidate => candidate.id === result.outputEventId);
  const payload = row === undefined ? null : readEventPayload(session.workspace, row);
  return payload?.status === "ok" ? payload.bytes.toString("utf8") : "";
};

interface GoalCheckOptions {
  readonly workspace: string;
  readonly session: CheckSession;
  readonly tools: Pick<AgentToolSeam, "execute" | "supportsEffectGuard">;
  readonly validation?: NativeValidationPlan;
  readonly verifyOnStop?: false;
  readonly handsOff?: readonly string[];
  /** Hands-off files that a person took as they are now, each with its fingerprint at the start of an earlier goal. */
  readonly handsOffTaken?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly abandonGraceMs?: number;
}

/** The goal run's check plan: the `--validate` selection, else the signed afterEdits checks unless the operator turned checks off. */
export const goalCheckPlan = (options: Pick<GoalCheckOptions, "workspace" | "validation" | "verifyOnStop">): NativeValidationPlan | null =>
  options.validation ?? (options.verifyOnStop === false ? null : workspaceAfterEditChecks(options.workspace));

/** The `afterRound` of a goal run, or nothing when it has no plan and no hands-off path. Hands-off paths are hashed now, before round 1. */
export function goalRoundChecks(options: GoalCheckOptions): { readonly afterRound?: (summary: RoundSummary) => Promise<RoundCheckResult> } {
  const plan = goalCheckPlan(options), handsOff = options.handsOff ?? [];
  if (plan === null && handsOff.length === 0) return {};
  const run: CheckRun = { session: options.session, tools: options.tools, signal: options.signal ?? new AbortController().signal,
    abandonGraceMs: options.abandonGraceMs ?? DEFAULT_AGENT_LOOP_CONFIG.toolAbandonGraceMs };
  const before = snapshotHandsOff(options.workspace, handsOff);
  if (handsOff.length > 0) record(run.session, { phase: "hands-off-snapshot", paths: Object.fromEntries(before) });
  const taken = Object.entries(options.handsOffTaken ?? {});
  if (taken.length > 0) record(run.session, { phase: "hands-off-taken", paths: Object.fromEntries(taken.map(([path, earlier]) => [path, { earlier, now: before.get(path) }])) });
  // The files that the signed list watches, for example tests. No turn of the driver runs between the rounds, so each round is compared here.
  const watch = plan === null || options.validation !== undefined ? undefined : resolveVerifyOnStop(options.workspace, false, undefined).watch;
  let seen = watch === undefined ? null : takeWatchSnapshot(options.workspace, watch);
  const digests: string[] = [];
  const handsOffChange = (round: number): RoundCheckResult | null => {
    const now = snapshotHandsOff(options.workspace, handsOff);
    const changed = handsOff.find(path => now.get(path) !== before.get(path));
    return changed === undefined ? null : { status: "failed", reason: `hands-off path ${JSON.stringify(changed)} changed in round ${round}` };
  };
  return { afterRound: async ({ round }) => {
    if (plan === null) {
      const change = handsOffChange(round);
      if (change !== null) record(run.session, { phase: "round-decision", round, decision: "failed", reason: (change as { reason: string }).reason });
      return change ?? "continue";
    }
    // The hands-off compare runs after the checks and before the decision, so a check that changed a file is caught too.
    return runInRootTurn(run, plan, (turn, results, thrown) => {
      if (watch !== undefined && seen !== null) {
        const now = takeWatchSnapshot(options.workspace, watch), watched = compareWatch(seen, now);
        if (watched !== null) recordWatchChange(run.session, turn, seen, now, watched);
        seen = now;
      }
      const change = run.signal.aborted ? null : handsOffChange(round);
      const decision: RoundCheckResult = run.signal.aborted ? { status: "unavailable", reason: "cancelled" }
        : change ?? (thrown !== null ? { status: "unavailable", reason: `the check could not run after round ${round}: ${thrown instanceof Error ? thrown.message : String(thrown)}` }
          : decide(run.session, plan, results, round, digests));
      const status = run.signal.aborted ? "cancelled" : typeof decision === "string" ? decision : decision.status;
      record(run.session, { phase: "round-decision", turn, round, decision: status, configSha256: plan.configSha256,
        ...(change !== null ? { reason: (change as { reason: string }).reason } : {}), ...(change === null && (status === "continue" || status === "failed") ? { failureDigest: digests.at(-1) } : {}) });
      return decision;
    });
  } };
}

function decide(session: CheckSession, plan: NativeValidationPlan, results: readonly NativeValidationCheckResult[], round: number, digests: string[]): RoundCheckResult {
  const notRun = results.find(result => result.status !== "passed" && result.status !== "failed" && !skippedForLayer(result));
  if (notRun !== undefined) return { status: "unavailable", reason: `check ${notRun.id} could not run (${notRun.reason ?? "unknown"}) after round ${round}` };
  const failed = results.filter(result => result.status === "failed");
  if (failed.length === 0) return "complete";
  digests.push(failureDigest(failed.map(result => ({ id: result.id, exitCode: result.exitCode, timedOut: result.timedOut, output: outputOf(session, result) }))));
  const last = digests.slice(-SAME_FAILURE_ROUNDS);
  if (last.length === SAME_FAILURE_ROUNDS && last.every(digest => digest === last[0])) {
    return { status: "failed", reason: SAME_FAILURE_REASON };
  }
  return { status: "continue", feedback: "The workspace's checks failed after the previous round. Do not claim they pass unless they do. "
    + checkFeedback(session as SessionService, plan, results) };
}

function record(session: CheckSession, meta: Record<string, unknown>): void {
  session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { kind: GOAL_CHECK_KIND, version: 1, ...meta } });
}
