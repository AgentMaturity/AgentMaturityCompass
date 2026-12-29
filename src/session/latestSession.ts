/**
 * "The latest session I can continue" (SH-LOOP-01): one selector, shared by
 * `amc agent-loop run --continue`, `amc agent-loop chat --continue`,
 * `amc session latest` and the chat `/resume` picker.
 *
 * Derived navigation only: selecting a session never claims a writer and never
 * grants execution. The selector applies the same continuation controls resume
 * applies (src/session/sessionContinuationControls.ts): a delegated child, a
 * session a parent or hook stopped, or one with an unresolved child is not a
 * continuation candidate even when its writer is released. It does NOT know the
 * digests of the run that will resume, so a flag change since the original run
 * is still refused by resume itself (CONFIGURATION_MISMATCH), and the caller
 * reports that refusal naming the session it chose.
 *
 * For a run, interrupted sessions (a `turn/start` without its seal) are deliberately
 * not eligible: continuing one runs crash recovery, which appends synthetic closers
 * and should be an explicit `--session <id>` decision, not the side effect of a
 * convenience flag. A person in the terminal chat (`brokenOff`) means the newest chat,
 * so there it counts, and the chat says that its last answer broke off. Resume itself
 * refuses a session whose writer still lives, whoever asks.
 */
import { join } from "node:path";
import { pathExists } from "../utils/fs.js";
import { loadScopedSessionEventHistory, loadSessionEventHistory, type SessionEventHistory } from "./sessionEventHistory.js";
import { assertSessionOwnerAvailable, readSessionWriter } from "./sessionOwnership.js";
import { assertSessionContinuationControls, SessionContinuationControlRefused } from "./sessionContinuationControls.js";
import { extractEnvelope } from "./sessionTypes.js";
import { NativeTaskDescriptors } from "../studio/nativeTaskDescriptors.js";
import { NOBODY_AT_TERMINAL, ONE_QUESTION } from "../vault/nobodyHere.js";
import type { EvidenceEvent } from "../types.js";

type NativeSessionState = "released" | "active" | "sealed" | "interrupted" | "unknown";

/** One native session as navigation sees it. */
export interface NativeSessionSummary {
  readonly sessionId: string;
  readonly source: "native" | "imported";
  readonly agentId: string | null;
  readonly parentSessionId: string | null;
  readonly state: NativeSessionState;
  readonly headEventId: string;
  readonly headEventHash: string;
  readonly updatedAt: number;
  readonly turns: number;
  /** Native, released and recorded for this agent: the picker's rule. Continuation controls are checked separately. */
  readonly canResume: boolean;
}

/** The program that had it open is gone. Never said of one that AMC cannot ask, for example on another computer. */
function left(head: EvidenceEvent): boolean { try { assertSessionOwnerAvailable(head); return true; } catch { return false; } }

/**
 * Every session in the workspace, of EVERY agent, most recently updated first (ties by session id). Never capped here.
 * `agentId` only decides `canResume`; a caller that lists one agent's sessions filters on `agentId` itself.
 * A question of a test is no chat, so it is left out unless the caller asks for `tests`.
 */
export function summarizeNativeSessions(workspace: string, agentId: string,
  history: Pick<SessionEventHistory, "events" | "sessions"> = loadSessionEventHistory({ workspace }), { tests = false } = {}): NativeSessionSummary[] {
  const grouped = new Map<string, typeof history.events[number][]>();
  for (const event of history.events) {
    const rows = grouped.get(event.session_id) ?? [];
    rows.push(event); grouped.set(event.session_id, rows);
  }
  return history.sessions.flatMap(record => {
    const rows = grouped.get(record.session_id) ?? [];
    const head = rows.at(-1);
    if (!head) return [];
    const opened = rows.find(row => row.event_type === "session/open");
    // Operational audit sessions have no native conversation to select.
    if (!opened || !extractEnvelope(opened.meta_json)) return [];
    const meta = JSON.parse(opened.meta_json) as { agentId?: unknown; caseExecution?: unknown; parentSession?: { sessionId?: unknown } };
    if (!tests && meta.caseExecution !== undefined) return [];
    const source = opened.runtime === "amc" ? "native" : "imported";
    const owner = readSessionWriter(head);
    const starts = rows.filter(row => row.event_type === "turn/start").length;
    const seals = rows.filter(row => row.event_type === "turn/seal").length;
    const state: NativeSessionState = record.ended_ts !== null ? "sealed" : owner?.state === "active" ? left(head) ? "interrupted" : "active"
      : starts > seals ? "interrupted" : owner?.state === "released" ? "released" : "unknown";
    const recordedAgent = typeof meta.agentId === "string" ? meta.agentId : null;
    return [{ sessionId: record.session_id, source, agentId: recordedAgent,
      parentSessionId: typeof meta.parentSession?.sessionId === "string" ? meta.parentSession.sessionId : null,
      state, headEventId: head.id, headEventHash: head.event_hash, updatedAt: head.ts, turns: starts,
      canResume: source === "native" && state === "released" && recordedAgent === agentId } satisfies NativeSessionSummary];
  }).sort((a, b) => b.updatedAt - a.updatedAt || a.sessionId.localeCompare(b.sessionId));
}

