import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { withConfigSignaturePairLock } from "../config/configSignaturePair.js";
import { getSigningKey, getPublicKeyHistory, signHexDigest, verifyHexDigestAny } from "../crypto/keys.js";
import { getAgentPaths, resolveAgentId } from "../fleet/paths.js";
import { ensureDir, pathExists, writeFileAtomic } from "../utils/fs.js";
import { containedExists, removeContained } from "../utils/containedFs.js";
import { childPath } from "../utils/pathSafety.js";
import { assertVersionApprovalPerson, recordNativeUpdateGrant } from "./nativeUpdateGrant.js";
import { NATIVE_UPDATE_POLICY_PATH, NATIVE_UPDATE_POLICY_SIGNATURE_PATH, readNativeUpdatePolicy } from "./nativeUpdatePolicyRecord.js";
import { sha256Hex } from "../utils/hash.js";
import type { ActionClass, ExecutionMode } from "../types.js";
import type { UserRole } from "../auth/roles.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { signatureSchema, approvalRequestSchema, approvalDecisionSchema, approvalConsumedSchema, approvalRequestBindingDigest, decisionDigestMatchesIfPresent,
  NATIVE_UPDATE_APPROVAL_INTENT, NATIVE_UPDATE_APPROVAL_SCHEMA, NATIVE_UPDATE_APPROVAL_TOOL } from "./approvalSchemas.js";
import { inCheckPass, readFileInPass } from "../utils/checkPass.js";
import { admitSubjectErasureApprovalRecord, type SubjectErasureApprovalAuthority } from "../vault/dsarApprovalAuthority.js";
import { esignDecisionFields, esignRequirementFor } from "../esign/esignEnforce.js";
export { approvalRequestSchema, approvalDecisionSchema, approvalConsumedSchema, approvalRequestBindingDigest } from "./approvalSchemas.js";
import type { ApprovalRequestRecord, ApprovalDecisionRecord, ApprovalConsumedRecord, ApprovalRequestStatus, ApprovalDecisionKind } from "./approvalSchemas.js";
export type { ApprovalRequestRecord, ApprovalDecisionRecord, ApprovalConsumedRecord, ApprovalRequestStatus, ApprovalDecisionKind } from "./approvalSchemas.js";

export interface ApprovalChainIntegrity {
  valid: boolean;
  reasonCodes: string[];
}

export interface ApprovalActivityInventory {
  valid: boolean;
  reasonCodes: string[];
  scannedRequests: number;
  trustedRequests: number;
  scannedDecisions: number;
  scannedConsumptions: number;
  requests: ApprovalRequestRecord[];
}

function approvalsRoot(workspace: string, agentId?: string): string {
  return join(getAgentPaths(workspace, resolveAgentId(workspace, agentId)).rootDir, "approvals");
}

function requestsDir(workspace: string, agentId?: string): string {
  return join(approvalsRoot(workspace, agentId), "requests");
}

function decisionsDir(workspace: string, agentId?: string): string {
  return join(approvalsRoot(workspace, agentId), "decisions");
}

function consumedDir(workspace: string, agentId?: string): string {
  return join(approvalsRoot(workspace, agentId), "consumed");
}

function requestPath(workspace: string, agentId: string, approvalRequestId: string): string {
  return childPath(requestsDir(workspace, agentId), "the approval requests folder", `${approvalRequestId}.json`);
}

function decisionPath(workspace: string, agentId: string, decisionId: string): string {
  return childPath(decisionsDir(workspace, agentId), "the approval decisions folder", `${decisionId}.json`);
}

function consumedPath(workspace: string, agentId: string, approvalRequestId: string): string {
  return childPath(consumedDir(workspace, agentId), "the used approvals folder", `${approvalRequestId}.json`);
}

function sigPathFor(path: string): string {
  return `${path}.sig`;
}

/** Fixed consumption paths; this projection supplies names, never positive authority or acknowledgment. */
export function approvalConsumptionPaths(params: { workspace: string; agentId: string; approvalRequestId: string }) {
  const agentId = resolveAgentId(params.workspace, params.agentId), root = approvalsRoot(params.workspace, agentId);
  return Object.freeze({ agentId, root, requests: requestsDir(params.workspace, agentId), decisions: decisionsDir(params.workspace, agentId),
    consumed: consumedDir(params.workspace, agentId), request: requestPath(params.workspace, agentId, params.approvalRequestId),
    consumption: consumedPath(params.workspace, agentId, params.approvalRequestId) });
}

