import { z } from "zod";
import { harnessRowsOf } from "../harness/harnessRows.js";
import { readEventRows } from "../persistence/jsonl/jsonlEventLog.js";
import { readSessionStoreMarker } from "../persistence/openSessionEventStore.js";
import { agentVersionManifestSchema, manifestDigest } from "./versionManifest.js";
import type { EvidenceEvent } from "../types.js";
import type { TrustContext } from "../trust/trustContext.js";
import { containedExists } from "../utils/containedFs.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { openUpdateSqliteLedger, readVerifiedUpdateSession } from "./updateEvidenceReader.js";

export const UPDATE_POLICY_REFUSED = "update-policy-refused";
export const UPDATE_POLICY_DECISION_AUDIT = "AGENT_UPDATE_POLICY_DECISION";
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const decisionSchema = z.object({
  auditType: z.literal(UPDATE_POLICY_DECISION_AUDIT),
  agentId: z.string().min(1),
  manifest: agentVersionManifestSchema.nullable(),
  versionDigest: digest.nullable(),
  lastApprovedVersionDigest: digest.nullable(),
  approvedAt: z.number().int().nonnegative().nullable(),
  outcome: z.enum(["block", "notify", "require-suite"]).nullable(),
  decision: z.enum(["allow", "notify", "refuse"]),
  policySha256: sha256.nullable(),
  approvalId: z.string().max(200).nullable(),
  suiteResultSha256: sha256.nullable(),
  harnessDigest: sha256.nullable().optional(),
  inheritedFromSessionId: z.string().min(1).max(1024).optional(),
  missing: z.string().max(1000).nullable()
});

/** Read decisions from the supplied rows. The caller establishes their provenance. */
export function updatePolicyRowsOf(rows: readonly Pick<EvidenceEvent, "id" | "ts" | "event_type" | "meta_json">[]) {
  return rows.flatMap(row => {
    if (row.event_type !== "audit") return [];
    let meta: unknown;
    try { meta = JSON.parse(row.meta_json); } catch { return []; }
    const parsed = decisionSchema.safeParse(meta);
    if (!parsed.success) return [];
    const { manifest, versionDigest, agentId } = parsed.data;
    if (manifest === null ? versionDigest !== null : manifest.agentId !== agentId || versionDigest !== manifestDigest(manifest)) return [];
    return [{ ...parsed.data, eventId: row.id, ts: row.ts }];
  });
}

export function describeUpdatePolicyRows(rows: ReturnType<typeof updatePolicyRowsOf>): string[] {
  return rows.map(row => `Update policy: ${row.outcome ?? "unreadable"} ${row.decision === "refuse" ? "refused" : row.decision === "notify" ? "reported an unapproved version" : "allowed"}`
    + ` · ${row.versionDigest ?? "version unavailable"}${row.approvalId === null ? "" : ` · approval ${oneLineText(row.approvalId)}`}`
    + `${row.suiteResultSha256 === null ? "" : ` · suite result ${row.suiteResultSha256}`}${row.missing === null ? "" : ` · ${oneLineText(row.missing, 1000)}`}`);
}

const DISCOVERY_LIMIT = 64;
type Candidate = { session_id: string; id: string };

/** Untrusted locators only. A candidate row is read again inside its verified session. */
function discoveryCandidates(workspace: string, agentId: string, version: string | null): Candidate[] {
  const backend = readSessionStoreMarker(workspace, true);
  if (backend === "postgres") throw new Error("Scoped PostgreSQL version observations are unavailable.");
  if (backend === "jsonl") {
    const rows = readEventRows(workspace, 128 * 1024 * 1024);
    const candidates: Candidate[] = [];
    for (let i = rows.length - 1; i >= 0 && candidates.length < DISCOVERY_LIMIT; i--) {
      const event = rows[i]!;
      const row = event.meta_json.includes(UPDATE_POLICY_DECISION_AUDIT) ? updatePolicyRowsOf([event])[0] : undefined;
      if (row?.agentId === agentId && row.versionDigest !== null && (version === null || row.versionDigest === version)) candidates.push(event);
    }
    return candidates;
  }
  const ledger = openUpdateSqliteLedger(workspace);
  if (ledger === null) return [];
  try {
    return ledger.db.prepare(`SELECT session_id, id FROM evidence_events INDEXED BY idx_evidence_lifecycle_audit
      WHERE event_type = 'audit' AND json_valid(meta_json)
        AND json_extract(meta_json, '$.auditType') = ? AND json_extract(meta_json, '$.agentId') = ?
        AND json_extract(meta_json, '$.versionDigest') IS NOT NULL
        AND (? IS NULL OR json_extract(meta_json, '$.versionDigest') = ?)
      ORDER BY ts DESC, rowid DESC LIMIT ?`).all(UPDATE_POLICY_DECISION_AUDIT, agentId, version, version, DISCOVERY_LIMIT) as Candidate[];
  } finally { ledger.close(); }
}

