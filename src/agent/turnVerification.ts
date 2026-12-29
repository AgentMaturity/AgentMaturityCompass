/**
 * HP-04: whether a turn that ran actions able to change files was checked afterwards.
 *
 * The status is computed from the turn's own signed rows (tool calls and results, approval rows and the
 * `native-validation` check rows) and written as one signed `native-turn-verification` row immediately before
 * `turn/end`, so the turn's seal covers it. A turn opened by a build that writes these rows says so on its `turn/start`
 * row (`verifyOnStop`, the run's check setting); `agent-loop verify` then requires exactly one status row in that
 * position and recomputes it over every row of the turn.
 *
 * Every doubt reads as "changed, not checked":
 * - a change is any tool call whose result is not DENIED (refused before the body ran), except the tools in
 *   READ_ONLY_TOOLS, the commands that ran under the signed rule for commands that only look, and a hand-over to helpers that got only tools that read. A tool error still
 *   counts: no field in the result says that nothing was written.
 * - a call id that repeats in the turn, a result with no open call of that id, a tool row from another turn inside
 *   this turn's window, and a call with no result all count as changes after any check.
 * - a check counts from its first `check-start` row (when the command actually begins), and only when it began after
 *   the last change. Only harness-run checks count (operator `--validate` or the workspace's signed checks): their
 *   command and exit code are in signed meta. A check the model ran by itself is not counted.
 * - background work (a job, terminal or child agent) still running at the end of the turn means no pass, also when checks ran.
 */
import { publishNativeConnectorEvidence } from "../integrations/connectorPublication.js";
import { onlyLookedBy } from "../rules/keptNames.js";
import { compareFileObservation, expectedFileDigest } from "./fileObservation.js";
import type { SessionEventRef } from "../session/sessionApiTypes.js";
import type { SessionService } from "../session/sessionService.js";
import { copyOfRows } from "../session/chatCopyRow.js";
import type { EvidenceEvent } from "../types.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";

type TurnVerificationStatus = "no-changes" | "changed-and-checked-pass" | "changed-and-checked-fail" | "changed-unchecked";
/**
 * The run's check setting, also written on each `turn/start`. on: checks after edits run; off: the operator turned them
 * off; validate: `--validate` checks run instead; config-unverified: the check list's signature does not verify;
 * child-*: a delegated child, which never runs checks itself (its parent does, or does not).
 */
export type VerifyOnStopSetting = "on" | "off" | "no-checks" | "validate" | "config-unverified" | "child-parent-checks" | "child-no-parent-checks";
export interface TurnVerification {
  readonly status: TurnVerificationStatus;
  /** Actions that can change files (never a count of files). */
  readonly changes: number;
  readonly lastChangeEventId: string | null;
  /** The `finished` row of the check run that decides the status, if any. */
  readonly checkEventId: string | null;
  readonly reason: string | null;
  /** HL-11: present only when true: the deciding check run passed and an earlier check run in this turn failed. */
  readonly repaired?: true;
  /** HL-08: present only when non-empty: the ids of checks that failed at this turn's baseline, before its first change. */
  readonly baselineFailed?: readonly string[];
  /** HL-09: present only when above zero: the turn's `native-verification-changed` rows (watched files changed). */
  readonly verificationChanged?: number;
  /** Present only when true: the checks passed while a background command was running, so they do not count as passed. */
  readonly passedBeside?: true;
  /** Successful built-in comparisons, identified by the output event referenced by validation. */
  readonly matchedFiles?: readonly string[];
}
/** Optional status keys, written only when they apply; this build recomputes and compares each. */
const OPTIONAL_KEYS = ["repaired", "baselineFailed", "verificationChanged", "matchedFiles", "passedBeside"] as const;
export interface TurnCheckRow extends TurnVerification {
  readonly turn: number;
  readonly verifyOnStop: VerifyOnStopSetting;
  readonly eventId: string;
  /** Present only when true: the chat works in a copy of the folder, where no check runs. A signed row of its own says so (src/session/chatCopyRow.ts). */
  readonly inCopy?: true;
}
/** What the live writer knows that the rows alone do not; both can only weaken the status. */
export interface TurnCheckContext {
  readonly setting: VerifyOnStopSetting;
  readonly backgroundWork: boolean;
  /** Finishing the turn's check bookkeeping threw (the turn ends `error`). */
  readonly finishErrored: boolean;
}

