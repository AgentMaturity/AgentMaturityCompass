import { relative, sep } from "node:path";
import {
  approvalConsumptionPaths, approvalRequestBindingDigest, assertVersionApprovalPerson, NATIVE_UPDATE_APPROVAL_INTENT, NATIVE_UPDATE_APPROVAL_TOOL, verifyArtifactBytes
} from "../approvals/approvalChainStore.js";
import { evaluateApprovalQuorum, isApprovalInitiator } from "../approvals/approvalQuorum.js";
import { approvalConsumedSchema, approvalDecisionSchema, approvalRequestSchema, type ApprovalDecisionRecord, type ApprovalRequestRecord } from "../approvals/approvalSchemas.js";
import { raiseRecordApproval, sessionPrincipal, type BoundApproval } from "../governor/boundRecords.js";
import { verifyLedgerIntegrity } from "../ledger/ledgerVerification.js";
import type { EvidenceEvent } from "../types.js";
import { listContainedDir, readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { LIFECYCLE_AUDIT, lifecycleView } from "./governanceLifecycle.js";
import { agentVersionManifestSchema, manifestDigest, type AgentVersionManifest } from "./versionManifest.js";

const KIND = "lifecycle-transition";
const DIGEST = /^[a-f0-9]{64}$/;
const APPROVAL_FILE = /^apprreq_[a-f0-9]{32}\.json$/;
const DECISION_FILE = /^apprdec_[a-f0-9]{32}\.json$/;
const MAX_APPROVAL_FILE_BYTES = 64 * 1024;

type Grant = { versionDigest: string; approvalId: string; approvedAt: number; expiresTs: number };

const updateIntentDigest = (agentId: string, versionDigest: string): string =>
  sha256Hex(canonicalize({ schema: "amc.native-update-approval/v1", agentId, versionDigest }));
const intentHash = (digest: string): string => sha256Hex(canonicalize({ kind: KIND, digest }));

export async function requestNativeUpdateApproval(input: {
  workspace: string; manifest: AgentVersionManifest; sessionTokenFile: string;
}): Promise<BoundApproval> {
  const { workspace, sessionTokenFile } = input;
  assertVersionApprovalPerson(workspace, "Requesting a version approval");
  const actor = sessionPrincipal(workspace, sessionTokenFile);
  if (!actor.roles.includes("OWNER")) throw new Error("Sign in as an owner to request a version approval.");
  const manifest = agentVersionManifestSchema.parse(input.manifest);
  const versionDigest = manifestDigest(manifest);
  return raiseRecordApproval(workspace, {
    kind: KIND, recordId: `version-${versionDigest.slice("sha256:".length)}`, digest: updateIntentDigest(manifest.agentId, versionDigest),
    agentId: manifest.agentId, initiator: actor.userId
  });
}

const relativeTo = (workspace: string, path: string): string => relative(workspace, path).split(sep).join("/");

function signedApprovalBytes(workspace: string, path: string): unknown {
  const bytes = readContainedOrNull(workspace, path, MAX_APPROVAL_FILE_BYTES);
  const sig = readContainedOrNull(workspace, `${path}.sig`, MAX_APPROVAL_FILE_BYTES);
  if (bytes === null && sig === null) return null;
  if (bytes === null || sig === null || !verifyArtifactBytes(workspace, bytes, sig).valid) {
    throw new Error("An approval artifact failed signature verification.");
  }
  return JSON.parse(bytes.toString("utf8")) as unknown;
}

function approvalFiles(workspace: string, dir: string, namesOfInterest: RegExp): string[] {
  const names = listContainedDir(workspace, relativeTo(workspace, dir), 20_000);
  return [...new Set(names.map(name => name.endsWith(".sig") ? name.slice(0, -4) : name).filter(name => namesOfInterest.test(name)))];
}

function signedRequests(workspace: string, agentId: string, dir: string): ApprovalRequestRecord[] {
  const root = relativeTo(workspace, dir);
  return approvalFiles(workspace, dir, APPROVAL_FILE).map(name => {
    const request = approvalRequestSchema.parse(signedApprovalBytes(workspace, `${root}/${name}`));
    if (request.agentId !== agentId || `${request.approvalRequestId}.json` !== name) throw new Error("An approval request names a different agent or file.");
    return request;
  });
}

function signedDecisions(workspace: string, agentId: string, dir: string): Map<string, ApprovalDecisionRecord[]> {
  const root = relativeTo(workspace, dir);
  const decisions = new Map<string, ApprovalDecisionRecord[]>();
  for (const name of approvalFiles(workspace, dir, DECISION_FILE)) {
    const row = approvalDecisionSchema.parse(signedApprovalBytes(workspace, `${root}/${name}`));
    if (row.agentId !== agentId || `${row.approvalDecisionId}.json` !== name) throw new Error("An approval decision names a different agent or file.");
    const prior = decisions.get(row.approvalRequestId);
    if (prior === undefined) decisions.set(row.approvalRequestId, [row]); else prior.push(row);
  }
  return decisions;
}

function verifiedGrant(input: { workspace: string; request: ApprovalRequestRecord; decisions: readonly ApprovalDecisionRecord[];
  now: number; digest: string; versionDigest: string; consumption?: string }): Grant | null {
  const { workspace, request, decisions, now, digest, versionDigest, consumption } = input;
  if (request.initiator === undefined || request.toolName !== NATIVE_UPDATE_APPROVAL_TOOL || request.actionClass !== "SECURITY"
    || request.requestedMode !== "EXECUTE" || request.effectiveMode !== "EXECUTE"
    || request.boundHashes.intentHash !== intentHash(digest)) return null;
  const approvalId = request.approvalRequestId;
  const path = approvalConsumptionPaths({ workspace, agentId: request.agentId, approvalRequestId: approvalId }).consumption;
  const consumed = signedApprovalBytes(workspace, relativeTo(workspace, path));
  if (consumed !== null) {
    const row = approvalConsumedSchema.parse(consumed);
    if (consumption === undefined || row.executionId !== consumption || row.approvalRequestId !== approvalId || row.agentId !== request.agentId) return null;
  } else if (consumption !== undefined) return null;
  const binding = approvalRequestBindingDigest(request);
  if (decisions.some(row => row.decision === "DENY" || row.requestDigestSha256 !== binding)) return null;
  const users = new Set<string>();
  const eligible = decisions.filter(row => row.decision === "APPROVE_EXECUTE" && row.authentication === "authenticated"
    && row.decisionTs >= request.createdTs && row.decisionTs <= now && row.decisionTs < request.expiresTs
    && row.roles.some(role => request.rolesAllowed.includes(role)) && !isApprovalInitiator(request, row))
    .sort((left, right) => left.decisionTs - right.decisionTs)
    .filter(row => !users.has(row.userId) && users.add(row.userId));
  const status = request.status === "EXPIRED" || (request.status === "CONSUMED" && consumption !== undefined) ? "PENDING" : request.status;
  const quorum = evaluateApprovalQuorum({ request: { ...request, status }, decisions: eligible, now: Math.min(now, request.expiresTs - 1) });
  const approvedAt = quorum.status === "QUORUM_MET" ? eligible[Math.max(1, quorum.required) - 1]?.decisionTs : undefined;
  return approvedAt === undefined ? null : { versionDigest, approvedAt, approvalId, expiresTs: request.expiresTs };
}

function lifecycleGrant(input: { workspace: string; agentId: string; requests: readonly ApprovalRequestRecord[];
  decisions: ReadonlyMap<string, ApprovalDecisionRecord[]>; now: number }): Grant | null {
  const { workspace, agentId, requests, decisions, now } = input;
  const view = lifecycleView(workspace, agentId);
  if (view.boundManifest === null) return null;
  const rows: EvidenceEvent[] = [];
  const verification = verifyLedgerIntegrity(workspace, {
    evidenceSnapshotLimits: { maxEvents: 100_000, maxSessions: 20_000, maxBytes: 128 * 1024 * 1024, maxPayloadBytes: 16 * 1024 * 1024 },
    onEvidenceSnapshot: (backend, events) => {
      if (backend === "sqlite") for (const row of events) {
        if (row.event_type === "audit" && row.meta_json.includes(LIFECYCLE_AUDIT.transition)) rows.push(row);
      }
    }
  });
  if (!verification.ok || verification.payloadsNotEvaluated?.length) return null;
  for (const row of rows.reverse()) {
    const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
    if (meta.auditType !== LIFECYCLE_AUDIT.transition || meta.agentId !== agentId) continue;
    const signedManifest = agentVersionManifestSchema.safeParse(meta.manifest);
    if (!signedManifest.success || signedManifest.data.agentId !== agentId || typeof meta.to !== "string" || typeof meta.planDigest !== "string") return null;
    const versionDigest = manifestDigest(signedManifest.data);
    const request = requests.find(candidate => candidate.approvalRequestId === meta.approvalId);
    if (meta.manifestDigest !== versionDigest || request === undefined) return null;
    const digest = sha256Hex(canonicalize({ kind: KIND, agentId, to: meta.to, manifestDigest: versionDigest, planDigest: meta.planDigest }));
    const consumption = `lc-${agentId}-${meta.to}-${versionDigest.slice(7, 23)}`;
    const grant = verifiedGrant({ workspace, request, versionDigest, digest, consumption, now, decisions: decisions.get(request.approvalRequestId) ?? [] });
    if (grant !== null) return grant;
  }
  return null;
}

export function nativeUpdateApprovals(workspace: string, agentId: string, currentDigest: string, now: number):
  { current: Grant | null; latest: Grant | null; expired: boolean } {
  try {
    const paths = approvalConsumptionPaths({ workspace, agentId, approvalRequestId: "unused" });
    const requests = signedRequests(workspace, agentId, paths.requests).filter(request => request.toolName === NATIVE_UPDATE_APPROVAL_TOOL);
    if (requests.length === 0) return { current: null, latest: null, expired: false };
    const decisions = signedDecisions(workspace, agentId, paths.decisions);
    const grants: Grant[] = [];
    for (const request of requests) {
      if (!request.intentId.startsWith(NATIVE_UPDATE_APPROVAL_INTENT)) continue;
      const hex = request.intentId.slice(NATIVE_UPDATE_APPROVAL_INTENT.length);
      if (!DIGEST.test(hex)) continue;
      const versionDigest = `sha256:${hex}`;
      const grant = verifiedGrant({ workspace, request, now, versionDigest, digest: updateIntentDigest(agentId, versionDigest),
        decisions: decisions.get(request.approvalRequestId) ?? [] });
      if (grant !== null) grants.push(grant);
    }
    const lifecycle = lifecycleGrant({ workspace, agentId, requests, decisions, now });
    if (lifecycle !== null) grants.push(lifecycle);
    grants.sort((left, right) => right.approvedAt - left.approvedAt);
    const latest = grants[0] ?? null;
    const matches = latest?.versionDigest === currentDigest && grants.every(grant => grant.approvedAt !== latest.approvedAt || grant.versionDigest === currentDigest);
    return { current: matches && latest.expiresTs > now ? latest : null, latest, expired: matches && latest.expiresTs <= now };
  } catch {
    return { current: null, latest: null, expired: false };
  }
}
