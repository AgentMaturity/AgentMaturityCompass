import { besideAnother, listChats as personChats } from "../session/chatRows.js";
import { resolveLatestSession, summarizeNativeSessions, type NativeSessionSummary } from "../session/latestSession.js";
import { lastFinishedTurn, selectForkPrefix } from "../session/forkConversation.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { readEventPayload } from "../session/eventPayload.js";
import { FORK_TOKEN_COUNTS_AUDIT } from "../session/sessionTokenCounts.js";
import { foldSurfaceEntries } from "../session/surfaceProjection.js";
import { readTurnEndMeta } from "../session/turnLifecycleMeta.js";
import { sessionWaits } from "../studio/handedOver.js";
import { firstWordsOf, UNREADABLE } from "../studio/nativeTaskNames.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { escapeTerminalControls, oneLineText } from "../utils/terminalEscape.js";
import { renderMarkdown, wrapLine } from "../utils/terminalMarkdown.js";
import { chatsOf, seesEveryChat, sentWords } from "./nativeChatHistory.js";
import { whereItStands } from "./whereItStands.js";

/** Derived navigation only: selection never claims a writer or grants execution. */
export type NativeInteractiveSessionSummary = NativeSessionSummary & { readonly waits?: "plan" | "question" | undefined };

/** The words of the list of chats in the console. What the plan or the question says is not among them. */
export const WAITS = { plan: "has a plan for you", question: "asks you something" } as const;

/** Every recorded session, newest first, without the one-line records that say yes to a tool program or switch it (src/mcp/nativeMcpAudit.ts). The selector itself lives in src/session/latestSession.ts. */
export const listNativeInteractiveSessions = (workspace: string, agentId: string, history = loadSessionEventHistory({ workspace })): NativeInteractiveSessionSummary[] =>
  summarizeNativeSessions(workspace, agentId, history).filter(row => row.agentId !== "mcp-pin");

/** An earlier chat as a person knows it. */
export interface NativeChatRow {
  readonly chat: NativeInteractiveSessionSummary;
  /** What the person called it (namedChats), else the first words of its first question; null when AMC cannot show them. */
  readonly name: string | null;
  /** The AI that was asked last, as the signed record names it. */
  readonly ai: { readonly provider: string; readonly model: string } | null;
  /** Where that AI was asked, by the same record. */
  readonly address?: string | undefined;
  /** When it began as a new chat, and with which AI. A copy tells that of the chat it comes from, unless no AI answered there. */
  readonly begun?: { readonly at: number; readonly ai?: NativeChatRow["ai"]; readonly address?: string | undefined } | undefined;
  /** A newer chat of this list holds all of it, because the person took another AI there or another level of thinking. */
  readonly goneOn?: true;
}

/**
 * The chats of this agent with an answer in them, newest first, without side questions (/btw) and those in which AMC asked for a short form. When this folder has several accounts, only an owner sees
 * the words of a chat (nativeChatHistory.ts). Reads only.
 */