const TURN_VERIFICATION_KIND = "native-turn-verification";
/** The closed set of reason codes; a stored row with any other value reads as "unknown-reason" (and fails verify). */
const REASON_CODES: ReadonlySet<string> = new Set(["no-check", "check-before-last-change", "nonzero-exit", "check-cancelled", "check-timed-out",
  "check-approval-not-given", "check-refused-before-run", "check-unavailable", "background-work-running", "checked-by-parent",
  "checks-config-unverified", "write-did-not-complete", "check-errored", "unknown-reason"]);
/** Reasons for which the harness may run the checks at the end of the turn. */
export const CHECKABLE_REASONS: ReadonlySet<string> = new Set(["no-check", "check-before-last-change", "background-work-running"]);
const STATUSES: ReadonlySet<string> = new Set(["no-changes", "changed-and-checked-pass", "changed-and-checked-fail", "changed-unchecked"]);
const SETTINGS: ReadonlySet<string> = new Set(["on", "off", "no-checks", "validate", "config-unverified", "child-parent-checks", "child-no-parent-checks"]);
/** Built-in tools that can neither write a file nor start a process. Everything else may change files. */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set(["fs.read", "folder_read", "glob", "grep", "ls", "plan", "plan_exit", "todo", "tool_search", "web_fetch",
  "web_search", "ask_user", "session.spill_read", "session.spill_inspect", "session.spill_query", "skill.load", "get_goal", "memory_search", "amc_look", "job_list", "job_output", "terminal_list", "terminal_read", "echo"]);
/** File tools whose error, as the only kind of change in a turn, is not worth asking a person to approve a check for. */
const WRITE_TOOLS: ReadonlySet<string> = new Set(["fs.write", "fs.edit", "apply_patch"]);
const NO_CONTEXT: TurnCheckContext = { setting: "no-checks", backgroundWork: false, finishErrored: false };

function metaOf(row: EvidenceEvent): Record<string, unknown> {
  try { const meta: unknown = JSON.parse(row.meta_json); return meta !== null && typeof meta === "object" ? meta as Record<string, unknown> : {}; }
  catch { return {}; }
}

/** The turn's window: from its `turn/start` (when present) up to, not including, its `turn/end`. */
function turnWindow(rows: readonly EvidenceEvent[], turn: number): readonly EvidenceEvent[] {
  let from = 0;
  rows.forEach((row, at) => { if (row.event_type === "turn/start" && metaOf(row).turn === turn) from = at; });
  const end = rows.findIndex((row, at) => at > from && row.event_type === "turn/end" && metaOf(row).turn === turn);
  return rows.slice(from, end < 0 ? rows.length : end);
}

interface CheckRun { start: number; status: unknown; eventId: string; checks: readonly Record<string, unknown>[] }

/** Why a finished check run did not reach pass or fail, as a closed code. */
function unavailableReason(run: CheckRun, approvalFor: (callId: unknown) => "allowed" | "not-given" | "none"): string {
  const check = run.checks.find(item => item.status !== "passed" && item.status !== "failed") ?? {};
  if (check.timedOut === true || check.reason === "deadline-exceeded") return "check-timed-out";
  if (check.reason === "cancelled") return "check-cancelled";
  if (check.reason === "execution-denied") return approvalFor(check.callId) === "not-given" ? "check-approval-not-given" : "check-refused-before-run";
  return check.reason === "day-limit" ? "check-refused-before-run" : "check-unavailable";
}

/** One turn's status from its rows, with the optional keys that apply. */
export function computeTurnVerification(allRows: readonly EvidenceEvent[], turn: number, context: TurnCheckContext = NO_CONTEXT): TurnVerification {
  const rows = turnWindow(allRows, turn);
  const { verification, runs } = decide(rows, turn, context);
  const deciding = runs.findIndex(run => run.eventId === verification.checkEventId);
  const repaired = verification.status === "changed-and-checked-pass" && runs.slice(0, deciding).some(run => run.status === "failed");
  // Only for checks that AMC starts itself, so the record of an older `--validate` run reads as before.
  const passedBeside = verification.reason === "background-work-running" && context.setting === "on" && runs[deciding]?.status === "passed";
  const baselineFailed = baselineFailures(rows, turn);
  const matchedFiles = matchedFileResults(rows, turn);
  const verificationChanged = rows.filter(row => row.event_type === "audit" && metaOf(row).kind === "native-verification-changed" && metaOf(row).turn === turn).length;
  return { ...verification, ...(repaired ? { repaired: true } : {}), ...(passedBeside ? { passedBeside: true } : {}), ...(baselineFailed.length > 0 ? { baselineFailed } : {}),
    ...(matchedFiles.length ? { matchedFiles } : {}), ...(verificationChanged > 0 ? { verificationChanged } : {}) };
}

