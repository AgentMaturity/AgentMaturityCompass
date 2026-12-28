/**
 * The signed row that says in which copy of the folder a chat works (src/toolhub/folderCopy.ts makes the copies). It stands
 * near the start of the chat, and everything that opens the chat again reads the place there. A chat without it works in the
 * folder itself.
 */
import type { EvidenceEvent } from "../types.js";
import { readNativeSessionEvents } from "./readNativeSessionEvents.js";
import { extractEnvelope } from "./sessionTypes.js";

export const CHAT_IN_COPY = "CHAT_WORKS_IN_COPY";

/** The copy that this chat works in, out of its own rows. Two that disagree are no name of any copy, so nothing fits them. */
export function copyOfRows(rows: readonly EvidenceEvent[]): string | undefined {
  const names = rows.flatMap((row) => {
    if (row.event_type !== "audit" || !row.meta_json.includes(CHAT_IN_COPY) || extractEnvelope(row.meta_json) === null) return [];
    const meta = JSON.parse(row.meta_json) as { readonly auditType?: unknown; readonly folderCopy?: unknown };
    return meta.auditType === CHAT_IN_COPY ? [String(meta.folderCopy)] : [];
  });
  return names.length === 0 ? undefined : [...new Set(names)].join(" ");
}

/** The copy that the chat with this id works in. Without a record that AMC can read, the tools of the chat refuse later (src/tools/chatCopy.ts). */
export function copyOfChat(workspace: string, sessionId: string): string | undefined {
  try { return copyOfRows(readNativeSessionEvents(workspace, sessionId)); } catch { return undefined; }
}

/**
 * For whoever opens a chat: one that begins in a copy says so in its record, before its first step. A new chat that goes on
 * from it does the same. A chat that was opened again said it already.
 */
export function placeInCopy(session: { readEvents(): readonly EvidenceEvent[];
  recordProjectedEvidence(row: { readonly eventType: "audit"; readonly payload: string; readonly meta: Record<string, unknown> }): unknown }, folderCopy: string | undefined): void {
  if (folderCopy === undefined || copyOfRows(session.readEvents()) !== undefined) return;
  const row = { auditType: CHAT_IN_COPY, folderCopy };
  session.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(row), meta: row });
}
