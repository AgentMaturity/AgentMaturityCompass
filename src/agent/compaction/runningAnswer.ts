/**
 * Shortening the answer that is still being written.
 *
 * A long answer fills the memory of the AI by itself: every step adds words, calls and results. When no earlier answer
 * is left to summarize, the oldest finished steps of the running answer are. Whole steps are taken, so a call and its
 * result stay together, and the last steps stay word for word. The person's own words are never part of a summary: the
 * caller splits the range at them (`summarizableRuns`).
 *
 * Claude binds each of its thoughts to everything that stood before it. After any edit of the running answer the
 * thoughts behind the edit are invalid, and newer models refuse the whole request with a 400
 * (https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks, read 2026-12-24). The
 * remedy named there is to leave all of them out, which is valid with adaptive thinking. Manual thinking
 * (`thinking.type: "enabled"`, Claude 4.5 and 4.6) has no such check and needs its thoughts, so it keeps them.
 */
import type { LiveSurfaceEntry } from "../../session/surfaceCompaction.js";
import type { EvidenceEvent } from "../../types.js";

export interface Position { readonly turn: number | null; readonly step: number | null }
type Positions = ReadonlyMap<string, Position>;

/** A short form costs a request, so this many steps lie between two of them in one answer. */
export const STEPS_BETWEEN_SUMMARIES = 6;
/** The last steps of a running answer that always stay word for word, also when a preset keeps fewer. */
export const RUNNING_STEPS_KEPT = 2;
/** A receipt cites at most this many sources. */
const MAX_SOURCES = 256;

/** The first entries of `turn` up to the first of its `recent` steps, cut at a whole step when they are too many. */
export function oldestFinishedSteps<T extends LiveSurfaceEntry>(live: readonly T[], at: Positions, turn: number, recent: readonly Position[]): readonly T[] {
  const place = (entry: T): Position | undefined => at.get(entry.originEventId);
  const first = live.findIndex(entry => entry.role !== "system" && place(entry)?.turn === turn);
  const range: T[] = [];
  for (const entry of first < 0 ? [] : live.slice(first)) {
    const position = place(entry);
    if (entry.role === "system" || position?.turn !== turn || recent.some(kept => kept.turn === turn && kept.step === position.step)) break;
    range.push(entry);
  }
  if (range.length <= MAX_SOURCES) return range;
  const cut = place(range[MAX_SOURCES]!)?.step;
  return range.slice(0, MAX_SOURCES).filter(entry => place(entry)?.step !== cut);
}

/**
 * The runtime-context snapshots in `range` that a newer live one supersedes. AMC writes a complete one before every step,
 * so they stand between the steps and would cut the range into pieces of one step. A signed row names each of them, so
 * words that a person typed are never taken for one.
 */
export function supersededContext(range: readonly LiveSurfaceEntry[], live: readonly LiveSurfaceEntry[], events: readonly EvidenceEvent[]): readonly string[] {
  const delivered = new Set(events.flatMap(row => {
    if (row.event_type !== "audit" || !row.meta_json.includes("context-delivery")) return [];
    const meta = JSON.parse(row.meta_json) as { phase?: unknown; contextEventId?: unknown };
    return meta.phase === "context-delivery" && typeof meta.contextEventId === "string" ? [meta.contextEventId] : [];
  }));
  const newest = live.filter(entry => delivered.has(entry.originEventId)).at(-1)?.originEventId;
  return range.map(entry => entry.originEventId).filter(id => delivered.has(id) && id !== newest);
}

/** Claude's thoughts in `turn`, grouped into neighbours, that an edit of the running answer makes invalid. */
export function boundThoughts(live: readonly LiveSurfaceEntry[], events: readonly EvidenceEvent[], at: Positions, turn: number,
  params: Readonly<Record<string, unknown>> | undefined): readonly (readonly string[])[] {
  if ((params?.thinking as { type?: unknown } | undefined)?.type === "enabled") return [];
  const signed = new Set(events.filter(row => row.event_type === "assistant/block"
    && (JSON.parse(row.meta_json) as { anthropic?: unknown }).anthropic !== undefined).map(row => row.id));
  const runs: string[][] = [];
  let last = -2;
  live.forEach((entry, index) => {
    if (entry.kind !== "thinking" || !signed.has(entry.originEventId) || at.get(entry.originEventId)?.turn !== turn) return;
    if (index === last + 1) runs.at(-1)!.push(entry.originEventId); else runs.push([entry.originEventId]);
    last = index;
  });
  return runs;
}