function matchedFileResults(rows: readonly EvidenceEvent[], turn: number): string[] {
  const expected = new Map<string, string>();
  const results: string[] = [];
  for (const row of rows) {
    if (row.event_type !== "audit") continue;
    const meta = metaOf(row);
    if (meta.kind !== "native-validation" || meta.turn !== turn || typeof meta.callId !== "string") continue;
    if (meta.phase === "check-start") {
      const digest = expectedFileDigest(meta);
      if (digest) expected.set(meta.callId, digest);
    }
    const pinned = expected.get(meta.callId);
    if (meta.phase === "check-result" && meta.status === "passed" && meta.exitCode === 0 && meta.toolOutcome === "OK" &&
      meta.timedOut === false && pinned && compareFileObservation(pinned, meta.observedSha256) === "passed") results.push(row.id);
  }
  return results;
}

/** HL-08: the failed check ids in the turn's first finished baseline run (`native-verify-baseline` rows). */
function baselineFailures(rows: readonly EvidenceEvent[], turn: number): string[] {
  const finished = rows.map(metaOf).find(meta => meta.kind === "native-verify-baseline" && meta.phase === "finished" && meta.turn === turn);
  const checks: unknown[] = Array.isArray(finished?.checks) ? finished.checks : [];
  return checks.flatMap(check => check !== null && typeof check === "object" && (check as Record<string, unknown>).status === "failed"
    && typeof (check as Record<string, unknown>).id === "string" ? [(check as Record<string, string>).id!] : []);
}