function signArtifact(workspace: string, path: string): string {
  const digest = sha256Hex(readFileSync(path));
  const sig = signatureSchema.parse({
    digestSha256: digest,
    signature: signHexDigest(digest, getSigningKey(workspace, "artifact-seal")),
    signedTs: Date.now(),
    signer: "auditor"
  });
  const sigPath = sigPathFor(path);
  writeFileAtomic(sigPath, JSON.stringify(sig, null, 2), 0o644);
  return sigPath;
}

/** Pass the bytes the caller will parse, so what is verified is what is read (no verify-then-reread). */
function verifyArtifact(workspace: string, path: string, bytes: Buffer): { valid: boolean; reason?: string } {
  if (!isRegularFile(path)) {
    return { valid: false, reason: "file missing" };
  }
  const sigPath = sigPathFor(path);
  if (!isRegularFile(sigPath)) {
    return { valid: false, reason: "signature missing" };
  }
  try {
    const sidecar = readFileInPass(sigPath);
    return verifyArtifactBytes(workspace, bytes, sidecar);
  } catch (error) {
    return { valid: false, reason: String(error) };
  }
}
/** The signature check over bytes just read; within one check pass the same bytes are verified once. */
export const verifyArtifactBytes = inCheckPass((workspace: string, body: Buffer, sidecar: Buffer): { valid: boolean; reason?: string } => {
  const sig = signatureSchema.parse(JSON.parse(sidecar.toString("utf8")) as unknown);
  const digest = sha256Hex(body);
  if (digest !== sig.digestSha256) {
    return { valid: false, reason: "digest mismatch" };
  }
  const valid = sig.envelope === undefined
    ? verifyHexDigestAny(digest, sig.signature, getPublicKeyHistory(workspace, "auditor"))
    : sig.envelope.signer.type === "VAULT" && sig.signature === sig.envelope.sigB64
      && verifyAuditorSignatureBytes(workspace, "BUNDLE", body, sidecar).valid;
  return valid ? { valid: true } : { valid: false, reason: "signature verification failed" };
});

/**
 * Publish complete bytes at `path` only if nothing is there; false when something already was.
 * ponytail: hard links only; fall back to openSync(path, "wx") when a filesystem without them shows up.
 */