async function sessionHasDecision(workspace: string, sessionId: string): Promise<boolean> {
  const backend = readSessionStoreMarker(workspace, true);
  if (backend === "postgres") return false;
  if (backend === "jsonl") {
    const { findNativeUpdateJournalHead, UPDATE_POLICY_STREAM } = await import("./nativeUpdateJournal.js");
    return containedExists(workspace, ".amc/update-policy.yaml") || containedExists(workspace, ".amc/update-policy.yaml.sig")
      || findNativeUpdateJournalHead(workspace, UPDATE_POLICY_STREAM) !== null;
  }
  const ledger = openUpdateSqliteLedger(workspace);
  if (ledger === null) return false;
  try {
    return ledger.db.prepare(`SELECT 1 FROM evidence_events INDEXED BY idx_events_session_ts WHERE session_id = ? AND event_type = 'audit'
      AND json_valid(meta_json) AND json_extract(meta_json, '$.auditType') = ? LIMIT 1`).get(sessionId, UPDATE_POLICY_DECISION_AUDIT) !== undefined;
  } finally { ledger.close(); }
}

/** The result contains only rows authenticated by the targeted session verifier. */
export async function verifiedUpdatePolicyRows(workspace: string, selector: { sessionId: string }, trust?: TrustContext) {
  if (!(await sessionHasDecision(workspace, selector.sessionId))) return [];
  return updatePolicyRowsOf(readVerifiedUpdateSession(workspace, selector.sessionId, trust)?.rows ?? []);
}

/** A version plus the harness attached to this signed observation, when present. */
export function readNativeUpdateReview(workspace: string, agentId: string, selector?: string, knownSessionVersion?: string) {
  const version = knownSessionVersion ?? digest.safeParse(selector).data ?? null;
  const exactSession = selector !== undefined && (knownSessionVersion !== undefined || version === null);
  const candidates = exactSession ? [{ session_id: selector, id: null }] : discoveryCandidates(workspace, agentId, version);
  for (const { session_id: sessionId, id } of candidates) {
    let evidence: ReturnType<typeof readVerifiedUpdateSession>;
    try { evidence = readVerifiedUpdateSession(workspace, sessionId); }
    catch (error) {
      if (exactSession && knownSessionVersion === undefined) throw error;
      // Unverified discovery candidates and old comparison records cannot inform the review.
      continue;
    }
    if (evidence === null) continue;
    const rows = updatePolicyRowsOf(evidence.rows).filter(row => row.agentId === agentId && row.manifest !== null
      && (version === null || row.versionDigest === version));
    // Resumed sessions can name multiple versions. A digest selects one unambiguously.
    if (exactSession && new Set(rows.map(row => row.versionDigest)).size > 1) {
      throw new Error("This session recorded multiple versions. Choose the exact version digest.");
    }
    const row = id === null ? rows.at(-1) : rows.find(row => row.eventId === id);
    if (row?.manifest == null || row.versionDigest === null) continue;
    const harnessRows = harnessRowsOf(evidence.rows);
    const harness = row.harnessDigest === undefined && harnessRows.length === 1 ? harnessRows[0]
      : harnessRows.find(harness => row.harnessDigest !== null && harness.harnessDigest === row.harnessDigest);
    return { ...row, sessionId, manifest: row.manifest, versionDigest: row.versionDigest,
      harness: harness?.record && harness.harnessDigest ? { label: `session ${sessionId}`, record: harness.record, digest: harness.harnessDigest,
        rows: harnessRows.length, inputs: harness.inputs } : null };
  }
  return null;
}

export async function readNativeUpdateObservation(workspace: string, agentId: string) {
  const latest = readNativeUpdateReview(workspace, agentId);
  return latest === null ? null : { manifest: latest.manifest, ts: latest.ts };
}
