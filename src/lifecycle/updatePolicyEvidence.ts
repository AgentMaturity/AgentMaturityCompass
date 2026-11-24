import { z } from "zod";
import { agentVersionManifestSchema, manifestDigest } from "./versionManifest.js";
import type { EvidenceEvent } from "../types.js";
import { isKeyRefused } from "../trust/signatureCheck.js";
import type { TrustContext } from "../trust/trustContext.js";
import { oneLineText } from "../utils/terminalEscape.js";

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

/** Use the actual rows checked by the ledger verifier, including the selected native backend. */
export async function verifiedUpdatePolicyRows(workspace: string, selector: { sessionId: string } | { agentId: string }, trust?: TrustContext) {
  const { verifyLedgerIntegrity } = await import("../ledger/ledgerVerification.js");
  const candidates = new Map<string, ReturnType<typeof updatePolicyRowsOf>>();
  const verdict = verifyLedgerIntegrity(workspace, { ...(trust === undefined ? {} : { trust }),
    evidenceSnapshotLimits: { maxEvents: 200_000, maxSessions: 50_000, maxBytes: 256 * 1024 * 1024, maxPayloadBytes: 16 * 1024 * 1024 },
    onEvidenceSnapshot: (backend, rows) => candidates.set(backend, updatePolicyRowsOf(rows.filter(
      row => row.meta_json.includes(UPDATE_POLICY_DECISION_AUDIT) && (!("sessionId" in selector) || row.session_id === selector.sessionId))))
  });
  const admission = verdict.trustRoot.monitorAdmission;
  if (!verdict.chain.ok || verdict.payloadsNotEvaluated?.length || (admission !== undefined && isKeyRefused(admission))) return [];
  const native = candidates.get("jsonl") ?? candidates.get("postgres") ?? candidates.get("sqlite") ?? [];
  return "agentId" in selector ? native.filter(row => row.agentId === selector.agentId) : native;
}

export async function readNativeUpdateObservation(workspace: string, agentId: string) {
  const rows = await verifiedUpdatePolicyRows(workspace, { agentId });
  const latest = rows.reduce<((typeof rows)[number]) | null>((previous, row) =>
    row.manifest !== null && (previous === null || previous.ts <= row.ts) ? row : previous, null);
  return latest?.manifest ? { manifest: latest.manifest, ts: latest.ts } : null;
}