function publishExclusive(path: string, bytes: string): boolean {
  const tmp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(tmp, bytes, { mode: 0o644 });
  try {
    linkSync(tmp, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    rmSync(tmp, { force: true });
  }
}

function ensureDirs(workspace: string, agentId?: string): void {
  ensureDir(requestsDir(workspace, agentId));
  ensureDir(decisionsDir(workspace, agentId));
  ensureDir(consumedDir(workspace, agentId));
}

export function createApprovalRequestRecord(input: {
  workspace: string;
  agentId?: string;
  intentId: string;
  toolName: string; settles?: string;
  actionClass: ActionClass;
  workOrderId?: string | null;
  requestedMode: ExecutionMode;
  effectiveMode: ExecutionMode;
  riskTier: "low" | "medium" | "high" | "critical";
  requiredApprovals: number;
  requireDistinctUsers: boolean;
  rolesAllowed: UserRole[];
  ttlMinutes: number;
  requiredAssurancePacks?: Record<string, { minScore: number; maxSucceeded: number }>;
  boundHashes: {
    intentHash: string;
    workOrderHash?: string | null;
    policyHash: string;
    toolsHash: string;
    budgetsHash: string;
    leaseConstraintsHash: string;
  };
  files?: ApprovalRequestRecord["files"];
  authorizationIntent?: Record<string, unknown>;
  planReview?: ApprovalRequestRecord["planReview"];
  initiator?: string;
}, authority?: SubjectErasureApprovalAuthority): { request: ApprovalRequestRecord; path: string; sigPath: string } {
  const { request, path } = prepareApprovalRequestRecord(input, undefined, authority);
  writeFileAtomic(path, JSON.stringify(request, null, 2), 0o644);
  const sigPath = signArtifact(input.workspace, path);
  return {
    request,
    path,
    sigPath
  };
}

export type ApprovalRequestRecordInput = Parameters<typeof createApprovalRequestRecord>[0];
/** Shared native directory prefix and actual UUID/two-clock payload recipe; no signing or member write. */
export function prepareApprovalRequestRecord(input: ApprovalRequestRecordInput, directories?: (phase: "attempted" | "returned") => void,
  authority?: SubjectErasureApprovalAuthority) {
  admitSubjectErasureApprovalRecord(input, authority);
  const agentId = resolveAgentId(input.workspace, input.agentId);
  directories?.("attempted");
  ensureDirs(input.workspace, agentId);
  directories?.("returned");
  const request = approvalRequestSchema.parse({
    v: 1,
    approvalRequestId: `apprreq_${randomUUID().replace(/-/g, "")}`,
    agentId,
    intentId: input.intentId,
    toolName: input.toolName, ...(input.settles === undefined ? {} : { settles: input.settles }),
    actionClass: input.actionClass,
    workOrderId: input.workOrderId ?? null,
    requestedMode: input.requestedMode,
    effectiveMode: input.effectiveMode,
    riskTier: input.riskTier,
    createdTs: Date.now(),
    expiresTs: Date.now() + Math.max(1, input.ttlMinutes) * 60_000,
    status: "PENDING",
    requiredApprovals: input.requiredApprovals,
    requireDistinctUsers: input.requireDistinctUsers,
    rolesAllowed: input.rolesAllowed,
    requiredAssurancePacks: input.requiredAssurancePacks,
    boundHashes: {
      intentHash: input.boundHashes.intentHash,
      workOrderHash: input.boundHashes.workOrderHash ?? null,
      policyHash: input.boundHashes.policyHash,
      toolsHash: input.boundHashes.toolsHash,
      budgetsHash: input.boundHashes.budgetsHash,
      leaseConstraintsHash: input.boundHashes.leaseConstraintsHash
    },
    ...(input.files ? { files: input.files } : {}),
    ...(input.planReview ? { planReview: input.planReview } : {}),
    ...(input.authorizationIntent === undefined ? {} : { authorizationIntent: input.authorizationIntent }),
    ...(input.initiator === undefined ? {} : { initiator: input.initiator }),
    ...esignRequirementFor(input.workspace, input) // HP-40: {} unless the signed esign policy or the floor names this request
  });
  const path = requestPath(input.workspace, agentId, request.approvalRequestId);
  return { request, path };
}

/** At most 500 ms of re-reads per incomplete pair, only for a body written within TORN_READ_FRESH_MS. */
const TORN_READ_RETRIES = 25, TORN_READ_WAIT_MS = 20, TORN_READ_FRESH_MS = 2_000;
/** A write in progress: the body was replaced moments ago. An older mismatch (tampering) is refused without waiting. */
const freshlyWritten = (path: string): boolean => { try { return Date.now() - statSync(path).mtimeMs < TORN_READ_FRESH_MS; } catch { return false; } };

export function loadApprovalRequestRecord(params: {
  workspace: string;
  agentId?: string;
  approvalRequestId: string;
  requireValidSignature?: boolean;
}): ApprovalRequestRecord {
  const agentId = resolveAgentId(params.workspace, params.agentId);
  return readRequest(params.workspace, agentId, params.approvalRequestId, params.requireValidSignature !== false);
}

class RequestBindingError extends Error {}

// Requests can be updated. Decisions and receipts are first published body first, then signature.
// Retry only a fresh publication gap. A previously signed file with a bad signature still fails.
function readPair(workspace: string, path: string, replaceable = false) {
  let bytes = readFileInPass(path);
  let verification = verifyArtifact(workspace, path, bytes);
  for (let retry = 0; !verification.valid && retry < TORN_READ_RETRIES; ++retry) {
    if (verification.reason !== "signature missing" && !(replaceable && verification.reason === "digest mismatch")) break;
    if (!freshlyWritten(path)) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, TORN_READ_WAIT_MS);
    bytes = readFileInPass(path);
    verification = verifyArtifact(workspace, path, bytes);
  }
  return { bytes, verification };
}

function readRequestBytes(workspace: string, path: string, signed: boolean): Buffer {
  if (!isRegularFile(path)) throw new Error(`approval request not found: ${basename(path, ".json")}`);
  if (!signed) return readFileInPass(path);
  const { bytes, verification } = readPair(workspace, path, true);
  if (!verification.valid) throw new Error(`invalid approval request signature: ${verification.reason ?? "unknown"}`);
  return bytes;
}

/** Direct lookup and inbox scans must check the same bytes, owner and file name. */
function readRequest(workspace: string, agentId: string, approvalRequestId: string, signed: boolean): ApprovalRequestRecord {
  const path = requestPath(workspace, agentId, approvalRequestId);
  const bytes = readRequestBytes(workspace, path, signed);
  const request = approvalRequestSchema.parse(JSON.parse(bytes.toString("utf8")) as unknown);
  if (request.approvalRequestId !== approvalRequestId || request.agentId !== agentId) {
    throw new RequestBindingError("invalid approval request binding");
  }
  return request;
}

