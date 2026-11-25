import { z } from "zod";
import { withConfigSignaturePairLock } from "../config/configSignaturePair.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { appendNativeUpdateJournal, readNativeUpdateJournal } from "./nativeUpdateJournal.js";

/** HP-42 traffic drift reports: one signed, metadata-only journal row per report (SQLite ledger only). */
export const TRAFFIC_DRIFT_AUDIT = "AGENT_TRAFFIC_DRIFT_REPORT";
export const TRAFFIC_DRIFT_SCHEMA = "amc.traffic-drift-report/v1";
/** The monitoring report reads audit metadata up to 16 KiB; a larger row would be invisible there. */
const MAX_ROW_BYTES = 15 * 1024;

function driftStream(agentId: string) {
  return { auditType: TRAFFIC_DRIFT_AUDIT, agentId, prefix: `native-drift-${sha256Hex(agentId)}-` };
}

export interface RecordedDriftReport { sequence: number; reportSha256: string }

/** Signs the report body as the next row of the agent's drift stream. */
export function recordDriftReport(workspace: string, agentId: string, body: Record<string, unknown>): RecordedDriftReport {
  if (process.env.AMC_NO_SIGN === "1") throw new Error("A drift report requires signed evidence.");
  const reportSha256 = sha256Hex(canonicalize(body));
  const row = { ...body, schema: TRAFFIC_DRIFT_SCHEMA, reportSha256 };
  if (Buffer.byteLength(canonicalize(row)) > MAX_ROW_BYTES) throw new Error("The drift report is too large to sign as one row. Narrow it with --version.");
  return withConfigSignaturePairLock(workspace, () => {
    const stream = driftStream(agentId);
    const sequence = (readNativeUpdateJournal(workspace, stream)?.sequence ?? 0) + 1;
    appendNativeUpdateJournal(workspace, stream, sequence, row);
    return { sequence, reportSha256 };
  });
}

/** The newest signed drift report of the agent (the verified head of its stream), or null when none was recorded. Reads only. */
export function readLatestDriftReport(workspace: string, agentId: string): { sequence: number; ts: number; report: Record<string, unknown> } | null {
  const head = readNativeUpdateJournal(workspace, driftStream(agentId));
  if (head === null) return null;
  return { sequence: head.sequence, ts: head.row.ts, report: head.meta as Record<string, unknown> };
}

const summarySchema = z.object({
  schema: z.literal(TRAFFIC_DRIFT_SCHEMA),
  mode: z.enum(["canary", "window"]),
  planId: z.string().max(64).nullable(),
  reportSha256: z.string().regex(/^[a-f0-9]{64}$/),
  tripped: z.array(z.object({ signal: z.string().max(64) })).max(64)
});

/** The report-section fields of a signed drift row, or null. The caller establishes provenance. */
export function driftReportSummaryOf(meta: unknown): { mode: string; planId: string | null; reportSha256: string; tripped: string } | null {
  const parsed = summarySchema.safeParse(meta);
  if (!parsed.success) return null;
  const { mode, planId, reportSha256, tripped } = parsed.data;
  return { mode, planId, reportSha256, tripped: tripped.map(row => row.signal).join(", ") };
}
