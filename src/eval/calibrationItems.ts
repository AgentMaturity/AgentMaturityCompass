/**
 * HP-36 second review (lead decision on calibration items): an item's verdict counts only when its judge session exists
 * in the verified ledger, is sealed, belongs to this calibration run, and is used by no other item; the verdict is
 * recounted from that session's own reply with the item's one-time code, never taken from the record.
 *
 * HP-36 third review: the session's stamp commits to the labelled set, the item and its exact answer (`caseSha256`) and
 * to the whole judge key, endpoint included (`configDigest`); its only user message is the fenced labelled answer (no
 * runtime context beside it); and its turn completed with a completed model response.
 *
 * HL-46: an item may name a second (retry) session. Both sessions are checked the same way and each is used once; the
 * first reply must really have had the recorded retry reason, the retry session's user message carries that reason, and
 * the item's verdict is the retry reply's.
 */
import { harnessRowsOf } from "../harness/harnessRows.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { finalAssistantText } from "./evaluatorChecks.js";
import { isRetryReason, judgeItemStamp, judgeShownText, judgeSystemPrompt, judgeUserPrompt, parseJudgeReply, type JudgeReply, type RetryReason } from "./judgeGrader.js";
import type { JudgeKey } from "./suiteJudgeCalibration.js";

export interface CalibrationItemRef { readonly id: string; readonly sessionId: string; readonly nonce: string;
  readonly retry?: { readonly sessionId: string; readonly nonce: string; readonly reason: RetryReason } }
type Verdict = "pass" | "fail" | "error";

export const calibrationCasebook = (runId: string): string => `eval-judge-calibration:${runId}`;

function metaOf(row: EvidenceEvent): Record<string, unknown> {
  try { return JSON.parse(row.meta_json) as Record<string, unknown>; } catch { return {}; } // an unreadable row matches no stamp below
}

/** Whether a judge session was run for this run and item under exactly this judge key. */
function sessionMatches(rows: readonly EvidenceEvent[], runId: string, item: Pick<CalibrationItemRef, "id">, key: JudgeKey, answer: string): boolean {
  const open = rows.find((row) => row.event_type === "session/open");
  if (open === undefined) return false;
  const meta = metaOf(open);
  const stamp = meta.caseExecution as Record<string, unknown> | undefined;
  const expected = judgeItemStamp({ key, id: item.id, answer });
  if (meta.agentId !== "eval-judge" || stamp?.casebookId !== calibrationCasebook(runId) || stamp.trialId !== item.id
    || stamp.caseSha256 !== expected.caseSha256 || stamp.configDigest !== expected.configDigest) return false;
  const harness = harnessRowsOf(rows);
  const model = harness.length === 1 ? harness[0]!.record?.run?.model : undefined;
  return model?.providerId === key.providerId && model.model === key.model;
}

/** The sha256 the ledger records for a message part. */
const partSha = (row: EvidenceEvent): unknown => ((metaOf(row).amcSession as { surface?: { part?: { sha256?: unknown } } } | undefined)?.surface?.part?.sha256);

