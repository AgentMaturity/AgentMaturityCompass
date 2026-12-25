/**
 * News about a person's own work for Slack, Teams or an own web address (docs/CONNECTORS.md): an answer is ready, a question
 * waits, work by plan ended, a test by plan did not pass. Each person chooses it in Settings (`messages.outside`), and an
 * owner signs which news may go to which place.
 *
 * Read from signed records only. A notice holds the agent, the time and how it ended: never a word or the name of a chat, and
 * never the person. A private chat, the demo, a trial and a helper bring none.
 */
import { verifyHexDigestAny } from "../crypto/keys.js";
import { createOperationalEvidenceVerifier, legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { evidenceWithOpenedMetadata, recomputeEventHash } from "../ledger/encryption/ledgerCipher.js";
import { openLedger, type Ledger } from "../ledger/ledger.js";
import { readTurnEndMeta } from "../session/turnLifecycleMeta.js";
import { settingsOf } from "../settings/settingsStore.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "../studio/nativeTaskDescriptors.js";
import { isPrivate } from "../studio/nativeTaskPrivate.js";
import { completed } from "../studio/nativeWorkflow.js";
import { taskQueue } from "../studio/taskQueueStore.js";
import type { EvidenceEvent } from "../types.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import type { OUTSIDE_NEWS } from "../settings/register/messages.js";

type News = keyof typeof OUTSIDE_NEWS;
const KINDS = { answers: "ANSWER_READY", questions: "QUESTION_WAITING", schedules: "SCHEDULE_ENDED", tests: "TEST_FAILED" } as const satisfies Record<News, string>;
export type PersonNoticeKind = typeof KINDS[News];
export const PERSON_NOTICES: readonly PersonNoticeKind[] = Object.values(KINDS);

export interface PersonNotice {
  readonly kind: PersonNoticeKind;
  /** Of what happened, so that it goes out once. */
  readonly id: string;
  readonly agentId: string;
  readonly since: number;
  readonly status: "ANSWERED" | "STOPPED" | "FAILED" | "PENDING";
  readonly eventId?: string;
  readonly chatId?: string;
  /** A step that waits for a yes. A place that hears of every request already gets it that way. */
  readonly step?: true;
}

/** After a start AMC tells what happened in the last minutes, so nothing gets lost while it starts again. Never more. */
const RECENT = 15 * 60_000;
/** When this program first saw that a person wants a kind of news, by folder, person and kind. */
const wantedSince = new Map<string, number>();
const lookedAt = new Map<string, number>();

/** Since when this person wants this news, or null. Nothing from before the choice goes out. */
function chosenIn(workspace: string, now: number): (person: string | null, news: News) => number | null {
  const chosen = new Map<string, ReadonlySet<string>>(), before = lookedAt.get(workspace);
  lookedAt.set(workspace, now);
  return (person, news) => {
    if (person === null) return null;
    if (!chosen.has(person)) {
      // Only the person's own choice counts. An organisation that fixes the setting can take the news away, never switch it on.
      const settings = settingsOf(person, { workspace });
      chosen.set(person, new Set(settings.source("messages.outside") === "you" ? settings.get("messages.outside") : []));
    }
    const key = `${workspace}\n${person}\n${news}`;
    if (!chosen.get(person)!.has(news)) { wantedSince.delete(key); return null; }
    if (!wantedSince.has(key)) wantedSince.set(key, before ?? now - RECENT);
    return Math.max(wantedSince.get(key)!, now - RECENT);
  };
}

interface Reader { readonly ledger: Ledger; meta(row: EvidenceEvent): string | null }

/** The words of a row, or null when its signature does not fit. */
function reader(workspace: string, ledger: Ledger): Reader {
  const keys = legacyLedgerRowKeys(workspace), problems = createOperationalEvidenceVerifier(workspace, { ledger });
  return { ledger, meta: row => {
    const errors: string[] = [];
    return recomputeEventHash(workspace, row, errors) === row.event_hash && errors.length === 0 && verifyHexDigestAny(row.event_hash, row.writer_sig, keys)
      && problems([row]).length === 0 ? evidenceWithOpenedMetadata(workspace, row).meta_json : null;
  } };
}

type Chosen = ReturnType<typeof chosenIn>;
const inTime = (at: number, since: number | null): boolean => since !== null && at >= since;

/** How the last answer of a chat ended, or that one of its steps waits. */
function ofChat(read: Reader, chat: NativeTaskDescriptor, chosen: Chosen): PersonNotice | null {
  const person = browserPerson(chat.principalId), answers = chosen(person, "answers"), questions = chosen(person, "questions");
  if (chat.demo || chat.trial || chat.detached || chat.wordsDeletedAt !== undefined || isPrivate(chat) || (answers === null && questions === null)) return null;
  const at = { agentId: chat.agentId, chatId: chat.taskId };
  if (chat.pendingTurn && chat.lastFailure?.revision === chat.revision)
    return inTime(chat.updatedAt, answers) ? { ...at, kind: KINDS.answers, id: `${chat.taskId}/${chat.revision}`, since: chat.updatedAt, status: "FAILED" } : null;
  if (chat.sessionId === null) return null;
  const row = read.ledger.db.prepare(`SELECT * FROM evidence_events WHERE session_id = ? AND event_type IN ('turn/start', 'turn/end', 'approval/request', 'approval/answer')
    ORDER BY rowid DESC LIMIT 1`).get(chat.sessionId) as EvidenceEvent | undefined;
  if (row === undefined) return null;
  const one = { ...at, id: row.id, eventId: row.id, since: row.ts };
  if (row.event_type === "approval/request")
    return chat.pendingTurn && inTime(row.ts, questions) && read.meta(row) !== null ? { ...one, kind: KINDS.questions, status: "PENDING", step: true } : null;
  // The signed record of the chat says that the answer is over. Until then its page still works on it.
  if (row.event_type !== "turn/end" || chat.pendingTurn) return null;
  const waits = chat.handed !== undefined && inTime(row.ts, questions);
  if (!waits && !inTime(row.ts, answers)) return null;
  const meta = read.meta(row), end = meta === null ? null : readTurnEndMeta(meta);
  // Whoever pressed Stop knows it.
  if (end === null || end.cancelCause?.kind === "user") return null;
  return waits ? { ...one, kind: KINDS.questions, status: "PENDING" }
    : { ...one, kind: KINDS.answers, status: end.reason === "complete" ? "ANSWERED" : end.reason === "error" ? "FAILED" : "STOPPED" };
}

/** Work that went on by itself: a question by plan, and one in the background. */
function ofQueue(workspace: string, chosen: Chosen, now: number): PersonNotice[] {
  return taskQueue(workspace).ended(now - RECENT).flatMap((head): PersonNotice[] => {
    const { admission: { principalId, scheduleId, draft, input }, taskId, eventId, ts, state } = head, news = scheduleId === null ? "answers" : "schedules";
    if (draft || state === "CANCELLED" || !inTime(ts, chosen(browserPerson(principalId), news))) return [];
    return [{ kind: KINDS[news], id: eventId, eventId, chatId: taskId, agentId: input.agentId ?? "default", since: ts, status: state === "VERIFIED" || completed(head) ? "ANSWERED" : "FAILED" }];
  });
}

/** The tests of src/loop/nightRun.ts. Their news belongs to the owner who signed the plan. */
function ofTests(read: Reader, chosen: Chosen, now: number): PersonNotice[] {
  const rows = read.ledger.db.prepare("SELECT * FROM evidence_events WHERE event_type = 'audit' AND ts >= ? AND session_id LIKE 'studio-audit-%'").all(now - RECENT) as EvidenceEvent[];
  return rows.flatMap((row): PersonNotice[] => {
    const { auditType, signedBy, result, agentId } = JSON.parse(read.meta(row) ?? "{}") as Record<string, unknown>;
    if (auditType !== "NIGHT_TESTS_ENDED" || (result !== "failed" && result !== "unfinished") || typeof signedBy !== "string" || typeof agentId !== "string") return [];
    return inTime(row.ts, chosen(signedBy, "tests")) ? [{ kind: KINDS.tests, id: row.id, eventId: row.id, agentId, since: row.ts, status: result === "failed" ? "FAILED" : "STOPPED" }] : [];
  });
}

/**
 * What happened since the last minutes, for the people who want to know it. `wants`: whether any place may hear of it.
 * ponytail: it reads each chat record of the folder once a minute, as the list of chats does; keep the ended answers in a list of their own when folders hold thousands.
 * Chats that a folder keeps in files or in a shared database bring no news: their answers have no row in this record.
 */
export function personNotices(workspace: string, wants: (kind: PersonNoticeKind) => boolean, now = Date.now()): PersonNotice[] {
  const chosen = chosenIn(workspace, now);
  const all: PersonNotice[] = wants("ANSWER_READY") || wants("SCHEDULE_ENDED") ? ofQueue(workspace, chosen, now) : [];
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const read = reader(workspace, ledger);
    if (wants("ANSWER_READY") || wants("QUESTION_WAITING"))
      for (const chat of new NativeTaskDescriptors(workspace).scan()) { const notice = ofChat(read, chat, chosen); if (notice) all.push(notice); }
    if (wants("TEST_FAILED")) all.push(...ofTests(read, chosen, now));
  } finally { ledger.close(); }
  return all.filter(({ kind }) => wants(kind));
}
