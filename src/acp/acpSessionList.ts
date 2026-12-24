/**
 * Going on with an older chat in an editor (`amc acp --keep-chats`). At the end of the connection a chat is put aside and
 * not closed for good, and `session/list` names the chats that this start can open again: the same agent, folder and
 * settings, and no writer that still works on it. An editor often stops its program without a word, so a chat whose
 * program is gone counts as put aside too; opening it settles its records first. The list holds no words of a chat.
 */
import { resolve } from "node:path";
import { realpathSync } from "node:fs";
import type { AgentSession } from "../agent/agentSession.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { summarizeNativeSessions, type NativeSessionSummary } from "../session/latestSession.js";
import { assertSessionContinuationConfiguration, assertSessionContinuationControls } from "../session/sessionContinuationControls.js";
import { loadListableSessionHistory, type SessionEventHistory } from "../session/sessionEventHistory.js";
import { assertSessionOwnerAvailable } from "../session/sessionOwnership.js";
import type { EvidenceEvent } from "../types.js";
import { ACP_MAX_SESSION_ROWS } from "./acpCommittedUpdates.js";
import { ACP_ERROR, AcpFailure } from "./acpErrors.js";
import { ACP_RUNTIME_META_KEY } from "./acpRuntimeContracts.js";

const CHATS_AT_A_TIME = 50;
/** An answer that broke off can be settled when its last row is this old (src/session/sessionRecovery.ts). */
const SETTLED_AFTER_MS = 60_000;

/** The two fingerprints of a start. A chat goes on only under the ones that it began with. */
export interface ChatControls { readonly compositionDigest: string; readonly policyDigest: string }
export type KeptChats = (request: { readonly cwd?: string | null; readonly cursor?: string | null; readonly additionalDirectories?: readonly string[] }) => unknown;
type LeftOut = "ended" | "noQuestion" | "inUse" | "otherSettings" | "heldByAnotherChat" | "tooLong";

const holds = (check: () => unknown): boolean => { try { check(); return true; } catch { return false; } };

/** Why loading this chat would be refused, or null when it opens. */
function leftOut(history: SessionEventHistory, helpers: readonly EvidenceEvent[], rows: readonly EvidenceEvent[], chat: NativeSessionSummary, controls: ChatControls): LeftOut | null {
  if (chat.state === "sealed") return "ended";
  if (chat.turns === 0) return "noQuestion";
  const head = rows.at(-1)!;
  if (!holds(() => assertSessionOwnerAvailable(head))) return "inUse";
  if (rows.filter(row => row.event_type === "turn/seal").length < chat.turns && Date.now() - head.ts <= SETTLED_AFTER_MS) return "inUse";
  if (!holds(() => { assertSessionContinuationConfiguration(rows, controls); })) return "otherSettings";
  if (!holds(() => { assertSessionContinuationControls({ sessions: history.sessions, events: [...rows, ...helpers] }, chat.sessionId); })) return "heldByAnotherChat";
  return rows.length > ACP_MAX_SESSION_ROWS ? "tooLong" : null;
}

const title = ({ updatedAt, turns }: NativeSessionSummary): string =>
  `${new Date(updatedAt).toLocaleString("en-GB", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })}, ${turns} ${turns === 1 ? "question" : "questions"}`;

/** The mark for the next page is the place of the last chat, so a new chat in between moves nothing. */
const place = ({ updatedAt, sessionId }: NativeSessionSummary): string => `${updatedAt}.${sessionId}`;
function after(cursor: string, chat: NativeSessionSummary): boolean {
  const read = /^(\d{1,16})\.([\w-]{1,128})$/.exec(cursor);
  if (!read) throw new AcpFailure(ACP_ERROR.invalidParams, "This mark for the next page is not one that AMC gave. Ask for the list from the start.");
  const at = Number(read[1]);
  return chat.updatedAt < at || (chat.updatedAt === at && chat.sessionId.localeCompare(read[2]!) > 0);
}

const sameFolder = (one: string, other: string): boolean => { try { return realpathSync(resolve(one)) === realpathSync(resolve(other)); } catch { return false; } };

export function keptChats(options: { readonly workspace: string; readonly agentId: string; readonly controls: () => ChatControls; readonly atATime?: number }): KeptChats {
  const atATime = options.atATime ?? CHATS_AT_A_TIME;
  return ({ cwd, cursor, additionalDirectories }) => {
    // Zed compares the folder letter by letter, so each entry has it as the editor wrote it.
    const folder = cwd ?? options.workspace;
    if (!sameFolder(folder, options.workspace) || (additionalDirectories?.length ?? 0) > 0) return { sessions: [] };
    const { history: stored, unreadable } = loadListableSessionHistory(options.workspace);
    const history = { ...stored, events: stored.events.map(row => evidenceWithOpenedMetadata(options.workspace, row)) };
    const rows = new Map<string, EvidenceEvent[]>(), controls = options.controls();
    for (const row of history.events) { const group = rows.get(row.session_id); if (group) group.push(row); else rows.set(row.session_id, [row]); }
    // The rows that name a helper's chat, once for the whole list: only they can say that a chat belongs to another one.
    const helpers = history.events.filter(row => row.meta_json.includes('"childSessionId"'));
    const counts: Partial<Record<LeftOut | "unreadable", number>> = unreadable.length === 0 ? {} : { unreadable: unreadable.length };
    const open = summarizeNativeSessions(options.workspace, options.agentId, history).filter(chat => {
      if (chat.source !== "native" || chat.agentId !== options.agentId) return false;
      const why = leftOut(history, helpers, rows.get(chat.sessionId)!, chat, controls);
      if (why !== null) counts[why] = (counts[why] ?? 0) + 1;
      return why === null;
    });
    const rest = cursor ? open.filter(chat => after(cursor, chat)) : open, page = rest.slice(0, atATime);
    return { sessions: page.map(chat => ({ sessionId: chat.sessionId, cwd: folder, title: title(chat), updatedAt: new Date(chat.updatedAt).toISOString() })),
      ...(rest.length > atATime ? { nextCursor: place(page.at(-1)!) } : {}),
      ...(Object.keys(counts).length === 0 ? {} : { _meta: { [ACP_RUNTIME_META_KEY]: { leftOut: counts } } }) };
  };
}

/** Put a chat aside, so that it can go on later. One without a question is closed: nobody looks for it again. */
export async function putAside(session: AgentSession): Promise<void> {
  const asked = (session.readStoredEvents?.() ?? session.readEvents()).some(row => row.event_type === "turn/start");
  await (asked && session.release ? session.release() : session.close());
}
