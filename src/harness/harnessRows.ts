/**
 * HP-35: reading a session's `HARNESS_RECORD` rows back (`amc session show`, `amc agent-loop verify`, `amc harness`,
 * A4 Review). Each row's record is parsed strictly and its digest recomputed; a row that does not parse or whose digest
 * does not match its record is reported as a problem, never shown as a harness.
 */
import { z } from "zod";
import type { EvidenceEvent } from "../types.js";
import { harnessDigest, harnessRecordSchema, workspaceHarnessDigest, type HarnessRecord } from "./harnessRecord.js";

export const HARNESS_AUDIT = "HARNESS_RECORD";
const PROBLEM_CODE = /^[a-z0-9:-]{1,64}$/;

export interface HarnessRow {
  readonly eventId: string;
  readonly harnessDigest: string | null;
  readonly workspaceDigest: string | null;
  /** Null when the row's record does not parse (or the row says the record could not be built). */
  readonly record: HarnessRecord | null;
  readonly problem: string | null;
  /** The skill roots and home the record was read with (context, unhashed), for `amc harness verify`. */
  readonly inputs: { readonly skillRoots: readonly string[]; readonly amcHome: string | null } | null;
}

const inputsSchema = z.strictObject({ skillRoots: z.array(z.string().max(4096)).max(512), amcHome: z.string().max(4096).nullable() });

type Row = Pick<EvidenceEvent, "event_type" | "meta_json"> & { readonly id?: string };
const metaOf = (row: Row): Record<string, unknown> | null => {
  if (row.event_type !== "audit" || row.meta_json === null || !row.meta_json.includes(HARNESS_AUDIT)) return null;
  try {
    const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
    return meta.auditType === HARNESS_AUDIT ? meta : null;
  } catch {
    return { auditType: HARNESS_AUDIT, problem: "row-unreadable" }; // reported as a row that could not be read
  }
};

/** Every harness row of a session, in order. Digests are recomputed from the record; a row whose digest does not match is a problem. */
export function harnessRowsOf(events: readonly Row[]): HarnessRow[] {
  return events.flatMap(row => {
    const meta = metaOf(row);
    if (meta === null) return [];
    const parsed = harnessRecordSchema.safeParse(meta.record);
    const record = parsed.success ? parsed.data : null;
    const claimed = typeof meta.harnessDigest === "string" ? meta.harnessDigest : null;
    // The row's own words are taken only as a fixed code; anything else (free text from an edited row) is "row-unreadable".
    const stated = meta.problem === undefined ? null : typeof meta.problem === "string" && PROBLEM_CODE.test(meta.problem) ? meta.problem : "row-unreadable";
    const recomputed = record === null ? null : harnessDigest(record);
    const problem = stated ?? (record === null ? "record-invalid" : recomputed !== claimed ? "digest-mismatch" : null);
    // A stored digest is a claim: only the digest recomputed from a record that matches it is returned.
    return [{ eventId: row.id ?? "", harnessDigest: problem === null ? recomputed : null, workspaceDigest: problem === null ? workspaceHarnessDigest(record!) : null,
      record: problem === null ? record : null, problem,
      inputs: inputsSchema.safeParse((meta.context as { inputs?: unknown } | undefined)?.inputs).data ?? null }];
  });
}

/** Whether a chat of the terminal asked a person before every step at its end. */
export const askedBeforeAll = (events: readonly Row[]): boolean => harnessRowsOf(events).at(-1)?.record?.run?.settings.approvalMode === "untrusted";

/** The distinct harness digests a session recorded, for `amc agent-loop verify`; empty for a session from before HP-35. */
export function harnessDigestsRecorded(events: readonly Row[]): string[] {
  return [...new Set(harnessRowsOf(events).map(row => row.harnessDigest !== null ? row.harnessDigest : `unreadable (${row.problem ?? "no digest"})`))];
}

/** Plain lines for `amc session show`. */
export function describeHarnessRows(events: readonly Row[]): string[] {
  const rows = harnessRowsOf(events);
  if (rows.length === 0) return ["Harness record: none (this session started before harness records, or never composed)."];
  return rows.map((row, index) => row.problem !== null
    ? `Harness record ${index + 1}: could not be read (${row.problem}).`
    : `Harness record${rows.length > 1 ? ` ${index + 1}` : ""}: ${row.harnessDigest!.slice(0, 16)} (workspace part ${row.workspaceDigest!.slice(0, 16)}).${index > 0 ? " The harness changed during this session." : ""}`);
}

