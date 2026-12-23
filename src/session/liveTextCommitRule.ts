/**
 * Record before display for the live text preview (HP-27).
 *
 * The live preview (`--stream`, stream-json `text_delta`, chat) shows model text while the stream is still running, and
 * the authenticated `assistant/block` rows are written only when the stream settles. So that nothing reaches a person
 * before a signed record commits to it, the preview releases text in flushes, and before each flush it writes a signed
 * `LIVE_TEXT_COMMITTED` audit row: per text block (by its durable ordinal), the UTF-8 byte count and SHA-256 of the raw
 * provider text received so far. The row carries digests, never the text again. When the stream settles, one
 * `LIVE_TEXT_SETTLED` row compares the last commitment with the recorded blocks:
 *  - `complete`: the request completed and every committed block was recorded in full, as committed;
 *  - `prefix`: each commitment is a prefix of its recorded block (a cut-off stream, or text after the last flush);
 *  - `mismatch`: a recorded block does not start with the committed text.
 * A `mismatch` also writes one `LIVE_TEXT_MISMATCH` row naming the request and the differing blocks, and the person who
 * watched the text is told once that the signed record is the authoritative text. Nothing is retried or stopped.
 * The rows are audit rows with no surface entry, so they never become model history and request bytes do not change.
 * A session without a live preview (no `--stream`, the isolated sampling and evaluator sessions) has none of them, and
 * a session recorded before this change has none; the checks below apply only where the rows exist.
 */
import type { EvidenceEvent } from "../types.js";

export const LIVE_TEXT_COMMITTED_AUDIT = "LIVE_TEXT_COMMITTED";
const LIVE_TEXT_SETTLED_AUDIT = "LIVE_TEXT_SETTLED";
const LIVE_TEXT_MISMATCH_AUDIT = "LIVE_TEXT_MISMATCH";
/** The one line a person reads when the live text they saw differs from the signed record. */
export const LIVE_TEXT_MISMATCH_WORDS = "The live text shown differs from the text in the signed record. The signed record is the authoritative text.";
/**
 * A flush happens at the first text, at the end of each text block and of the reply, and otherwise when this long has
 * passed (checked when the next text arrives). Every flush signs a row, so its size never starts one: a fast model
 * would sign many rows a second. Every reading of a session checks all its rows again, and Studio reads at most 16 MiB
 * of row data of one session, so in a session with more than 1,000 rows the wait grows with the number of rows.
 */
export function liveTextPauseMs(sessionRows: number): number { return Math.max(500, sessionRows / 2); }

export type LiveTextVerdict = "complete" | "prefix" | "mismatch";
export interface LiveTextBlockCommit { readonly ordinal: number; readonly bytes: number; readonly sha256: string }

export function liveTextCommittedMeta(headerEventId: string, blocks: readonly LiveTextBlockCommit[]): Record<string, unknown> {
  return { auditType: LIVE_TEXT_COMMITTED_AUDIT, version: 1, headerEventId, blocks };
}

export function liveTextSettledMeta(input: { headerEventId: string; outcomeEventId: string; verdict: LiveTextVerdict;
  blocks: readonly (LiveTextBlockCommit & { readonly eventId: string | null })[] }): Record<string, unknown> {
  return { auditType: LIVE_TEXT_SETTLED_AUDIT, version: 1, ...input };
}

export function liveTextMismatchMeta(input: { headerEventId: string; outcomeEventId: string; ordinals: readonly number[] }): Record<string, unknown> {
  return { auditType: LIVE_TEXT_MISMATCH_AUDIT, version: 1, ...input };
}

type Meta = Record<string, unknown>;
const metaOf = (row: EvidenceEvent): Meta => { try { return JSON.parse(row.meta_json) as Meta; } catch { return {}; } };
const isSha = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function blockCommits(value: unknown): LiveTextBlockCommit[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const out: LiveTextBlockCommit[] = [];
  for (const item of value as Meta[]) {
    if (typeof item !== "object" || item === null || !isCount(item.ordinal) || !isCount(item.bytes) || !isSha(item.sha256)) return null;
    out.push({ ordinal: item.ordinal, bytes: item.bytes, sha256: item.sha256 });
  }
  return out;
}

/**
 * Problems with live text commitments, in plain words; empty when the rule holds or the rows are absent.
 * Checked from the record alone: every commitment names an earlier request header of its session and comes before that
 * request settles; a block's committed length never shrinks; one settlement per request names that request's outcome
 * and repeats the last commitment of every committed block; and a `complete` settlement belongs to a completed request
 * whose recorded block rows hash to the committed digests.
 */
