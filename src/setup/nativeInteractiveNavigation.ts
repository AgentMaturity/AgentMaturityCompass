import { resolveLatestSession, summarizeNativeSessions, type NativeSessionSummary } from "../session/latestSession.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import { loadListableSessionHistory, loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { readEventPayload } from "../session/eventPayload.js";
import { assertSessionOwnerAvailable } from "../session/sessionOwnership.js";
import { foldSurfaceEntries } from "../session/surfaceProjection.js";
import { firstWordsOf } from "../studio/nativeTaskNames.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { escapeTerminalControls, oneLineText } from "../utils/terminalEscape.js";
import { renderMarkdown, wrapLine } from "../utils/terminalMarkdown.js";
import { chatsOf, seesEveryChat, sentWords } from "./nativeChatHistory.js";

/** Derived navigation only: selection never claims a writer or grants execution. */
export type NativeInteractiveSessionSummary = NativeSessionSummary;

/** Every recorded session, newest first. The selector itself lives in src/session/latestSession.ts. */
export function listNativeInteractiveSessions(workspace: string, agentId: string, history = loadSessionEventHistory({ workspace })): NativeInteractiveSessionSummary[] {
  const heads = new Map(history.events.map(row => [row.session_id, row]));
  // A chat whose program is gone is open nowhere any more.
  return summarizeNativeSessions(workspace, agentId, history).map(chat => chat.state === "active" && !answers(heads.get(chat.sessionId)!) ? { ...chat, state: "interrupted" } : chat);
}
function answers(head: EvidenceEvent): boolean { try { assertSessionOwnerAvailable(head); return false; } catch { return true; } }

/** An earlier chat as a person knows it. */
export interface NativeChatRow {
  readonly chat: NativeInteractiveSessionSummary;
  /** The first words of its first question; null when AMC cannot show them. */
  readonly name: string | null;
  /** The AI that was asked last, as the signed record names it. */
  readonly ai: { readonly provider: string; readonly model: string } | null;
}

/**
 * The chats of this agent with an answer in them, newest first, without side questions (/btw) and those in which AMC asked for a short form. When this folder has several accounts, only an owner sees
 * the words of a chat (nativeChatHistory.ts). Reads only.
 */
export function listChats(workspace: string, agentId: string): NativeChatRow[] {
  const history = loadSessionEventHistory({ workspace }), mine = chatsOf(history.events, agentId), named = seesEveryChat(workspace);
  const names = new Map<string, string>(), ais = new Map<string, NativeChatRow["ai"]>();
  for (const row of history.events) {
    if (!mine.has(row.session_id)) continue;
    if (row.event_type === "request/header") {
      const asked = parseRequestHeaderMeta(row.meta_json);
      if (asked !== null) ais.set(row.session_id, { provider: asked.providerId, model: asked.model });
    }
    if (names.has(row.session_id)) continue;
    const words = sentWords(workspace, row);
    if (words !== null) names.set(row.session_id, words === "" ? "" : firstWordsOf(words));
  }
  return listNativeInteractiveSessions(workspace, agentId, history).filter(chat => mine.has(chat.sessionId) && chat.turns > 0 && names.get(chat.sessionId) !== ""
    && !(chat.state === "sealed" && chat.parentSessionId !== null && chat.turns === 1))
    .map(chat => ({ chat, name: named ? names.get(chat.sessionId) ?? null : null, ai: ais.get(chat.sessionId) ?? null }));
}

/** The first words of the chat that `amc chat --continue` takes, empty when AMC cannot show them, null when there is no such chat. */
export function lastChatName(workspace: string, agentId: string): string | null {
  try {
    const latest = resolveLatestSession({ workspace, agentId });
    return latest.ok ? listChats(workspace, agentId).find(row => row.chat.sessionId === latest.session.sessionId)?.name ?? "" : null;
  } catch { return null; } // A folder without a record, or with one that AMC cannot check: the chat itself says why.
}

const DAY = 86_400_000;
/** `today 16:20`, `yesterday 16:20`, `3 Dec 16:20`, and the year when it is another one. */
function when(at: number, now: number): string {
  const day = new Date(at), midnight = new Date(now).setHours(0, 0, 0, 0), time = day.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (at >= midnight) return `today ${time}`;
  if (new Date(at).setHours(0, 0, 0, 0) === new Date(midnight - DAY / 2).setHours(0, 0, 0, 0)) return `yesterday ${time}`;
  return `${day.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(day.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) })} ${time}`;
}