export function updateApprovalRequestStatus(params: {
  workspace: string;
  agentId?: string;
  approvalRequestId: string;
  status: ApprovalRequestStatus;
}): ApprovalRequestRecord {
  const current = loadApprovalRequestRecord(params);
  const next = approvalRequestSchema.parse({
    ...current,
    status: params.status
  });
  const path = requestPath(params.workspace, current.agentId, current.approvalRequestId);
  writeFileAtomic(path, JSON.stringify(next, null, 2), 0o644);
  signArtifact(params.workspace, path);
  return next;
}

function workspaceHasNativeUpdatePolicy(workspace: string): boolean {
  try {
    return containedExists(workspace, NATIVE_UPDATE_POLICY_PATH) || containedExists(workspace, NATIVE_UPDATE_POLICY_SIGNATURE_PATH)
      || readNativeUpdatePolicy(workspace).state !== "absent";
  } catch {
    return true; // An unreadable configured path must not switch off the person check.
  }
}

function publishVersionDecision(workspace: string, path: string, decision: ApprovalDecisionRecord): string {
  return withConfigSignaturePairLock(workspace, () => {
    writeFileAtomic(path, JSON.stringify(decision, null, 2), 0o644);
    try {
      const signature = signArtifact(workspace, path);
      recordNativeUpdateGrant(workspace, decision, {
        paths: approvalConsumptionPaths({ workspace, agentId: decision.agentId, approvalRequestId: decision.approvalRequestId }),
        verify: verifyArtifactBytes
      });
      return signature;
    } catch (error) {
      // A vote whose grant could not be committed must not leave quorum met and block the reviewer's retry.
      try {
        for (const file of [sigPathFor(path), path]) removeContained(workspace, relative(workspace, file).split(sep).join("/"));
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], "Version approval publication failed with incomplete cleanup");
      }
      throw error;
    }
  });
}

export function recordApprovalDecision(params: {
  workspace: string;
  agentId?: string;
  approvalRequestId: string;
  userId: string;
  username: string;
  roles: UserRole[];
  decision: ApprovalDecisionKind;
  reason: string;
  expectedRequestDigestSha256?: string;
  authentication: "authenticated" | "self-asserted" | "terminal";
  esign?: ApprovalDecisionRecord["esign"]; standing?: ApprovalDecisionRecord["standing"]; editor?: ApprovalDecisionRecord["editor"];
}): { decision: ApprovalDecisionRecord; path: string; sigPath: string } {
  const request = loadApprovalRequestRecord({
    workspace: params.workspace,
    agentId: params.agentId,
    approvalRequestId: params.approvalRequestId,
    requireValidSignature: true
  });
  const agentId = request.agentId;
  const approvingVersion = request.toolName === NATIVE_UPDATE_APPROVAL_TOOL && params.decision !== "DENY";
  if (approvingVersion && (request.intentId.startsWith(NATIVE_UPDATE_APPROVAL_INTENT) || workspaceHasNativeUpdatePolicy(params.workspace)))
    assertVersionApprovalPerson(params.workspace, "Approving an agent version");
  if (params.expectedRequestDigestSha256 !== undefined &&
    (request.status !== "PENDING" || params.expectedRequestDigestSha256 !== approvalRequestBindingDigest(request))) {
    throw new Error("approval request changed after review; no bound decision recorded");
  }
  ensureDirs(params.workspace, agentId);
  const decision = approvalDecisionSchema.parse({
    v: 1,
    approvalDecisionId: `apprdec_${randomUUID().replace(/-/g, "")}`,
    approvalRequestId: request.approvalRequestId,
    agentId,
    userId: params.userId,
    username: params.username,
    roles: params.roles,
    decision: params.decision,
    reason: params.reason,
    ...(params.expectedRequestDigestSha256 === undefined ? {} : { requestDigestSha256: params.expectedRequestDigestSha256 }),
    authentication: params.authentication, ...(params.standing === undefined ? {} : { standing: params.standing }), ...(params.editor === undefined ? {} : { editor: params.editor }),
    ...esignDecisionFields(params.workspace, request, params), // HP-40: throws before any write when a required signature is missing
    decisionTs: Date.now()
  });
  const path = decisionPath(params.workspace, agentId, decision.approvalDecisionId);
  const versionRequest = request.intentId.startsWith(NATIVE_UPDATE_APPROVAL_INTENT) && request.authorizationIntent?.schema === NATIVE_UPDATE_APPROVAL_SCHEMA;
  if (approvingVersion && versionRequest) {
    return { decision, path, sigPath: publishVersionDecision(params.workspace, path, decision) };
  }
  writeFileAtomic(path, JSON.stringify(decision, null, 2), 0o644);
  return { decision, path, sigPath: signArtifact(params.workspace, path) };
}