export function liveTextCommitProblems(events: readonly EvidenceEvent[]): string[] {
  const problems: string[] = [];
  const rows = new Map<string, EvidenceEvent>();
  const committed = new Map<string, Map<number, LiveTextBlockCommit>>();
  const settled = new Set<string>();
  for (const row of events) {
    rows.set(row.id, row);
    if (row.event_type !== "audit") continue;
    const meta = metaOf(row);
    if (meta.auditType !== LIVE_TEXT_COMMITTED_AUDIT && meta.auditType !== LIVE_TEXT_SETTLED_AUDIT) continue;
    const header = typeof meta.headerEventId === "string" ? rows.get(meta.headerEventId) : undefined;
    const blocks = blockCommits(meta.blocks);
    if (meta.version !== 1 || header?.event_type !== "request/header" || header.session_id !== row.session_id || blocks === null) {
      problems.push(`live text row ${row.id} is malformed or names no earlier request of its session`);
      continue;
    }
    if (settled.has(header.id)) { problems.push(`live text row ${row.id} comes after request ${header.id} settled its live text`); continue; }
    const state = committed.get(header.id) ?? new Map<number, LiveTextBlockCommit>();
    if (meta.auditType === LIVE_TEXT_COMMITTED_AUDIT) {
      for (const block of blocks) {
        const before = state.get(block.ordinal);
        if (before !== undefined && (block.bytes < before.bytes || (block.bytes === before.bytes && block.sha256 !== before.sha256))) {
          problems.push(`live text row ${row.id} shrinks or changes block ${block.ordinal} of request ${header.id}`);
        }
        state.set(block.ordinal, block);
      }
      committed.set(header.id, state);
      continue;
    }
    settled.add(header.id);
    problems.push(...settlementProblems(row, meta, blocks, state, rows));
  }
  return problems;
}

function settlementProblems(row: EvidenceEvent, meta: Meta, blocks: readonly LiveTextBlockCommit[],
  state: ReadonlyMap<number, LiveTextBlockCommit>, rows: ReadonlyMap<string, EvidenceEvent>): string[] {
  const outcome = typeof meta.outcomeEventId === "string" ? rows.get(meta.outcomeEventId) : undefined;
  const outcomeHeader = outcome === undefined ? undefined : metaOf(outcome).headerEventId;
  if ((outcome?.event_type !== "request/response" && outcome?.event_type !== "request/failure") || outcomeHeader !== meta.headerEventId) {
    return [`live text settlement ${row.id} does not name its request's outcome`];
  }
  const repeats = blocks.length === state.size && blocks.every(block => {
    const last = state.get(block.ordinal);
    return last !== undefined && last.bytes === block.bytes && last.sha256 === block.sha256;
  });
  if (!repeats) return [`live text settlement ${row.id} does not repeat the last commitment of each block`];
  if (meta.verdict === "prefix" || meta.verdict === "mismatch") return [];
  if (meta.verdict !== "complete") return [`live text settlement ${row.id} has an unknown verdict`];
  if (outcome.event_type !== "request/response") return [`live text settlement ${row.id} says complete for a failed request`];
  const ids = Array.isArray(meta.blocks) ? (meta.blocks as Meta[]).map(block => block.eventId) : [];
  const recorded = blocks.every((block, index) => {
    const blockRow = typeof ids[index] === "string" ? rows.get(ids[index] as string) : undefined;
    return blockRow?.event_type === "assistant/block" && blockRow.payload_sha256.toLowerCase() === block.sha256;
  });
  return recorded ? [] : [`live text settlement ${row.id} says complete, but a recorded block differs from the text shown`];
}

/** `amc session show`: one line per request whose live text differed from its signed record. */
export function describeLiveTextMismatches(events: readonly EvidenceEvent[]): string[] {
  return events.flatMap(row => {
    if (row.event_type !== "audit") return [];
    const meta = metaOf(row);
    if (meta.auditType !== LIVE_TEXT_MISMATCH_AUDIT) return [];
    const request = typeof meta.headerEventId === "string" ? meta.headerEventId.replace(/[^\w.:-]/g, "?").slice(0, 80) : "unknown";
    return [`Live text of request ${request}: ${LIVE_TEXT_MISMATCH_WORDS}`];
  });
}