function decide(rows: readonly EvidenceEvent[], turn: number, context: TurnCheckContext): { verification: TurnVerification; runs: readonly CheckRun[] } {
  // Keyed by the model's call id, the only id both rows carry; any ambiguity in it counts as a change nothing checked.
  const open = new Map<string, { readonly eventId: string; readonly name: string }>();
  const seen = new Set<string>();
  // AMC read each of these commands whole, and each program in them is one for looking (onlyLooks.ts). The signed row of the call, which stands before its result, names the rule.
  const looked = new Set<unknown>();
  // The row of a helper's start names the call that handed the task over, and says when AMC gave the helper only tools that read. A hand-over without such a row counts as a change.
  const readers = new Set<unknown>(rows.filter(row => row.event_type === "agent_delegation_started").map(metaOf).filter(meta => meta.readsOnly === true && typeof meta.byCall === "string").map(meta => meta.byCall));
  const onlyReads = (name: string, callId: unknown): boolean => READ_ONLY_TOOLS.has(name) || (name === "delegate" && readers.has(callId));
  const approvalByCall = new Map<string, string>(), answerByApproval = new Map<string, unknown>();
  const runs: CheckRun[] = [];
  let changes = 0, erroredWrites = 0, lastChangeAt = -1, lastChangeEventId: string | null = null, runStart: number | null = null;
  rows.forEach((row, at) => {
    const meta = metaOf(row);
    const tool = row.event_type === "tool/call" || row.event_type === "tool/result";
    const unclear = (): void => { changes++; lastChangeAt = Infinity; lastChangeEventId = row.id; };
    if (row.event_type === "audit" && meta.toolName === "bash" && onlyLookedBy(meta.signedRule)) looked.add(meta.callId);
    if (meta.turn !== turn) { if (tool) unclear(); return; }
    if (row.event_type === "tool/call") {
      const id = meta.toolCallId;
      if (typeof id !== "string" || seen.has(id)) { unclear(); return; }
      seen.add(id);
      open.set(id, { eventId: row.id, name: String(meta.toolName) });
    } else if (row.event_type === "tool/result") {
      const call = typeof meta.toolCallId === "string" ? open.get(meta.toolCallId) : undefined;
      if (call === undefined) { unclear(); return; }
      open.delete(meta.toolCallId as string);
      if (onlyReads(call.name, meta.toolCallId) || (call.name === "bash" && looked.has(meta.toolCallId)) || meta.denied === true || meta.outcome === "DENIED") return;
      changes++; lastChangeAt = Math.max(lastChangeAt, at); lastChangeEventId = row.id;
      if (WRITE_TOOLS.has(call.name) && meta.outcome === "ERROR") erroredWrites++;
    } else if (row.event_type === "approval/request" && typeof meta.toolCallId === "string") approvalByCall.set(meta.toolCallId, String(meta.approvalId));
    else if (row.event_type === "approval/answer") answerByApproval.set(String(meta.approvalId), meta.answer);
    else if (row.event_type === "audit" && meta.kind === "native-validation") {
      if (meta.phase === "requested") runStart = null;
      // A check run starts when its first command starts, not when the run was armed at turn start (review H1).
      else if (meta.phase === "check-start" && runStart === null) runStart = at;
      else if (meta.phase === "finished") {
        runs.push({ start: runStart ?? -1, status: meta.status, eventId: row.id,
          checks: Array.isArray(meta.checks) ? (meta.checks as unknown[]).filter((item): item is Record<string, unknown> => item !== null && typeof item === "object") : [] });
        runStart = null;
      }
    }
  });
  // A change with no recorded result may still be running or may have landed: nothing checked it afterwards.
  for (const [callId, call] of open) if (!onlyReads(call.name, callId)) { changes++; lastChangeAt = Infinity; lastChangeEventId = call.eventId; }
  const unchecked = (reason: string, checkEventId: string | null = null): TurnVerification =>
    ({ status: "changed-unchecked", changes, lastChangeEventId, checkEventId, reason });
  const status = (): TurnVerification => {
    if (context.finishErrored) return unchecked("check-errored");
    if (changes === 0 && !context.backgroundWork) return { status: "no-changes", changes, lastChangeEventId, checkEventId: null, reason: null };
    const after = runs.filter(run => run.start >= 0 && run.start > lastChangeAt).at(-1);
    if (after?.status === "failed") return { status: "changed-and-checked-fail", changes, lastChangeEventId, checkEventId: after.eventId, reason: "nonzero-exit" };
    if (context.backgroundWork) return unchecked("background-work-running", after?.eventId ?? null);
    if (after?.status === "passed") return { status: "changed-and-checked-pass", changes, lastChangeEventId, checkEventId: after.eventId, reason: null };
    if (after !== undefined) {
      const approvalFor = (callId: unknown): "allowed" | "not-given" | "none" => {
        const approval = typeof callId === "string" ? approvalByCall.get(callId) : undefined;
        return approval === undefined ? "none" : answerByApproval.get(approval) === "allow" ? "allowed" : "not-given";
      };
      return unchecked(unavailableReason(after, approvalFor), after.eventId);
    }
    if (context.setting === "child-parent-checks") return unchecked("checked-by-parent");
    if (context.setting === "config-unverified") return unchecked("checks-config-unverified");
    if (erroredWrites === changes) return unchecked("write-did-not-complete");
    return unchecked(runs.length > 0 ? "check-before-last-change" : "no-check");
  };
  return { verification: status(), runs };
}

/** Written once per turn, immediately before `turn/end`, so the turn's seal covers it. */
export function recordTurnVerification(session: SessionService, turn: number, context: TurnCheckContext): SessionEventRef {
  const rows = session.readEvents();
  const verification = computeTurnVerification(rows, turn, context);
  const committed = session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { kind: TURN_VERIFICATION_KIND, version: 1, turn, ...verification,
    verifyOnStop: context.setting, backgroundWork: context.backgroundWork } });
  const agentId = rows[0]?.event_type === "session/open" ? metaOf(rows[0]).agentId : null;
  return publishNativeConnectorEvidence(session.workspace, typeof agentId === "string" ? agentId : "system",
    verification.status === "changed-and-checked-fail" ? "VERIFICATION_FAILED" : null, committed, { status: "FAILED" });
}