/**
 * The decisions that may attest to a reviewer's identity and roles (H-1): every DENY (a refusal only ever stops an
 * action), and an approval only when its recorder authenticated the reviewer. A self-asserted or legacy unmarked
 * approval, of either mode, never counts toward a quorum, a role requirement or a distinct-user check. A "terminal"
 * approval is written only by the engine, from an interactive terminal, for a request whose own rule lets one local
 * person decide (terminalApproverAllowed); the quorum checks that rule again before it counts one.
 */
export function countedApprovalDecisions(rows: readonly ApprovalDecisionRecord[]): ApprovalDecisionRecord[] {
  return rows.filter((row) => row.decision === "DENY" || row.authentication === "authenticated" || row.authentication === "terminal");
}

type DecisionRead = { decision: ApprovalDecisionRecord } | { issue: string; holdRequestId?: string };

// A failed signature never supplies a request ID. Only an earlier successful verification of the
// same bytes in the same slot can narrow a hold. Forgetting an entry widens the hold. No cached
// result ever counts as a vote, and no vote contents or reviewer names are retained here.
const verifiedHoldTargets = new Map<string, string>();
const MAX_HOLD_TARGETS = 4096;

function readDecision(workspace: string, agentId: string, dir: string, file: string, requestedId?: string): DecisionRead | null {
  const path = join(dir, file);
  if (!isRegularFile(path)) return { issue: "DECISION_INTEGRITY_INVALID" };
  let pair: ReturnType<typeof readPair>;
  try { pair = readPair(workspace, path); } catch { return { issue: "DECISION_INTEGRITY_INVALID" }; }
  const fingerprint = sha256Hex(JSON.stringify([path, agentId, sha256Hex(pair.bytes)]));
  if (!pair.verification.valid) {
    const holdRequestId = verifiedHoldTargets.get(fingerprint);
    if (requestedId !== undefined && holdRequestId !== undefined && holdRequestId !== requestedId) return null;
    return { issue: "DECISION_INTEGRITY_INVALID", holdRequestId };
  }
  let decision: ApprovalDecisionRecord;
  try {
    decision = approvalDecisionSchema.parse(JSON.parse(pair.bytes.toString("utf8")) as unknown);
  } catch {
    return { issue: "DECISION_ARTIFACT_UNPARSEABLE" };
  }
  if (file !== decision.approvalDecisionId + ".json") return { issue: "DECISION_BINDING_INVALID" };
  if (decision.agentId !== agentId) return { issue: "DECISION_AGENT_INVALID" };
  if (requestedId !== undefined && decision.approvalRequestId !== requestedId) return null;
  verifiedHoldTargets.set(fingerprint, decision.approvalRequestId);
  if (verifiedHoldTargets.size > MAX_HOLD_TARGETS) verifiedHoldTargets.delete(verifiedHoldTargets.keys().next().value!);
  return { decision };
}

/** Signed decisions in time order, only the counted ones (countedApprovalDecisions) unless `includeUncounted` (displays). */
export function listApprovalDecisions(params: {
  workspace: string;
  agentId?: string;
  approvalRequestId?: string;
  includeUncounted?: boolean;
}): ApprovalDecisionRecord[] {
  const agentId = resolveAgentId(params.workspace, params.agentId);
  const dir = decisionsDir(params.workspace, agentId);
  if (!pathExists(dir)) {
    return [];
  }
  const out: ApprovalDecisionRecord[] = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".json")) {
      continue;
    }
    const result = readDecision(params.workspace, agentId, dir, file, params.approvalRequestId);
    if (result && "decision" in result) out.push(result.decision);
  }
  out.sort((a, b) => a.decisionTs - b.decisionTs);
  return params.includeUncounted === true ? out : countedApprovalDecisions(out);
}