/** `March invoice · yesterday 16:20 · 6 answers · claude-opus-5-6`, and what stands in the way of going on with it. */
export function renderChatRow({ chat, name, ai }: NativeChatRow, now = Date.now()): string {
  return escapeTerminalControls([name ?? "Chat without words to show", when(chat.updatedAt, now), `${chat.turns} answer${chat.turns === 1 ? "" : "s"}`,
    ...(ai === null ? [] : [ai.provider === "stub" ? "made-up answers" : oneLineText(ai.model, 60)]),
    ...(chat.state === "active" ? ["open in another window"] : chat.state === "sealed" ? ["closed"] : chat.state === "interrupted" ? ["broke off"] : [])].join(" · "));
}

/** The last question of a chat and the last answer to it, for the screen. Empty when AMC cannot read or show them. */
export function lastWords(workspace: string, sessionId: string, columns: number | null): string[] {
  if (!seesEveryChat(workspace)) return [];
  const events = loadSessionEventHistory({ workspace, sessionId }).events, byId = new Map(events.map(event => [event.id, event]));
  const question = events.map((row: EvidenceEvent) => sentWords(workspace, row)).filter(words => words !== null).at(-1) ?? null;
  const said = foldSurfaceEntries(events).filter(entry => entry.role === "assistant" && entry.part.kind === "text").at(-1);
  const row = said === undefined ? undefined : byId.get(said.sourceEventId), words = row === undefined ? null : readEventPayload(workspace, row);
  const answer = words?.status === "ok" && sha256Hex(words.bytes) === said!.part.sha256 ? words.bytes.toString("utf8") : null;
  return [...(question === null ? [] : wrapLine(`You asked: ${oneLineText(question, 300)}`, columns)), ...(answer === null ? [] : renderMarkdown(answer, columns))];
}

export function renderNativeInteractiveSession(row: NativeInteractiveSessionSummary): string {
  return escapeTerminalControls(`Session ${row.sessionId} · ${row.source} · ${row.state} · agent ${row.agentId ?? "unknown"} · ${row.turns} turns`
    + ` · parent ${row.parentSessionId ?? "none"} · head ${row.headEventId}`
    + ` · ${row.canResume ? "inspect, verify, resume or fork" : "inspect/verify; resume blocked (requires released native history for this agent)"}`);
}

/**
 * `amc sessions list` (smoke M-6): this agent's native agent-loop sessions, newest first, each with how to resume or
 * inspect it. Read-only derived navigation, like the chat picker. A session whose own record cannot be read is listed
 * first, for every agent, in words (HP-51): it is never dropped and never shown as a usable session.
 */
export function renderNativeSessionList(workspace: string, agentId: string, limit: number): string[] {
  const { history, unreadable } = loadListableSessionHistory(workspace);
  const broken = unreadable.map(entry => {
    const status = entry.disposition === "quarantined" ? "quarantined" : `cannot be read (${entry.code})`;
    return `${oneLineText(entry.sessionId)} · ${status} · ${oneLineText(entry.reason, 1024)}`;
  });
  return [...broken, ...summarizeNativeSessions(workspace, agentId, history).filter(row => row.source === "native" && row.agentId === agentId).slice(0, limit)
    .map(row => escapeTerminalControls(`${row.sessionId} · updated ${new Date(row.updatedAt).toISOString()} · ${row.state} · ${row.turns} turns · `
      + (row.canResume ? `resume: amc agent-loop chat --session ${row.sessionId} (with the original --provider/--model)`
        : `inspect: amc session show ${row.sessionId} · continue in a fork: amc agent-loop chat --fork-from ${row.sessionId}`)))];
}

/** Re-read authenticated metadata after inspection/confirmation and again before dispatch. */
export function assertNativeInteractiveSelection(workspace: string, agentId: string, selected: NativeInteractiveSessionSummary): NativeInteractiveSessionSummary {
  const current = listNativeInteractiveSessions(workspace, agentId).find(row => row.sessionId === selected.sessionId);
  if (!current || current.headEventHash !== selected.headEventHash) throw new Error("This chat changed since you chose it. Choose it again with /resume. Nothing was sent.");
  if (current.source !== "native") throw new Error("This chat was made by another program. AMC can show it with /inspect, but not go on with it.");
  if (current.agentId !== agentId) throw new Error(`This chat belongs to the agent ${current.agentId ?? "unknown"}. Start amc chat with --agent to go on with it.`);
  if (current.state === "active") throw new Error("This chat is open in another window. Close it there, or make a copy here with /fork.");
  if (current.state === "interrupted") throw new Error(`The last answer of this chat broke off. This command repairs it and goes on: amc agent-loop chat --session ${current.sessionId}`);
  if (!current.canResume) throw new Error("This chat is closed for good. A copy can go on: use /fork.");
  return current;
}
