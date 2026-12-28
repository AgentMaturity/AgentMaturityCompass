import { evidenceWithOpenedMetadata } from "../../ledger/encryption/ledgerCipher.js";
import { notesOfAmc } from "../../session/memoryParts.js";
import { foldSurfaceEntries } from "../../session/surfaceProjection.js";
import { inspectSessionCompaction } from "../../session/sessionCompactionWorkflow.js";
import { readNativeSessionEvents } from "../../session/readNativeSessionEvents.js";
import type { EvidenceEvent } from "../../types.js";
import { callTarget } from "../nativeInteractiveResults.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import type { ChatCommand } from "./command.js";

const GROUPS = ["Instructions and notes", "Your messages", "Answers", "Steps and their results", "Pictures and sound"] as const;
type Entry = Pick<ReturnType<typeof foldSurfaceEntries>[number], "role"> & { readonly kind: string; readonly bytes: number | null };

function groupOf({ role, kind }: Entry): number {
  if (kind === "image" || kind === "audio") return 4;
  if (kind === "tool_use" || kind === "tool_result") return 3;
  return role === "system" ? 0 : role === "user" ? 1 : 2;
}

/** What each group holds of the chat, in whole percent that add up to 100. All 0 when there is nothing. */
export function shares(entries: readonly Entry[]): readonly number[] {
  const sizes = GROUPS.map((_, at) => entries.filter(entry => groupOf(entry) === at).reduce((sum, entry) => sum + (entry.bytes ?? 0), 0)), all = sizes.reduce((sum, size) => sum + size, 0);
  if (all === 0) return sizes;
  const exact = sizes.map(size => size / all * 100), whole = exact.map(Math.floor);
  const missing = 100 - whole.reduce((sum, part) => sum + part, 0);
  const next = exact.map((part, at) => ({ at, rest: part - whole[at]! })).sort((one, other) => other.rest - one.rest).slice(0, missing).map(one => one.at);
  return whole.map((part, at) => part + (next.includes(at) ? 1 : 0));
}

const metaOf = (row: EvidenceEvent) => JSON.parse(row.meta_json) as { readonly toolCallId?: unknown; readonly toolName?: unknown };
/** How large a part is, for a person: bytes below a thousand, whole KB from there on. */
export const size = (bytes: number): string => bytes < 1000 ? `${bytes} bytes` : `${Math.round(bytes / 1000).toLocaleString("en-US")} KB`;

export const context: ChatCommand = {
  name: "context",
  group: "see",
  pro: true,
  needsChat: true,
  description: "Show what fills this chat",
  async run(_, { workspace, sessionId, log, say, own }) {
    const { entries } = inspectSessionCompaction(workspace, sessionId!), rows = new Map(readNativeSessionEvents(workspace, sessionId!).map(row => [row.id, evidenceWithOpenedMetadata(workspace, row)]));
    // What AMC itself wrote to the AI has the role of the person. It counts with the instructions, as on the page.
    const notes = notesOfAmc([...rows.values()]), parts = shares(entries.map(entry => notes.has(entry.sourceEventId) ? { ...entry, role: "system" as const } : entry));
    if (parts.every(part => part === 0)) { say("There is nothing in this chat yet."); return; }
    say("What the AI reads with your next question:");
    GROUPS.forEach((name, at) => { log(`  ${name.padEnd(24)}${"█".repeat(Math.round(parts[at]! / 5)).padEnd(20, "░")} ${String(parts[at]).padStart(3)}%`); });
    const calls = new Map([...rows.values()].filter(row => row.event_type === "tool/call").map(row => [metaOf(row).toolCallId, row]));
    const largest = entries.filter(entry => entry.kind === "tool_result" && (entry.bytes ?? 0) > 0).sort((one, other) => other.bytes! - one.bytes!).slice(0, 3);
    if (largest.length > 0) say("The largest results:");
    for (const entry of largest) {
      const call = calls.get(metaOf(rows.get(entry.sourceEventId)!).toolCallId);
      log(`  ${size(entry.bytes!).padEnd(10)} ${escapeTerminalControls(call === undefined ? "a step" : String(metaOf(call).toolName))} ${callTarget(workspace, call)}`.trimEnd());
    }
    const { promptTokens, windowTokens } = own.fill() ?? { promptTokens: null, windowTokens: null };
    if (promptTokens !== null) say(`Your last question was about ${promptTokens.toLocaleString("en-US")} tokens for the AI${windowTokens === null || windowTokens <= 0 ? "" : `, ${Math.round(promptTokens / windowTokens * 100)}% of what it can read at once`}.`);
    say("/compact makes the chat shorter.");
  }
};