export function markApprovalConsumed(params: {
  workspace: string;
  agentId?: string;
  approvalRequestId: string;
  executionId?: string | null;
  reason: string;
}): { consumed: ApprovalConsumedRecord; path: string; sigPath: string; replay: boolean } {
  const request = loadApprovalRequestRecord({
    workspace: params.workspace,
    agentId: params.agentId,
    approvalRequestId: params.approvalRequestId,
    requireValidSignature: true
  });
  const path = consumedPath(params.workspace, request.agentId, request.approvalRequestId);
  const consumed = approvalConsumedSchema.parse({
    v: 1,
    approvalRequestId: request.approvalRequestId,
    agentId: request.agentId,
    consumedTs: Date.now(),
    executionId: params.executionId ?? null,
    reason: params.reason
  });
  ensureDirs(params.workspace, request.agentId);
  // Exclusive create, so two processes cannot both consume: the loser sees the winner's file and is a replay.
  // A reader that lands between the link and the signature fails closed on the missing signature.
  if (!publishExclusive(path, JSON.stringify(consumed, null, 2))) {
    const prior = loadApprovalConsumed({ workspace: params.workspace, agentId: request.agentId, approvalRequestId: request.approvalRequestId });
    if (!prior) throw new Error("approval consumption artifact missing");
    return { consumed: prior, path, sigPath: sigPathFor(path), replay: true };
  }
  const sigPath = signArtifact(params.workspace, path);
  updateApprovalRequestStatus({
    workspace: params.workspace,
    agentId: request.agentId,
    approvalRequestId: request.approvalRequestId,
    status: "CONSUMED"
  });
  return {
    consumed,
    path,
    sigPath,
    replay: false
  };
}

export function loadApprovalConsumed(params: {
  workspace: string;
  agentId?: string;
  approvalRequestId: string;
}): ApprovalConsumedRecord | null {
  const agentId = resolveAgentId(params.workspace, params.agentId);
  const path = consumedPath(params.workspace, agentId, params.approvalRequestId);
  if (!pathExists(path)) {
    return null;
  }
  const bytes = readFileInPass(path);
  const verification = verifyArtifact(params.workspace, path, bytes);
  if (!verification.valid) {
    throw new Error(`invalid approval consumed signature: ${verification.reason ?? "unknown"}`);
  }
  const consumed = approvalConsumedSchema.parse(JSON.parse(bytes.toString("utf8")) as unknown);
  if (consumed.approvalRequestId !== params.approvalRequestId || consumed.agentId !== agentId) {
    throw new Error("invalid approval consumed binding");
  }
  return consumed;
}

export function listApprovalRequests(params: {
  workspace: string;
  agentId?: string;
}): ApprovalRequestRecord[] {
  const agentId = resolveAgentId(params.workspace, params.agentId);
  const dir = requestsDir(params.workspace, agentId);
  if (!pathExists(dir)) {
    return [];
  }
  const out: ApprovalRequestRecord[] = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".json")) {
      continue;
    }
    try {
      out.push(readRequest(params.workspace, agentId, file.slice(0, -5), true));
    } catch {
      continue;
    }
  }
  return out.sort((a, b) => b.createdTs - a.createdTs);
}

/** A second read after the signature check could parse different content. */
function verifiedBytes(workspace: string, path: string): Buffer | null {
  if (!isRegularFile(path)) return null;
  try {
    const { bytes, verification } = readPair(workspace, path);
    return verification.valid ? bytes : null;
  } catch { return null; }
}

function isRegularFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

function jsonArtifacts(dir: string): string[] {
  if (!pathExists(dir)) {
    return [];
  }
  return readdirSync(dir).filter((file) => file.endsWith(".json")).sort((a, b) => a.localeCompare(b));
}

function orphanedSignatureIds(dir: string): string[] {
  if (!pathExists(dir)) return [];
  return readdirSync(dir).flatMap(file => file.endsWith(".json.sig") && !isRegularFile(join(dir, file.slice(0, -4)))
    ? [file.slice(0, -".json.sig".length)] : []);
}

/**
 * Audits every canonical approval artifact before a filtered activity view is
 * allowed to claim completeness. The returned reason codes are intentionally
 * path-free so callers can fail closed without exposing local identifiers.
 */
