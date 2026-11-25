import { listApprovalRequests } from "../approvals/approvalChainStore.js";
import type { ApprovalRequestRecord } from "../approvals/approvalSchemas.js";
import { listAgents } from "../fleet/registry.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { readEsignPolicy } from "./esignPolicy.js";
import { ESIGN_MANIFEST_SCHEMA } from "./esignSchemas.js";
import { checkAllSignatures, esignInUse, esignReport, type EsignReport } from "./esignVerify.js";

/** The `amc verify` status (exit 3) when everything verifies but a required signature is missing. */
export const ESIGN_REQUIRED_MISSING = "esign-required-missing";

export function requestsOf(workspace: string, agentId?: string): ApprovalRequestRecord[] {
  // The default agent is not under the fleet directory: without it, `verify --all` would miss its unsigned requests.
  const agents = agentId !== undefined ? [agentId] : [...new Set(["default", ...listAgents(workspace).map(agent => agent.id)])];
  return agents.flatMap(id => {
    try { return listApprovalRequests({ workspace, agentId: id }); } catch { return []; }
  });
}

/** `amc esign verify --all`: every signature and every requirement; an unreadable policy is a failure (exit 1). */
export function workspaceEsignReport(workspace: string, opts: { agentId?: string; since?: number } = {}): EsignReport & { policy: string } {
  const policy = readEsignPolicy(workspace);
  const { records, orphans } = checkAllSignatures(workspace, { ...opts, requests: requestsOf(workspace, opts.agentId) });
  const report = esignReport(records, orphans);
  if (policy.state !== "invalid") return { ...report, policy: policy.state };
  return { ...report, ok: false, status: "invalid", exitCode: 1, policy: `invalid: ${policy.missing}` };
}

/**
 * `amc.esign-manifest/v1` (design 6.2): a derived index of every record that has or needs a signature, recomputable at
 * any time. It is not a signature. `amc session export` refuses a session that does not begin with session/open
 * (src/transparency/sessionRootDescriptor.ts), which a sealed signature session never does, so per the design's fallback
 * each signature carries its stored ledger row (hash pre-image and writer signature) and its session id instead.
 */
export function buildEsignManifest(workspace: string, opts: { agentId?: string; since?: number } = {}) {
  const report = workspaceEsignReport(workspace, opts);
  return {
    schema: ESIGN_MANIFEST_SCHEMA,
    generatedAt: new Date().toISOString(),
    workspaceId: workspaceIdFromDirectory(workspace),
    scope: { agentId: opts.agentId ?? null, since: opts.since === undefined ? null : new Date(opts.since).toISOString() },
    policy: report.policy,
    status: report.status,
    notices: report.notices,
    records: report.records,
    orphans: report.orphans
  };
}

/** The audit packet's `esign/esign-manifest.json`, or null when the workspace has no policy, floor selector or signature. */
export function esignPacketManifest(workspace: string, agentId?: string): ReturnType<typeof buildEsignManifest> | null {
  try {
    return esignInUse(workspace) ? buildEsignManifest(workspace, agentId === undefined ? {} : { agentId }) : null;
  } catch (error) {
    throw new Error(`The electronic signature manifest could not be built: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The `amc verify` row, or null (no row at all) when signatures are not in use, so the report is unchanged. */
export function esignVerifyCheck(workspace: string): { id: string; status: "PASS" | "FAIL" | "WARN"; critical: boolean; details: string[] } | null {
  let inUse: boolean;
  try { inUse = esignInUse(workspace); } catch (error) { return { id: "esign-signatures", status: "FAIL", critical: false, details: [String(error)] }; }
  if (!inUse) return null;
  try {
    const report = workspaceEsignReport(workspace);
    const details = [
      `${report.records.length} signed or signature-required records; policy ${report.policy}`,
      ...report.records.filter(record => record.status === "invalid" || record.status === "missing")
        .map(record => `${record.record.kind} ${record.record.id}: ${record.status}${record.signatures.flatMap(s => s.reasons).length ? ` (${record.signatures.flatMap(s => s.reasons).join(", ")})` : ""}`),
      ...report.orphans.map(orphan => `orphan signature ${orphan.signatureId} (no decision embeds it; counts toward nothing)`)
    ];
    return { id: "esign-signatures", status: report.exitCode === 1 ? "FAIL" : report.exitCode === 3 ? "WARN" : "PASS", critical: false, details };
  } catch (error) {
    return { id: "esign-signatures", status: "FAIL", critical: false, details: [String(error)] };
  }
}