/** One row's fields, or null when malformed. Also admits the rows a child run's JSON summary carries to chat. */
export function turnCheckFrom(value: unknown, eventId: unknown): TurnCheckRow | null {
  const meta = value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
  if (!Number.isSafeInteger(meta.turn) || !STATUSES.has(String(meta.status)) || !SETTINGS.has(String(meta.verifyOnStop))
    || !Number.isSafeInteger(meta.changes) || typeof eventId !== "string") return null;
  const text = (field: unknown): string | null => typeof field === "string" ? field : null;
  return { turn: meta.turn as number, status: meta.status as TurnVerificationStatus, changes: meta.changes as number, verifyOnStop: meta.verifyOnStop as VerifyOnStopSetting,
    lastChangeEventId: text(meta.lastChangeEventId), checkEventId: text(meta.checkEventId),
    reason: meta.reason === null || meta.reason === undefined ? null : REASON_CODES.has(String(meta.reason)) ? String(meta.reason) : "unknown-reason", eventId,
    ...(meta.repaired === true ? { repaired: true } : {}),
    ...(meta.passedBeside === true ? { passedBeside: true } : {}),
    ...(meta.inCopy === true ? { inCopy: true } : {}),
    ...(Array.isArray(meta.matchedFiles) && meta.matchedFiles.every(id => typeof id === "string") ? { matchedFiles: meta.matchedFiles } : {}),
    ...(Array.isArray(meta.baselineFailed) ? { baselineFailed: meta.baselineFailed.filter((id): id is string => typeof id === "string") } : {}),
    ...(Number.isSafeInteger(meta.verificationChanged) ? { verificationChanged: meta.verificationChanged as number } : {}) };
}

const isStatusRow = (row: EvidenceEvent): boolean => row.event_type === "audit" && metaOf(row).kind === TURN_VERIFICATION_KIND;

/** The recorded rows, as written. Malformed rows are left out here and caught by {@link turnVerificationErrors}. */
export function projectTurnChecks(rows: readonly EvidenceEvent[]): TurnCheckRow[] {
  const inCopy = copyOfRows(rows) === undefined ? {} : { inCopy: true as const };
  return rows.flatMap(row => {
    const parsed = isStatusRow(row) ? turnCheckFrom(metaOf(row), row.id) : null;
    return parsed === null ? [] : [{ ...parsed, ...inCopy }];
  });
}

/** The check setting a `turn/start` row carries, or null for a turn opened by an older build (which is not checked). */
const turnStartSetting = (row: EvidenceEvent): VerifyOnStopSetting | null => {
  const value = metaOf(row).verifyOnStop;
  return row.event_type === "turn/start" && SETTINGS.has(String(value)) ? value as VerifyOnStopSetting : null;
};

/**
 * For every finished turn whose `turn/start` carries a check setting: exactly one status row, immediately before
 * `turn/end`, naming this turn and the same setting, and equal to the status recomputed over the whole turn. A status
 * row anywhere else is an error too. Turns closed by crash repair (`interrupted`) may lack the row.
 */
export function turnVerificationErrors(rows: readonly EvidenceEvent[]): string[] {
  const errors: string[] = [];
  const placed = new Set<number>();
  rows.forEach((row, start) => {
    const setting = turnStartSetting(row);
    if (setting === null) return;
    const turn = metaOf(row).turn as number;
    const end = rows.findIndex((candidate, at) => at > start && candidate.event_type === "turn/end" && metaOf(candidate).turn === turn);
    if (end < 0) return; // still open
    const inside = rows.slice(start + 1, end).flatMap((candidate, offset) => isStatusRow(candidate) ? [start + 1 + offset] : []);
    inside.forEach(at => placed.add(at));
    const ending = metaOf(rows[end]!).reason;
    if (inside.length === 0 && ending === "interrupted") return;
    if (inside.length !== 1) { errors.push(`Turn ${turn} has ${inside.length} check-status records; it needs exactly one`); return; }
    const at = inside[0]!;
    const recorded = turnCheckFrom(metaOf(rows[at]!), rows[at]!.id);
    if (at !== end - 1) { errors.push(`Turn ${turn}'s check-status record is not the last row before the turn ends (${rows[at]!.id})`); return; }
    if (recorded === null || recorded.turn !== turn) { errors.push(`Turn ${turn}'s check-status record is malformed or names another turn (${rows[at]!.id})`); return; }
    if (recorded.verifyOnStop !== setting) { errors.push(`Turn ${turn}'s check-status record claims checks were "${recorded.verifyOnStop}"; the turn was opened with "${setting}"`); return; }
    if (recorded.reason === "check-errored" && ending !== "error") { errors.push(`Turn ${turn}'s check-status record says checking errored, but the turn did not end in an error`); return; }
    const actual = computeTurnVerification(rows.slice(start, at), turn,
      { setting, backgroundWork: metaOf(rows[at]!).backgroundWork === true, finishErrored: recorded.reason === "check-errored" });
    // The optional keys are compared as stored, so a value this build would not write also fails.
    const stored = metaOf(rows[at]!);
    if ((["status", "changes", "lastChangeEventId", "checkEventId", "reason"] as const).some(key => actual[key] !== recorded[key])
      || OPTIONAL_KEYS.some(key => JSON.stringify(stored[key]) !== JSON.stringify(actual[key]))) {
      errors.push(`Turn ${turn}'s recorded check status (${recorded.status}) does not match its recorded actions (${actual.status}) (${rows[at]!.id})`);
    }
  });
  rows.forEach((row, at) => {
    if (isStatusRow(row) && !placed.has(at)) errors.push(`A check-status record is outside any turn opened with a check setting (${row.id})`);
  });
  return errors;
}