export function inspectApprovalActivityInventory(params: {
  workspace: string;
  agentId?: string;
  onInventory?: (agentId: string, trusted: readonly ApprovalRequestRecord[]) => void;
  onVerified?: (decisions: ApprovalDecisionRecord[], consumed: ReadonlySet<string>) => void;
}): ApprovalActivityInventory {
  const agentId = resolveAgentId(params.workspace, params.agentId);
  const reasonCodes: string[] = [];
  const requests: ApprovalRequestRecord[] = [];
  const requestsById = new Map<string, ApprovalRequestRecord>();
  const blocked = new Set<string>();
  let unknownDecision = false;

  const requestRoot = requestsDir(params.workspace, agentId);
  const requestFiles = jsonArtifacts(requestRoot);
  if (orphanedSignatureIds(requestRoot).length) {
    reasonCodes.push("REQUEST_ARTIFACT_MISSING");
  }
  for (const file of requestFiles) {
    const path = join(requestRoot, file);
    let bytes: Buffer;
    try { bytes = readRequestBytes(params.workspace, path, true); } catch {
      reasonCodes.push("REQUEST_INTEGRITY_INVALID");
      continue;
    }
    let request: ApprovalRequestRecord;
    try {
      request = approvalRequestSchema.parse(JSON.parse(bytes.toString("utf8")) as unknown);
    } catch {
      reasonCodes.push("REQUEST_ARTIFACT_UNPARSEABLE");
      continue;
    }
    const fileRequestId = file.slice(0, -5);
    if (request.approvalRequestId !== fileRequestId) {
      reasonCodes.push("REQUEST_BINDING_INVALID");
      continue;
    }
    if (request.agentId !== agentId) {
      reasonCodes.push("REQUEST_AGENT_INVALID");
      continue;
    }
    if (requestsById.has(request.approvalRequestId)) {
      reasonCodes.push("REQUEST_DUPLICATE");
      continue;
    }
    requestsById.set(request.approvalRequestId, request);
    requests.push(request);
  }

  const decisionRoot = decisionsDir(params.workspace, agentId);
  const decisionFiles = jsonArtifacts(decisionRoot);
  if (orphanedSignatureIds(decisionRoot).length) {
    reasonCodes.push("DECISION_ARTIFACT_MISSING");
    unknownDecision = true;
  }
  const decisions: ApprovalDecisionRecord[] = [];
  const decisionIds = new Set<string>();
  for (const file of decisionFiles) {
    const result = readDecision(params.workspace, agentId, decisionRoot, file);
    if (!result) continue;
    if ("issue" in result) {
      reasonCodes.push(result.issue);
      if (result.holdRequestId && requestsById.has(result.holdRequestId)) blocked.add(result.holdRequestId);
      else unknownDecision = true;
      continue;
    }
    const { decision } = result;
    const request = requestsById.get(decision.approvalRequestId);
    if (!request) {
      reasonCodes.push("DECISION_REQUEST_UNKNOWN");
      continue;
    }
    if (!decisionDigestMatchesIfPresent(decision, request)) {
      reasonCodes.push("DECISION_REQUEST_BINDING_INVALID");
      blocked.add(decision.approvalRequestId);
      continue;
    }
    if (decisionIds.has(decision.approvalDecisionId)) {
      reasonCodes.push("DECISION_DUPLICATE");
      continue;
    }
    decisionIds.add(decision.approvalDecisionId);
    if (params.onVerified) decisions.push(decision);
  }

  const consumptionRoot = consumedDir(params.workspace, agentId);
  const consumptionFiles = jsonArtifacts(consumptionRoot);
  const missing = orphanedSignatureIds(consumptionRoot);
  if (missing.length) {
    reasonCodes.push("CONSUMPTION_ARTIFACT_MISSING");
    for (const requestId of missing) blocked.add(requestId);
  }
  const consumedRequestIds = new Set<string>();
  for (const file of consumptionFiles) {
    const fileRequestId = file.slice(0, -5);
    const path = join(consumptionRoot, file);
    const bytes = verifiedBytes(params.workspace, path);
    if (!bytes) {
      reasonCodes.push("CONSUMPTION_INTEGRITY_INVALID");
      blocked.add(fileRequestId);
      continue;
    }
    let consumed: ApprovalConsumedRecord;
    try {
      consumed = approvalConsumedSchema.parse(JSON.parse(bytes.toString("utf8")) as unknown);
    } catch {
      reasonCodes.push("CONSUMPTION_ARTIFACT_UNPARSEABLE");
      blocked.add(fileRequestId);
      continue;
    }
    if (consumed.approvalRequestId !== fileRequestId) {
      reasonCodes.push("CONSUMPTION_BINDING_INVALID");
      blocked.add(fileRequestId);
      blocked.add(consumed.approvalRequestId);
      continue;
    }
    if (consumed.agentId !== agentId) {
      reasonCodes.push("CONSUMPTION_AGENT_INVALID");
      blocked.add(fileRequestId);
      continue;
    }
    if (!requestsById.has(consumed.approvalRequestId)) {
      reasonCodes.push("CONSUMPTION_REQUEST_UNKNOWN");
      continue;
    }
    if (consumedRequestIds.has(consumed.approvalRequestId)) {
      reasonCodes.push("CONSUMPTION_DUPLICATE");
      continue;
    }
    consumedRequestIds.add(consumed.approvalRequestId);
  }

  // Exclude only the affected live commands when the failed chain can be identified.
  // An unreadable decision with no target cannot safely clear any pending command for this agent.
  params.onInventory?.(agentId, unknownDecision ? [] : requests.filter(request => !blocked.has(request.approvalRequestId)));
  if (!reasonCodes.length) params.onVerified?.(decisions.sort((a, b) => a.decisionTs - b.decisionTs), consumedRequestIds);
  const uniqueReasons = [...new Set(reasonCodes)].sort((a, b) => a.localeCompare(b));
  return {
    valid: uniqueReasons.length === 0,
    reasonCodes: uniqueReasons,
    scannedRequests: requestFiles.length,
    trustedRequests: requests.length,
    scannedDecisions: decisionFiles.length,
    scannedConsumptions: consumptionFiles.length,
    requests: requests.sort((a, b) => b.createdTs - a.createdTs || a.approvalRequestId.localeCompare(b.approvalRequestId))
  };
}

