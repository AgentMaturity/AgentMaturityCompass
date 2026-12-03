/**
 * HL-10: goal rounds that stop on evidence. After each round the parent runs the run's check plan (the `--validate`
 * selection, else the signed `tools.afterEdits.checks`) through NativeValidationTurn on its own session and tool seam,
 * inside a turn the parent opens for the check with the session's public turn methods: the approval gate can only ask
 * inside an open turn. Hands-off paths are compared by digest after each round: detection only, nothing prevents the write.
 */
import { createHash } from "node:crypto";
import { readSync } from "node:fs";
import { readEventPayload } from "../session/eventPayload.js";
import type { SessionService } from "../session/sessionService.js";
import { isPlainRelativePath, readContainedStream } from "../utils/containedFs.js";
import { checkFeedback, outputTail } from "../agent/checkFeedback.js";
import { skippedForLayer, NativeValidationTurn, type NativeValidationCheckResult, type NativeValidationPlan } from "../agent/nativeValidation.js";
import type { AgentToolSeam } from "../agent/toolSeam.js";
import { workspaceAfterEditChecks } from "../agent/verifyOnStop.js";
import { DEFAULT_AGENT_LOOP_CONFIG } from "../agent/loopTypes.js";
import type { RoundCheckResult, RoundSummary } from "./goalRounds.js";

/** The kind of every row a goal check writes; verify-on-stop and the `--validate` projection read other kinds. */
const GOAL_CHECK_KIND = "native-goal-check";
const SAME_FAILURE_ROUNDS = 3;
const DIGEST_OUTPUT_BYTES = 4096;
const ISO_TIMESTAMP = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g;

type CheckSession = Pick<SessionService, "workspace" | "readEvents" | "recordProjectedEvidence" | "startTurn" | "endTurn" | "sealTurn">;
interface CheckRun { readonly session: CheckSession; readonly tools: Pick<AgentToolSeam, "execute">; readonly signal: AbortSignal; readonly abandonGraceMs: number }

/** sha256 over each failing check's id, exit code, timed-out flag and the last 4096 bytes of its normalised output. */
export function failureDigest(failures: readonly { readonly id: string; readonly exitCode: number | null; readonly timedOut: boolean; readonly output: string }[]): string {
  const parts = failures.map(failure => {
    const normalised = failure.output.replace(ISO_TIMESTAMP, "<time>").replace(/\d{3,}/g, "<n>").replace(/\s+/g, " ");
    return { id: failure.id, exitCode: failure.exitCode, timedOut: failure.timedOut, output: outputTail(Buffer.from(normalised, "utf8"), DIGEST_OUTPUT_BYTES) };
  });
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Null for a plain relative workspace path (no glob, no `..`, not absolute), else why it is refused. */
export function handsOffPathProblem(path: string): string | null {
  return isPlainRelativePath(path) ? null
    : `--goal-hands-off ${JSON.stringify(path)} is not a plain relative path inside the workspace (name segments of letters, digits, ".", "_" or "-" joined by "/"; no globs, no "..", not absolute)`;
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

/** Open a root turn, run the plan in it through NativeValidationTurn, close and seal the turn. */
async function runInRootTurn(run: CheckRun, plan: NativeValidationPlan, after: (turn: number, results: readonly NativeValidationCheckResult[]) => void):
  Promise<readonly NativeValidationCheckResult[]> {
  const { turn } = run.session.startTurn({ trigger: "followup" });
  try {
    const check = new NativeValidationTurn({ session: run.session as SessionService, tools: run.tools, plan, turn, signal: run.signal, abandonGraceMs: run.abandonGraceMs, kind: GOAL_CHECK_KIND });
    try { await check.run(1); } finally { check.finish(run.signal.aborted ? "cancelled" : "goal-check-ended"); }
    after(turn, check.results);
    return check.results;
  } finally {
    run.session.endTurn(run.signal.aborted ? { reason: "cancelled", cause: { kind: "user" } } : { reason: "complete" });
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
  readonly tools: Pick<AgentToolSeam, "execute">;
  readonly validation?: NativeValidationPlan;
  readonly verifyOnStop?: false;
  readonly handsOff?: readonly string[];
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
  const digests: string[] = [];
  return { afterRound: async ({ round }) => {
    const now = snapshotHandsOff(options.workspace, handsOff);
    const changed = handsOff.find(path => now.get(path) !== before.get(path));
    if (changed !== undefined) {
      record(run.session, { phase: "round-decision", round, decision: "failed", handsOffChanged: changed });
      return { status: "failed", reason: `hands-off path ${JSON.stringify(changed)} changed in round ${round}` };
    }
    if (plan === null) return "continue";
    let decision: RoundCheckResult = "complete";
    await runInRootTurn(run, plan, (turn, results) => {
      decision = decide(run.session, plan, results, round, digests);
      const status = typeof decision === "string" ? decision : decision.status;
      record(run.session, { phase: "round-decision", turn, round, decision: status, configSha256: plan.configSha256,
        ...(status === "continue" || status === "failed" ? { failureDigest: digests.at(-1) } : {}) });
    });
    return decision;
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
    return { status: "failed", reason: "the same failing check output three rounds running" };
  }
  return { status: "continue", feedback: "The workspace's checks failed after the previous round. Do not claim they pass unless they do. "
    + checkFeedback(session as SessionService, plan, results) };
}

function record(session: CheckSession, meta: Record<string, unknown>): void {
  session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { kind: GOAL_CHECK_KIND, version: 1, ...meta } });
}
