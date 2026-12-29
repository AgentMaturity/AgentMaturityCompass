/** What a part of a chat is, for a person who reads a list of them: whether AMC wrote it, and how it begins. */
import { evidenceWithOpenedMetadata } from "../../ledger/encryption/ledgerCipher.js";
import { isContextSnapshot } from "../../prompt/assembly/interpolate.js";
import { redactSdkText } from "../../sdk/amcEvidence.js";
import { readEventPayload } from "../../session/eventPayload.js";
import { isHandoffNote } from "../../session/handoffNote.js";
import { notesOfAmc } from "../../session/memoryParts.js";
import { loadSessionEventHistory } from "../../session/sessionEventHistory.js";
import { readPersonWords } from "../../session/spill/spillInput.js";
import { firstWordsOf } from "../../studio/nativeTaskNames.js";
import type { EvidenceEvent } from "../../types.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { callTarget } from "../nativeInteractiveResults.js";

export interface ChatPart { readonly ofAmc: boolean; readonly begins: string }

function outputOf(text: string): string {
  try { const { output } = JSON.parse(text) as { readonly output?: unknown }; return typeof output === "string" ? output : text; } catch { return text; }
}

/** The parts of this chat by their rows. A copy holds the notes of the chat before it without the row that names them, so there their own first line tells. */
export function chatParts(workspace: string, sessionId: string): ReadonlyMap<unknown, ChatPart> {
  const rows = loadSessionEventHistory({ workspace, sessionId }).events.map(row => evidenceWithOpenedMetadata(workspace, row)), notes = notesOfAmc(rows);
  const partOf = (row: EvidenceEvent): ChatPart => {
    const read = row.event_type === "user/message" ? readPersonWords(workspace, row, rows) : readEventPayload(workspace, row);
    const text = read.status === "ok" ? read.bytes.toString("utf8") : "", snapshot = row.event_type === "user/message" && isContextSnapshot(text);
    const words = row.event_type === "tool/call" ? `${String((JSON.parse(row.meta_json) as { readonly toolName?: unknown }).toolName ?? "")} ${callTarget(workspace, row)}`
      : firstWordsOf(redactSdkText(row.event_type === "tool/result" ? outputOf(text) : snapshot ? text.slice(text.indexOf("\n\n") + 2) : text));
    return { ofAmc: notes.has(row.id) || snapshot || (row.event_type === "user/message" && isHandoffNote(text)), begins: escapeTerminalControls(words.trim()) };
  };
  return new Map(rows.map(row => [row.id, partOf(row)]));
}