export function listChats(workspace: string, agentId: string): NativeChatRow[] {
  const history = loadSessionEventHistory({ workspace }), mine = chatsOf(history.events, agentId), named = seesEveryChat(workspace);
  const names = new Map<string, string>(), ais = new Map<string, Pick<NativeChatRow, "ai" | "address">>(), firsts = new Map(ais), own = new Map<string, EvidenceEvent[]>();
  for (const row of history.events) {
    if (!mine.has(row.session_id)) continue;
    const rows = own.get(row.session_id);
    if (rows === undefined) own.set(row.session_id, [row]); else rows.push(row);
    if (row.event_type === "request/header") {
      const asked = parseRequestHeaderMeta(row.meta_json);
      if (asked !== null) ais.set(row.session_id, { ai: { provider: asked.providerId, model: asked.model }, address: asked.physicalRoute?.baseUrl });
      if (!firsts.has(row.session_id) && asked !== null) firsts.set(row.session_id, ais.get(row.session_id)!);
    }
    if (names.has(row.session_id)) continue;
    const words = sentWords(workspace, row);
    if (words !== null) names.set(row.session_id, words === "" ? "" : firstWordsOf(words));
  }
  const shown = listNativeInteractiveSessions(workspace, agentId, history).filter(chat => mine.has(chat.sessionId) && chat.turns > 0 && names.get(chat.sessionId) !== ""
    && !besideAnother(chat));
  const held = new Set(shown.flatMap(({ sessionId }) => {
    const rows = own.get(sessionId) ?? [], open = rows.find(row => row.event_type === "session/open");
    // Only a copy with every step carries the counts of its chat along. One with the words alone leaves the steps behind, so that chat stays in the list.
    if (open === undefined || !rows.some(row => row.event_type === "audit" && row.meta_json.includes(FORK_TOKEN_COUNTS_AUDIT))) return [];
    const { parentSession: from } = JSON.parse(open.meta_json) as { readonly parentSession?: { readonly sessionId: string; readonly forkTurn?: number } };
    return shown.some(chat => chat.sessionId === from?.sessionId && chat.turns === from.forkTurn) ? [from!.sessionId] : [];
  }));
  const begun = (id: string): NativeChatRow["begun"] => {
    const open = own.get(id)?.find(row => row.event_type === "session/open");
    if (open === undefined) return undefined;
    const { parentSession: from } = JSON.parse(open.meta_json) as { readonly parentSession?: { readonly sessionId: string } };
    return from !== undefined && own.has(from.sessionId) && firsts.get(from.sessionId)?.ai?.provider !== "stub" ? begun(from.sessionId) : { at: open.ts, ...firsts.get(id) };
  };
  return shown.map(chat => ({ begun: begun(chat.sessionId), chat: { ...chat, waits: chat.state === "sealed" ? undefined : sessionWaits(workspace, own.get(chat.sessionId) ?? []) }, name: named ? names.get(chat.sessionId) ?? null : null, ai: null, ...ais.get(chat.sessionId), ...(held.has(chat.sessionId) ? { goneOn: true as const } : {}) }));
}

/** The same chats with the names that `amc sessions list` and the page show: what the person called them, else their first words. */
export function namedChats(workspace: string, agentId: string): NativeChatRow[] {
  const rows = listChats(workspace, agentId);
  let names: ReadonlyMap<string | null, string>;
  try { names = new Map(personChats(workspace, agentId).rows.map(row => [row.sessionId, row.name])); }
  catch { return rows; } // the first words are there already
  return rows.map(row => { const name = names.get(row.chat.sessionId); return name === undefined || name === UNREADABLE ? row : { ...row, name }; });
}

/** The name of the chat that `amc chat --continue` takes, empty when AMC cannot show them, null when there is no such chat. */
export function lastChatName(workspace: string, agentId: string): string | null {
  try {
    const latest = resolveLatestSession({ workspace, agentId, brokenOff: true }), id = latest.newerOpen ?? (latest.ok ? latest.session.sessionId : null);
    return id === null ? null : namedChats(workspace, agentId).find(row => row.chat.sessionId === id)?.name ?? "";
  } catch { return null; } // A folder without a record, or with one that AMC cannot check: the chat itself says why.
}

const DAY = 86_400_000;
/** `today 16:20`, `yesterday 16:20`, `3 Dec 16:20`, and the year when it is another one. */
export function when(at: number, now: number): string {
  const day = new Date(at), midnight = new Date(now).setHours(0, 0, 0, 0), time = day.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (at >= midnight) return `today ${time}`;
  if (new Date(at).setHours(0, 0, 0, 0) === new Date(midnight - DAY / 2).setHours(0, 0, 0, 0)) return `yesterday ${time}`;
  return `${day.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(day.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) })} ${time}`;
}

/** `March invoice · yesterday 16:20 · 6 answers · claude-opus-5-6`, and what stands in the way of going on with it. */
export function renderChatRow({ chat, name, ai }: NativeChatRow, now = Date.now()): string {
  return escapeTerminalControls([name ?? "Chat without words to show", when(chat.updatedAt, now), `${chat.turns} answer${chat.turns === 1 ? "" : "s"}`,
    ...(ai === null ? [] : [ai.provider === "stub" ? "made-up answers" : oneLineText(ai.model, 60)]),
    ...(chat.waits === undefined ? [] : [WAITS[chat.waits]]),
    ...(chat.state === "active" ? ["open in another window"] : chat.state === "sealed" ? ["finished"] : chat.state === "interrupted" ? ["broke off"] : [])].join(" · "));
}

