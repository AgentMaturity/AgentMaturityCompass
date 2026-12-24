/**
 * What leaves the memory of an AI when a person puts a short form in its place. The page and the terminal use the same
 * choice. The person's own words stay, because they say what the AI may do and may not do. What AMC told the AI at the
 * start stays too. Everything that leaves keeps its signed row.
 */
import { boundThoughts } from "../agent/compaction/runningAnswer.js";
import type { EvidenceEvent } from "../types.js";
import { notesOfAmc } from "./memoryParts.js";
import type { describeMeasuredLiveEntries } from "./surfaceCompaction.js";

type Entry = ReturnType<typeof describeMeasuredLiveEntries>[number];

/** A receipt names at most this many parts. */
const MOST_PARTS = 256;
/** A longer text of the person was pasted. It goes with the rest. */
const PASTED_BYTES = 16 * 1024;
/** So many answers have to stand before a short form is worth a request. */
export const FEWEST_ANSWERS = 3;

/** Actions without their one result, or the other way round, cannot leave. Their ids are in the slot. */
function pairs(entries: readonly Entry[]): ReadonlySet<string> {
  const seen = new Map<string, string[]>();
  for (const { kind, slot } of entries) if (kind === "tool_use" || kind === "tool_result") {
    const id = slot.slice(kind.length + 1);
    seen.set(id, [...seen.get(id) ?? [], kind]);
  }
  return new Set([...seen].filter(([, kinds]) => kinds.length === 2 && kinds[0] === "tool_use" && kinds[1] === "tool_result").map(([id]) => id));
}

/** Cuts neighbours into pieces that one receipt can name. An action and its result stay in one piece. */
function cut(run: readonly Entry[]): readonly (readonly string[])[] {
  const pieces: string[][] = [], open = new Set<string>();
  let piece: string[] = [], whole = 0;
  for (const { originEventId, kind, slot } of run) {
    if (piece.length === MOST_PARTS) {
      if (whole === 0) throw new Error("one step has more parts than a receipt can name");
      pieces.push(piece.slice(0, whole));
      piece = piece.slice(whole);
      whole = 0;
    }
    piece.push(originEventId);
    if (kind === "tool_use") open.add(slot.slice(kind.length + 1));
    if (kind === "tool_result") open.delete(slot.slice(kind.length + 1));
    if (open.size === 0) whole = piece.length;
  }
  return piece.length === 0 ? pieces : [...pieces, piece];
}

/**
 * The pieces that leave, in the order of the chat. `wish`: the row of the message that asked for the short form.
 * Null: the words of a part are gone already (`amc retention run`), so nothing can be measured.
 */
export function shortenParts(entries: readonly Entry[], rows: readonly EvidenceEvent[], wish: string): readonly (readonly string[])[] | null {
  const at = entries.findIndex(({ originEventId }) => originEventId === wish);
  if (at < 0) return [];
  const older = entries.slice(0, at), whole = pairs(older), notes = notesOfAmc(rows);
  const newestNote = entries.filter(({ originEventId }) => notes.has(originEventId)).at(-1)?.originEventId;
  // ponytail: a file that AMC read again after a shortening of its own counts as words of the person here. AMC's next shortening takes it out.
  const stays = ({ role, kind, slot, bytes, originEventId }: Entry): boolean => role === "system"
    || (notes.has(originEventId) ? originEventId === newestNote : role === "user" && kind === "text" && (bytes ?? 0) <= PASTED_BYTES)
    || ((kind === "tool_use" || kind === "tool_result") && !whole.has(slot.slice(kind.length + 1)));
  const runs: Entry[][] = [[]];
  for (const entry of older) if (stays(entry)) runs.push([]); else runs.at(-1)!.push(entry);
  if (runs.flat().some(({ bytes }) => bytes === null)) return null;
  // Claude binds a thought to everything before it, so the thoughts of the short form itself cannot stay behind the change.
  const answer = entries.slice(at), here = new Map(answer.map(({ originEventId }) => [originEventId, { turn: 0, step: null }]));
  return [...runs.flatMap(cut), ...boundThoughts(answer, rows, here, 0, undefined)];
}