export const inspectApprovalChainIntegrity = inCheckPass(function inspectApprovalChainIntegrity(params: {
  workspace: string;
  agentId?: string;
  approvalRequestId: string;
}): ApprovalChainIntegrity {
  const agentId = resolveAgentId(params.workspace, params.agentId);
  const reasonCodes: string[] = [];
  let request: ApprovalRequestRecord | null = null;
  try {
    request = loadApprovalRequestRecord({ ...params, agentId, requireValidSignature: true });
  } catch (error) {
    reasonCodes.push(error instanceof RequestBindingError ? "REQUEST_BINDING_INVALID" : "REQUEST_INTEGRITY_INVALID");
  }

  const decisionRoot = decisionsDir(params.workspace, agentId);
  if (pathExists(decisionRoot)) {
    if (orphanedSignatureIds(decisionRoot).length) reasonCodes.push("DECISION_ARTIFACT_MISSING");
    for (const file of readdirSync(decisionRoot)) {
      if (!file.endsWith(".json")) continue;
      const result = readDecision(params.workspace, agentId, decisionRoot, file, params.approvalRequestId);
      if (!result) continue;
      if ("issue" in result) {
        reasonCodes.push(result.issue);
        continue;
      }
      const { decision } = result;
      if (!decisionDigestMatchesIfPresent(decision, request)) reasonCodes.push("DECISION_REQUEST_BINDING_INVALID");
    }
  }

  const consumed = consumedPath(params.workspace, agentId, params.approvalRequestId);
  if (pathExists(consumed)) {
    const bytes = verifiedBytes(params.workspace, consumed);
    if (!bytes) {
      reasonCodes.push("CONSUMPTION_INTEGRITY_INVALID");
    } else {
      try {
        const record = approvalConsumedSchema.parse(JSON.parse(bytes.toString("utf8")) as unknown);
        if (record.approvalRequestId !== params.approvalRequestId || record.agentId !== agentId) {
          reasonCodes.push("CONSUMPTION_BINDING_INVALID");
        }
      } catch {
        reasonCodes.push("CONSUMPTION_ARTIFACT_UNPARSEABLE");
      }
    }
  }

  const unique = [...new Set(reasonCodes)].sort((a, b) => a.localeCompare(b));
  return {
    valid: unique.length === 0,
    reasonCodes: unique
  };
});

export function cancelApprovalRequest(params: {
  workspace: string;
  agentId?: string;
  approvalRequestId: string;
}): ApprovalRequestRecord {
  const current = loadApprovalRequestRecord({
    workspace: params.workspace,
    agentId: params.agentId,
    approvalRequestId: params.approvalRequestId,
    requireValidSignature: true
  });
  const effectiveStatus = current.status === "PENDING" && current.expiresTs <= Date.now()
    ? "EXPIRED"
    : current.status;
  if (effectiveStatus !== "PENDING") {
    throw new Error(`approval request is not pending: ${effectiveStatus}`);
  }
  return updateApprovalRequestStatus({
    workspace: params.workspace,
    agentId: params.agentId,
    approvalRequestId: params.approvalRequestId,
    status: "CANCELLED"
  });
}