const BROKE_OFF = "The last answer of this chat broke off. AMC puts its record in order with your next question.";
const STILL_WRITTEN = "The answer to this question is still being written in another window.";
const NOT_IN_COPY = "This copy ends here. The question after it has no whole answer, so it is not in the copy.";
const STOPPED = "This answer was stopped before its end.";

/** The last question of a chat, after some hours with where the work stands, and the answer to it, for the screen. Where that answer broke off a sentence says so. `copy`: the last question that a copy takes along. The words stay out when AMC cannot read or show them. */
export function lastWords(workspace: string, sessionId: string, columns: number | null, copy: boolean): string[] {
  const history = loadSessionEventHistory({ workspace, sessionId }), all = history.events, end = lastFinishedTurn(all), events = copy && end !== undefined ? selectForkPrefix(all, end).rows : all;
  const ended = events.filter(row => row.event_type === "turn/end").at(-1), stopped = ended !== undefined && readTurnEndMeta(ended.meta_json)?.reason === "cancelled";
  const noEnd = end !== undefined ? wrapLine(copy ? NOT_IN_COPY : summarizeNativeSessions(workspace, "", history)[0]?.state === "active" ? STILL_WRITTEN : BROKE_OFF, columns) : stopped ? [STOPPED] : [];
  if (!seesEveryChat(workspace)) return noEnd;
  let asked = events.length - 1, question: string | null = null;
  while (asked >= 0 && (question = sentWords(workspace, events[asked]!)) === null) asked -= 1;
  const said = foldSurfaceEntries(events).filter(entry => entry.role === "assistant" && entry.part.kind === "text").at(-1), at = events.findIndex(event => event.id === said?.sourceEventId);
  const words = at < asked || at < 0 ? null : readEventPayload(workspace, events[at]!); // an older answer is none to this question
  const answer = words?.status === "ok" && sha256Hex(words.bytes) === said!.part.sha256 ? words.bytes.toString("utf8") : null;
  const stands = whereItStands(workspace, sessionId);
  return [...(question === null ? [] : wrapLine(stands?.away ? stands.line : `You asked: ${escapeTerminalControls(question.replace(/\s+/g, " ").slice(0, 300))}`, columns)), ...(answer === null ? [] : renderMarkdown(answer, columns)), ...noEnd];
}

export function renderNativeInteractiveSession(row: NativeInteractiveSessionSummary): string {
  return escapeTerminalControls(`Session ${row.sessionId} · ${row.source} · ${row.state} · agent ${row.agentId ?? "unknown"} · ${row.turns} turns${row.waits === undefined ? "" : ` · ${WAITS[row.waits]}`}`
    + ` · parent ${row.parentSessionId ?? "none"} · head ${row.headEventId}`
    + ` · ${row.canResume ? "inspect, verify, resume or fork" : "inspect/verify; resume blocked (requires released native history for this agent)"}`);
}

/** Re-read authenticated metadata after inspection/confirmation and again before dispatch. */
export function assertNativeInteractiveSelection(workspace: string, agentId: string, selected: NativeInteractiveSessionSummary): NativeInteractiveSessionSummary {
  const current = listNativeInteractiveSessions(workspace, agentId).find(row => row.sessionId === selected.sessionId);
  if (!current || current.headEventHash !== selected.headEventHash) throw new Error("This chat changed since you chose it. Choose it again with /resume. Nothing was sent.");
  if (current.source !== "native") throw new Error("This chat was made by another program. AMC can show it with /inspect, but not go on with it.");
  if (current.agentId !== agentId) throw new Error(`This chat belongs to the agent ${current.agentId ?? "unknown"}. Start amc chat with --agent to go on with it.`);
  if (current.state === "active") throw new Error("This chat is open in another window. Close it there, or make a copy here with /fork.");
  if (!current.canResume && current.state !== "interrupted") throw new Error("This chat is finished. A copy can go on: use /fork.");
  return current;
}