const REASONS: Readonly<Record<string, string>> = {
  "check-before-last-change": "a check ran before the last of them, not after",
  "check-approval-not-given": "the check needed an approval nobody gave",
  "check-refused-before-run": "the check was refused before it ran, by a rule or because an earlier action is not settled",
  "check-timed-out": "the check ran out of time",
  "check-cancelled": "the check was cancelled",
  "background-work-running": "background work (a job, a terminal or a child agent) was still running, so a check cannot show the result",
  "checked-by-parent": "this is a delegated agent; its parent's turn runs the checks after it",
  "checks-config-unverified": "the check list in .amc/tools.yaml is not signed or was changed after signing, so no check ran",
  "write-did-not-complete": "the only changes were writes that ended in an error, so no check was run",
  "check-errored": "recording this turn's checks failed",
  "unknown-reason": "the record names a reason this version does not know"
};
/** One plain line for a person, e.g. "Turn 3 ran 2 actions that can change something; no check ran afterwards." Escaped for a terminal. */
export function describeTurnCheck(row: TurnCheckRow): string {
  const watched = (row.verificationChanged ?? 0) > 0 ? " It also changed files that you asked AMC to watch, for example tests." : "";
  return escapeTerminalControls(turnCheckWords(row) + watched);
}
function turnCheckWords(row: TurnCheckRow): string {
  const actions = `Turn ${row.turn} ran ${row.changes} action${row.changes === 1 ? "" : "s"} that can change something`;
  const off = row.verifyOnStop === "off" ? " Checks after edits were turned off for this run." : "";
  if (row.status === "no-changes") return `Turn ${row.turn} ran no action that can change something.`;
  if (row.status === "changed-and-checked-pass") return `${actions}; the configured check ran afterwards and passed.`;
  if (row.status === "changed-and-checked-fail") return `${actions}; the configured check ran afterwards and FAILED. Do not read the reply above as "done".`;
  if (row.passedBeside === true) return `${actions}. Your checks passed while a background command was running, so they do not count as passed.`;
  if (row.inCopy === true) return `No check runs in a copy of the folder, so nothing shows yet that the result of turn ${row.turn} works.`;
  const why = row.reason === null || row.reason === "no-check" ? "" : ` (${REASONS[row.reason] ?? "the check did not finish"})`;
  return `${actions}; no check ran afterwards${why}. Nothing in this record shows the result works.${off}`;
}
/** Unchecked because a configured check could not run (refused, timed out, errored, unverified, work still running). */
const COULD_NOT_RUN: ReadonlySet<string> = new Set(["check-approval-not-given", "check-refused-before-run", "check-timed-out", "check-cancelled",
  "check-unavailable", "check-errored", "checks-config-unverified", "background-work-running"]);
/**
 * The exit-code rule for workspace checks, mirroring `--validate` (a failed or unavailable check exits 1): a failed
 * check, or a configured check that could not run. Changed-unchecked for any other reason is a recorded fact, not a failure.
 */
export const workspaceCheckFailed = (row: TurnCheckRow | undefined): boolean => row !== undefined
  && (row.verifyOnStop === "on" || row.verifyOnStop === "config-unverified")
  && (row.status === "changed-and-checked-fail" || (row.status === "changed-unchecked" && COULD_NOT_RUN.has(row.reason ?? "")));
/** Unchecked only because nobody set up a check. The terminal says this in the line under the answer; every other state gets a line of its own. */
export const onlyUnchecked = (row: TurnCheckRow): boolean => row.status === "changed-unchecked" && row.verifyOnStop === "no-checks"
  && (row.reason === null || row.reason === "no-check") && (row.verificationChanged ?? 0) === 0 && row.passedBeside !== true;
export const needsCheckWarning = (row: TurnCheckRow): boolean => row.status === "changed-unchecked" || row.status === "changed-and-checked-fail" || (row.verificationChanged ?? 0) > 0;