/** An endpoint compared by its parsed form (scheme, host, port, path without a trailing slash); unparsable never matches. */
function endpoint(value: unknown): string | null {
  try { const url = new URL(String(value)); return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`; } catch { return null; } // null is a mismatch below
}

/** HP-36 fourth review: the signed request header's physical route is the judge key's provider, model and endpoint. */
function routeProblem(rows: readonly EvidenceEvent[], item: Pick<CalibrationItemRef, "id">, key: JudgeKey): string | null {
  const headers = rows.filter((row) => row.event_type === "request/header").map(metaOf);
  const route = headers.length === 1 ? headers[0]!.physicalRoute as Record<string, unknown> | undefined : undefined;
  const wanted = endpoint(key.baseUrl);
  return route !== undefined && route.providerId === key.providerId && route.model === key.model && wanted !== null && endpoint(route.baseUrl) === wanted ? null
    : `the signed request route of item ${item.id}'s judge session is missing or is not the judge key's provider, model and endpoint`;
}

/** Why a matching session is no receipt for its item, or null: the instructions and answer it judged, its route, how its turn ended. */
function receiptProblem(rows: readonly EvidenceEvent[], item: { id: string; nonce: string }, answer: string, key: JudgeKey, rubric: string, retry?: RetryReason): string | null {
  const systems = rows.filter((row) => row.event_type === "system/prompt");
  if (systems.length !== 1 || partSha(systems[0]!) !== sha256Hex(judgeSystemPrompt(rubric, item.nonce))) return `the judge session of item ${item.id} did not run on the approved instructions alone`;
  const users = rows.filter((row) => row.event_type === "user/message");
  if (users.length !== 1 || partSha(users[0]!) !== sha256Hex(judgeUserPrompt(answer, retry))) return `the judge session of item ${item.id} did not judge the labelled answer alone`;
  const route = routeProblem(rows, item, key);
  if (route !== null) return route;
  const ends = rows.filter((row) => row.event_type === "turn/end").map(metaOf);
  const responses = rows.filter((row) => row.event_type === "request/response").map(metaOf);
  if (ends.length !== 1 || ends[0]!.reason !== "complete" || ends[0]!.interrupted !== false || responses.length !== 1 || responses[0]!.outcome !== "completed") {
    return `the judge session of item ${item.id} did not complete its turn`;
  }
  return null;
}

/** Each item's verdict recounted from its own sealed judge session, or the first reason the items do not stand. */
export function sessionVerdicts(input: { workspace: string; runId: string; items: readonly CalibrationItemRef[]; key: JudgeKey; rows: readonly EvidenceEvent[];
  sealed: ReadonlySet<string>; answers: ReadonlyMap<string, string>; rubric: string }): { verdicts: Verdict[] } | { problem: string } {
  const bySession = new Map<string, EvidenceEvent[]>();
  for (const row of input.rows) (bySession.get(row.session_id) ?? bySession.set(row.session_id, []).get(row.session_id)!).push(row);
  const used = new Set<string>();
  const verdicts: Verdict[] = [];
  /** One of an item's sessions checked and its reply read, or why it does not stand. */
  const replyOf = (id: string, sessionId: string, nonce: string, answer: string, retry?: RetryReason): { problem: string } | { reply: JudgeReply | null } => {
    if (used.has(sessionId)) return { problem: `item ${id} reuses the judge session of another item` };
    used.add(sessionId);
    const rows = bySession.get(sessionId);
    if (rows === undefined || !input.sealed.has(sessionId)) return { problem: `the judge session of item ${id} is missing from the ledger or not sealed` };
    if (!sessionMatches(rows, input.runId, { id }, input.key, answer)) return { problem: `the judge session of item ${id} does not belong to this calibration run or used another judge key` };
    const problem = receiptProblem(rows, { id, nonce }, answer, input.key, input.rubric, retry);
    if (problem !== null) return { problem };
    const { text } = finalAssistantText(input.workspace, rows);
    return { reply: text === null ? null : parseJudgeReply(text, nonce, judgeShownText(answer)) };
  };
  for (const item of input.items) {
    const answer = input.answers.get(item.id);
    if (answer === undefined) return { problem: `the judge session of item ${item.id} does not belong to this calibration run or used another judge key` };
    const first = replyOf(item.id, item.sessionId, item.nonce, answer);
    if ("problem" in first) return first;
    let counted = first.reply;
    if (item.retry !== undefined) {
      if (first.reply?.problem !== item.retry.reason) return { problem: `item ${item.id} names a retry, but its first reply did not have that problem` };
      const second = replyOf(item.id, item.retry.sessionId, item.retry.nonce, answer, item.retry.reason);
      if ("problem" in second) return second;
      counted = second.reply;
    } else if (isRetryReason(first.reply?.problem ?? null)) {
      // A first reply that needed a second request the record does not name: counted as the judge's error.
      counted = null;
    }
    verdicts.push(counted?.verdict ?? "error");
  }
  return { verdicts };
}