export type LatestSessionResult =
  | { readonly ok: true; readonly session: NativeSessionSummary; readonly orphanCount?: number; readonly newerInBrowser?: string; readonly newerOpen?: string }
  | {
      readonly ok: false;
      readonly newerInBrowser?: string;
      readonly newerOpen?: string;
      readonly code: "NO_SESSION_TO_CONTINUE";
      readonly reason: string;
      /** Newest first: why each recent session was passed over, so an operator can pick one by id. */
      readonly skipped: readonly { readonly sessionId: string; readonly reason: string }[];
    };

const NO_WINDOW: ReadonlySet<unknown> = new Set([NOBODY_AT_TERMINAL, ONE_QUESTION]);
/** A helper of another chat, what a script asks, or one question of `amc ask`. No person has it open in a window. */
function inNoWindow(history: SessionEventHistory, id: string): boolean {
  if (history.events.some(row => row.session_id === id && row.event_type === "audit" && NO_WINDOW.has((JSON.parse(row.meta_json) as { auditType?: unknown }).auditType))) return true;
  try { assertSessionContinuationControls(history, id); return false; }
  catch (error) { return error instanceof SessionContinuationControlRefused && error.code === "DELEGATED_SESSION"; }
}

/** Why a session the picker would show is still not a continuation candidate. */
function continuationBlocker(history: SessionEventHistory, row: NativeSessionSummary, agentId: string, brokenOff: boolean): string | null {
  if (row.source !== "native") return "another program made it";
  if (row.agentId !== agentId) return `recorded for agent ${row.agentId ?? "unknown"}`;
  if (row.state !== "released" && !(brokenOff && row.state === "interrupted")) return row.state === "interrupted" ? "its last answer broke off" : row.state === "active" ? "open in another window" : "closed for good";
  try { assertSessionContinuationControls(history, row.sessionId); }
  catch (error) { return error instanceof SessionContinuationControlRefused ? error.code : "continuation controls could not be read"; }
  return null;
}

/**
 * The sessions of chats that somebody began in the browser. The terminal cannot go on in them: their settings differ, so a
 * resume would refuse. A list that does not verify names none, and then that refusal still stands.
 */
function browserSessions(workspace: string): ReadonlySet<string | null> {
  try { return new Set([...new NativeTaskDescriptors(workspace).scan()].map(chat => chat.sessionId)); } catch { return new Set(); }
}

const NO_CHAT = "There is no chat in this folder yet. To begin one, type: amc chat";

/** What to say when the newest chat of all is one from the browser. */
export const newerInBrowserText = (sessionId: string): string =>
  `Your newest chat was begun in the browser. To go on with a copy of it here, type: amc session open ${sessionId}`;

/**
 * The newest session this agent can continue in this workspace, or a refusal that names what was skipped. `newerInBrowser`
 * is a chat of the browser that is newer than the chosen one, `newerOpen` one that another window has open. `brokenOff`: also one
 * whose last answer broke off.
 */
export function resolveLatestSession(params: { readonly workspace: string; readonly agentId: string; readonly brokenOff?: boolean }): LatestSessionResult {
  if (!pathExists(join(params.workspace, ".amc"))) return { ok: false, code: "NO_SESSION_TO_CONTINUE", reason: NO_CHAT, skipped: [] }; // AMC never worked here, so nothing is missing
  const { history, findings } = loadScopedSessionEventHistory({ workspace: params.workspace }, "continuation");
  const orphanCount = findings.length;
  const skipped: { sessionId: string; reason: string }[] = [], ofBrowser = browserSessions(params.workspace);
  let newer: { readonly newerInBrowser?: string; readonly newerOpen?: string } = {};
  for (const row of summarizeNativeSessions(params.workspace, params.agentId, history)) {
    const inBrowser = ofBrowser.has(row.sessionId) && row.agentId === params.agentId;
    if (inBrowser && newer.newerInBrowser === undefined) newer = { ...newer, newerInBrowser: row.sessionId };
    if (!inBrowser && newer.newerOpen === undefined && row.source === "native" && row.agentId === params.agentId && row.state === "active" && !inNoWindow(history, row.sessionId)) newer = { ...newer, newerOpen: row.sessionId };
    const blocker = inBrowser ? "begun in the browser" : continuationBlocker(history, row, params.agentId, params.brokenOff === true);
    if (blocker === null) return { ok: true, session: row, ...(orphanCount ? { orphanCount } : {}), ...newer };
    if (skipped.length < 10) skipped.push({ sessionId: row.sessionId, reason: blocker });
  }
  return { ok: false, code: "NO_SESSION_TO_CONTINUE", ...newer,
    reason: skipped.length === 0 ? NO_CHAT : "No chat here can go on as it is. To choose one, or a copy of it, type: amc session open",
    skipped };
}
