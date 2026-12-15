import { captureAuditOutputAliases } from "./binderOutputAliases.js";
import { fulfillAuditEvidenceRequestAsync } from "./evidenceRequestFulfillment.js";
import { captureAuditPolicyMapPublication, AuditPolicyMapPublicationError, verifyAuditMapSelection } from "./auditPolicyMapPublication.js";
import { defaultAuditMapBuiltin } from "./auditMapBuiltin.js";
import { appendTransparencyEntryAttemptAsync, captureWorkspaceLogAuthority } from "../transparency/asyncWorkspaceAppend.js";
import { TransparencyMerkleLagError } from "../transparency/merkleIndexState.js";
import { KeyProviderError } from "../keys/provider.js";
import { KeyRevokedError } from "../keys/keyRevocations.js";
import { captureOrgFiles, orgPairBytes, assertOrgPairsCurrent } from "../org/preparedOrgPairs.js";
import { AuditSelectionError, parseScope, requireSeparateFulfillment } from "./auditSelection.js";
import { captureAuditApiAuthority, AuditBinderExecutionError } from "./binderRequestBoundary.js";
import { AuditBinderPublicationError, type AuditPublicationOptions } from "./binderPublication.js";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { rmSync } from "node:fs";
import { z } from "zod";
import { disclosureApprovals } from "./evidenceReview.js";
import { captureApprovedExecutionConsumptionEntry, createApprovalForIntent } from "../approvals/approvalEngine.js";
import { appendTransparencyEntry } from "../transparency/logChain.js";
import { ensureDir, pathExists, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { auditMapSchema, type AuditMapFile } from "./auditMapSchema.js";
import { auditPolicySchema, defaultAuditPolicy, type AuditPolicy } from "./auditPolicySchema.js";
import {
  initAuditMaps, prepareAuditMapActiveAsync, loadAuditMapsAttemptAsync,
  loadAuditMapActive,
  loadAuditMapBuiltin,
  saveAuditMapActive,
  verifyAuditMapActiveSignature,
  verifyAuditMapBuiltinSignature
} from "./auditMapStore.js";
import {
  initAuditPolicy, prepareAuditPolicyAsync, loadAuditPolicyAttemptAsync,
  loadAuditPolicy,
  saveAuditPolicy,
  verifyAuditPolicySignature
} from "./auditPolicyStore.js";
import {
  createAuditBinderArtifact,
  defaultAuditPublicationPath,
  listExportedAuditBinders
} from "./binderArtifact.js";
import { verifyAuditBinderFile, verifyAuditWorkspace } from "./binderVerifier.js";
import { unreadableAuditResult, verifyIndustryPackAuditFile } from "../domains/industryPackAudit.js";
import { safeIdSchema } from "../utils/pathSafety.js";
import { readExportedBinderBytes } from "./binderExportReader.js";
import { loadBinderCache } from "./binderStore.js";
import { UnverifiedRecordError } from "../utils/unverifiedRecordError.js";
import {
  createAuditEvidenceRequest, createAuditEvidenceRequestAsync,
  listAuditEvidenceRequests,

  rejectAuditEvidenceRequest, rejectAuditEvidenceRequestAsync,
  requestAuditEvidenceApproval
} from "./evidenceRequests.js";
import { evidenceRequestItemSchema } from "./evidenceRequestSchema.js";
import { auditSchedulerRunNow, auditSchedulerSetEnabled, auditSchedulerSetEnabledAsync, auditSchedulerStatus } from "./auditScheduler.js";
import type { TrustContext } from "../trust/trustContext.js";

const pendingExportSchema = z.object({
  v: z.literal(1),
  requestId: z.string().min(1),
  approvalRequestId: safeIdSchema,
  intentId: z.string().min(1),
  agentId: safeIdSchema,
  scopeType: z.enum(["WORKSPACE", "NODE", "AGENT"]),
  scopeId: z.string().min(1),
  outFile: z.string().min(1),
  evidenceRequestId: z.string().min(1).nullable().optional(),
  createdTs: z.number().int()
});

function pendingExportDir(workspace: string): string {
  return join(workspace, ".amc", "audit", "binders", "pending");
}

function pendingExportPath(workspace: string, approvalRequestId: string): string {
  return join(pendingExportDir(workspace), `${safeIdSchema.parse(approvalRequestId)}.json`);
}

function savePendingExport(workspace: string, pending: z.infer<typeof pendingExportSchema>): string {
  ensureDir(pendingExportDir(workspace));
  const path = pendingExportPath(workspace, pending.approvalRequestId);
  writeFileAtomic(path, JSON.stringify(pendingExportSchema.parse(pending), null, 2), 0o600);
  return path;
}

function removePendingExport(workspace: string, approvalRequestId: string): void {
  const path = pendingExportPath(workspace, approvalRequestId);
  if (pathExists(path)) {
    rmSync(path, { force: true });
  }
}



export function auditInitForApi(workspace: string) {
  const policy = initAuditPolicy(workspace);
  const maps = initAuditMaps(workspace);
  return {
    policy,
    maps
  };
}

export function auditPolicyForApi(workspace: string): {
  policy: AuditPolicy;
  signature: ReturnType<typeof verifyAuditPolicySignature>;
} {
  return {
    policy: loadAuditPolicy(workspace),
    signature: verifyAuditPolicySignature(workspace)
  };
}

export function auditPolicyApplyForApi(params: {
  workspace: string;
  policy: unknown;
}) {
  const parsed = auditPolicySchema.parse(params.policy);
  const saved = saveAuditPolicy(params.workspace, parsed);
  const entry = appendTransparencyEntry({
    workspace: params.workspace,
    type: "AUDIT_POLICY_APPLIED",
    agentId: "workspace",
    artifact: {
      kind: "policy",
      sha256: sha256Hex(Buffer.from(canonicalize(parsed), "utf8")),
      id: "audit-policy"
    }
  });
  return {
    ...saved,
    transparencyHash: entry.hash
  };
}

export function auditMapListForApi(workspace: string): Array<{ id: string; name: string; source: "builtin" | "active" }> {
  const builtin = loadAuditMapBuiltin(workspace);
  const active = loadAuditMapActive(workspace);
  const rows: Array<{ id: string; name: string; source: "builtin" | "active" }> = [
    {
      id: builtin.auditMap.id,
      name: builtin.auditMap.name,
      source: "builtin"
    }
  ];
  if (active.auditMap.id !== builtin.auditMap.id || active.auditMap.name !== builtin.auditMap.name) {
    rows.push({
      id: active.auditMap.id,
      name: active.auditMap.name,
      source: "active"
    });
  } else {
    rows.push({
      id: active.auditMap.id,
      name: active.auditMap.name,
      source: "active"
    });
  }
  return rows;
}

export function auditMapShowForApi(params: {
  workspace: string;
  id?: "builtin" | "active";
}): {
  map: AuditMapFile;
  signatures: {
    builtin: ReturnType<typeof verifyAuditMapBuiltinSignature>;
    active: ReturnType<typeof verifyAuditMapActiveSignature>;
  };
} {
  const id = params.id ?? "active";
  return {
    map: id === "builtin" ? loadAuditMapBuiltin(params.workspace) : loadAuditMapActive(params.workspace),
    signatures: {
      builtin: verifyAuditMapBuiltinSignature(params.workspace),
      active: verifyAuditMapActiveSignature(params.workspace)
    }
  };
}

export function auditMapApplyForApi(params: {
  workspace: string;
  map: unknown;
}) {
  const parsed = auditMapSchema.parse(params.map);
  const saved = saveAuditMapActive(params.workspace, parsed);
  const entry = appendTransparencyEntry({
    workspace: params.workspace,
    type: "AUDIT_MAP_APPLIED",
    agentId: "workspace",
    artifact: {
      kind: "policy",
      sha256: sha256Hex(Buffer.from(canonicalize(parsed), "utf8")),
      id: parsed.auditMap.id
    }
  });
  return {
    ...saved,
    transparencyHash: entry.hash
  };
}

export function auditMapVerifyForApi(workspace: string) {
  return {
    builtin: verifyAuditMapBuiltinSignature(workspace),
    active: verifyAuditMapActiveSignature(workspace)
  };
}

export function auditReadinessGate(workspace: string): {
  ok: boolean;
  reasons: string[];
  warnings: string[];
} {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const policy = verifyAuditPolicySignature(workspace);
  if (!policy.valid) {
    reasons.push(`AUDIT_POLICY_UNTRUSTED:${policy.reason ?? "unknown"}`);
  }
  const activeMap = verifyAuditMapActiveSignature(workspace);
  if (!activeMap.valid) {
    reasons.push(`AUDIT_MAP_UNTRUSTED:${activeMap.reason ?? "unknown"}`);
  }
  const verify = verifyAuditWorkspace({ workspace });
  if (!verify.ok) {
    warnings.push(...verify.errors.map((row) => `AUDIT_VERIFY_WARN:${row}`));
  }
  return {
    ok: reasons.length === 0,
    reasons,
    warnings
  };
}

export async function auditBinderCreateForApi(params: {
  workspace: string;
  scopeType?: string | null;
  scopeId?: string | null;
  requestId?: string | null;
}, options: AuditPublicationOptions = {}) {
  try {
  params = { ...params }; options = { ...options };
  requireSeparateFulfillment(params.requestId);
  const scope = parseScope(params);
  const beforePublish = captureAuditApiAuthority(params.workspace, options);
  const out = await auditSchedulerRunNow({ workspace: params.workspace, ...scope }, { ...options, beforePublish });

  return {
    binder: out.binder,
    cache: out.cache,
    scheduler: out.scheduler,
    transparencyHash: out.transparencyHash
  };
  } catch (cause) { if (cause instanceof AuditSelectionError || cause instanceof AuditBinderPublicationError || cause instanceof AuditBinderExecutionError || cause instanceof KeyProviderError || cause instanceof KeyRevokedError) throw cause;
    throw new AuditBinderPublicationError("api-prepare", [], [], cause); }

}

export async function auditBinderExportForApi(params: {
  workspace: string;
  scopeType?: string | null;
  scopeId?: string | null;
  outFile?: string | null;
  requestId?: string | null;
}, options: AuditPublicationOptions = {}) {
  try {
  params = { ...params }; options = { ...options };
  requireSeparateFulfillment(params.requestId);
  const scope = parseScope(params);
  const beforePublish = captureAuditApiAuthority(params.workspace, options);
  const outFile = params.outFile?.trim() || defaultAuditPublicationPath({ workspace: params.workspace, ...scope });
  return await createAuditBinderArtifact({ workspace: params.workspace, ...scope, outFile: resolve(params.workspace, outFile) },
    { ...options, beforePublish });

  } catch (cause) { if (cause instanceof AuditSelectionError || cause instanceof AuditBinderPublicationError || cause instanceof AuditBinderExecutionError || cause instanceof KeyProviderError || cause instanceof KeyRevokedError) throw cause;
    throw new AuditBinderPublicationError("api-prepare", [], [], cause); }

}

export function auditBinderExportRequestForApi(params: {
  workspace: string;
  agentId: string;
  /** The signed-in owner who requested the external report. */
  initiator: string;
  scopeType?: string | null;
  scopeId?: string | null;
  outFile?: string | null;
  requestId?: string | null;
}): {
  requestId: string;
  approvalRequestId: string;
  intentId: string;
} {
  requireSeparateFulfillment(params.requestId);
  const scope = parseScope(params);
  const outFile = params.outFile?.trim() || defaultAuditPublicationPath({
    workspace: params.workspace,
    scopeType: scope.scopeType,
    scopeId: scope.scopeId
  });
  const requestId = `auditexp_${randomUUID().replace(/-/g, "")}`;
  const intentId = `audit-export-${requestId}`;
  const approval = createApprovalForIntent({
    workspace: params.workspace,
    initiator: params.initiator,
    agentId: params.agentId,
    intentId,
    toolName: "audit.binder.export",
    quorumFloor: { requiredApprovals: 2, requireDistinctUsers: true },
    actionClass: "SECURITY",
    requestedMode: "EXECUTE",
    effectiveMode: "EXECUTE",
    riskTier: "high",
    intentPayload: {
      requestId,
      scopeType: scope.scopeType,
      scopeId: scope.scopeId,
      outFile: resolve(params.workspace, outFile),
      evidenceRequestId: null
    },
    leaseConstraints: {
      scopes: [],
      routeAllowlist: [],
      modelAllowlist: []
    }
  });
  savePendingExport(params.workspace, {
    v: 1,
    requestId,
    approvalRequestId: approval.approval.approvalRequestId,
    intentId,
    agentId: params.agentId,
    scopeType: scope.scopeType,
    scopeId: scope.scopeId,
    outFile: resolve(params.workspace, outFile),
    evidenceRequestId: null,
    createdTs: Date.now()
  });
  return {
    requestId,
    approvalRequestId: approval.approval.approvalRequestId,
    intentId
  };
}

export async function auditBinderExportExecuteForApi(params: {
  workspace: string;
  approvalRequestId: string;
}, options: AuditPublicationOptions = {}) {
  try {
  params = { ...params }; options = { ...options };
  const workspace = params.workspace, approvalRequestId = params.approvalRequestId, original = captureAuditApiAuthority(workspace, options);
  const path = pendingExportPath(workspace, approvalRequestId), before = captureOrgFiles([path], workspace), bytes = orgPairBytes(before, path);
  if (bytes === null) throw new Error("pending audit export is missing");
  const pending = pendingExportSchema.parse(JSON.parse(bytes.toString("utf8")) as unknown);
  if (pending.approvalRequestId !== approvalRequestId) throw new Error("audit export approval identity differs");
  requireSeparateFulfillment(pending.evidenceRequestId);
  parseScope(pending);
  const expectedIntentHash = sha256Hex(canonicalize({ requestId: pending.requestId, scopeType: pending.scopeType, scopeId: pending.scopeId,
    outFile: resolve(workspace, pending.outFile), evidenceRequestId: pending.evidenceRequestId ?? null }));
  const approval = { workspace, approvalId: pending.approvalRequestId, expectedAgentId: pending.agentId, expectedIntentId: pending.intentId,
    expectedIntentHash, expectedToolName: "audit.binder.export", expectedActionClass: "SECURITY" as const };
  let assertPrepared: (() => void) | undefined;
  const originalInputs = () => { original(); assertOrgPairsCurrent(before); };
  const grant = captureApprovedExecutionConsumptionEntry(workspace).selectGrant({ ...approval, executionId: pending.requestId }, {
    beforePublish() { originalInputs(); assertPrepared?.(); },
    assertOutputsSafe: options.assertOutputsSafe
  });
  disclosureApprovals(grant.request, grant.decisions);
  const beforePublish = () => { originalInputs(); grant.assertCurrent(); originalInputs(); };
  beforePublish(); let created: Awaited<ReturnType<typeof createAuditBinderArtifact>> | null = null, consumed: boolean | null = null, removed = false;
  try {
    created = await createAuditBinderArtifact({ workspace, scopeType: pending.scopeType, scopeId: pending.scopeId,
      outFile: pending.outFile }, { ...options, beforePublish,
        async reserveExternalShare(check) {
          check();
          assertPrepared = check;
          try {
            const result = await grant.consume();
            consumed = result.consumed && !result.replay;
            if (!consumed) throw new Error("audit export approval was not consumed by this execution");
            grant.assertCommittedCurrent();
          } finally { assertPrepared = undefined; }
        },
        assertOutputsSafe: paths => {
          options.assertOutputsSafe?.(paths); grant.assertOutputsSafe(paths); captureAuditOutputAliases(paths, [path])();
        } });
    beforePublish(); grant.assertCommittedCurrent();

    original(); assertOrgPairsCurrent(before); removePendingExport(workspace, pending.approvalRequestId); removed = true;
    return created;
  } catch (cause) { if (created === null && (cause instanceof KeyProviderError || cause instanceof KeyRevokedError)) throw cause;
    throw new AuditBinderExecutionError("approved-export", created === null ? null : { outFile: created.outFile, sha256: created.sha256 }, consumed, removed, cause); }
  } catch (cause) { if (cause instanceof AuditSelectionError || cause instanceof AuditBinderPublicationError || cause instanceof AuditBinderExecutionError || cause instanceof KeyProviderError || cause instanceof KeyRevokedError) throw cause;
    throw new AuditBinderPublicationError("api-prepare", [], [], cause); }

}

export function auditBindersForApi(workspace: string) {
  const exports = listExportedAuditBinders(workspace);
  try {
    const copy = loadBinderCache({ workspace, scopeType: "WORKSPACE", scopeId: "workspace" });
    return { exports, cache: { workspace: copy, status: copy ? "VERIFIED" as const : "MISSING" as const } };
  } catch (error) {
    if (!(error instanceof UnverifiedRecordError) || error.code !== "BINDER_UNVERIFIED") throw error;
    return { exports, cache: { workspace: null, status: "HELD" as const } };
  }
}

/**
 * Studio's binder verify (P0-20): the route confines `file` to the binder exports directory by path, and only bytes
 * read under that directory's real path are verified (P0-55). A file reached through a link, or not a regular file,
 * reads as the same generic UNREADABLE as a missing one. A request never names a public key.
 */
export function auditBinderVerifyForApi(params: { file: string; workspace: string; trust: TrustContext }) {
  const file = resolve(params.file);
  const bytes = readExportedBinderBytes(params.workspace, file);
  if (bytes === null) return unreadableAuditResult(file, params.trust);
  return auditBinderVerifyFile({ file, bytes, workspace: params.workspace, trust: params.trust });
}

/** `amc audit binder verify`: the operator names any file, and may pin a key. */
export function auditBinderVerifyFile(params: {
  file: string;
  /** The file's bytes, already read; verified in place of re-reading `file`, which then only labels the report. */
  bytes?: Buffer;
  workspace?: string;
  publicKeyPath?: string;
  trust: TrustContext;
}) {
  const file = resolve(params.file);
  const publicKeyPath = params.publicKeyPath ? resolve(params.publicKeyPath) : undefined;
  // P0-20: a .json industry-pack audit verifies here too, under the same pinned trust as a binder.
  return verifyIndustryPackAuditFile({ file, bytes: params.bytes, publicKeyPath, trust: params.trust })
    ?? verifyAuditBinderFile({ file, bytes: params.bytes, workspace: params.workspace, publicKeyPath, trust: params.trust });
}

export function auditRequestCreateForApi(params: {
  workspace: string;
  scopeType?: string | null;
  scopeId?: string | null;
  requestedItems: Array<string | z.infer<typeof evidenceRequestItemSchema>>;
  requesterUserId: string;
  expectedMapSha256?: string;
}) {
  const scope = parseScope(params);
  return createAuditEvidenceRequest({
    workspace: params.workspace,
    scopeType: scope.scopeType,
    scopeId: scope.scopeId,
    requestedItems: params.requestedItems,
    expectedMapSha256: params.expectedMapSha256,
    requesterUserId: params.requesterUserId
  });
}

export function auditRequestListForApi(workspace: string, reviewer?: string) {
  return listAuditEvidenceRequests(workspace, reviewer);
}

export function auditRequestApproveForApi(params: {
  workspace: string;
  requestId: string;
  agentId?: string;
  actorUserId: string;
  actorUsername: string;
  expectedEvidenceDigestSha256?: string;
  actorRoles: Array<"OWNER" | "AUDITOR" | "APPROVER" | "OPERATOR" | "VIEWER" | "AGENT">;
  reason: string;
  actorAuthentication: "authenticated" | "self-asserted" | "admin-token";
}) {
  return requestAuditEvidenceApproval({
    workspace: params.workspace,
    requestId: params.requestId,
    agentId: params.agentId,
    actorUserId: params.actorUserId,
    actorUsername: params.actorUsername,
    actorRoles: params.actorRoles,
    reason: params.reason,
    actorAuthentication: params.actorAuthentication,
    expectedEvidenceDigestSha256: params.expectedEvidenceDigestSha256
  });
}

export function auditRequestRejectForApi(params: {
  workspace: string;
  requestId: string;
}) {
  return rejectAuditEvidenceRequest(params);
}

export async function auditRequestFulfillForApi(params: {
  workspace: string;
  requestId: string;
  outFile?: string | null;
}, options: AuditPublicationOptions = {}) {
  try { return await fulfillAuditEvidenceRequestAsync({ ...params }, { ...options }); }
  catch (cause) { if (cause instanceof AuditSelectionError || cause instanceof AuditBinderPublicationError || cause instanceof AuditBinderExecutionError || cause instanceof KeyProviderError || cause instanceof KeyRevokedError) throw cause;
    throw new AuditBinderPublicationError("api-prepare", [], [], cause); }
}

export function auditSchedulerStatusForApi(workspace: string) {
  return auditSchedulerStatus(workspace);
}

export async function auditSchedulerRunNowForApi(params: {
  workspace: string;
  scopeType?: string | null;
  scopeId?: string | null;
}, options: AuditPublicationOptions = {}) {
  try {
  params = { ...params }; options = { ...options };
  const scope = parseScope(params);
  return await auditSchedulerRunNow({
    workspace: params.workspace,
    scopeType: scope.scopeType,
    scopeId: scope.scopeId
  }, options);
  } catch (cause) { if (cause instanceof AuditSelectionError || cause instanceof AuditBinderPublicationError || cause instanceof AuditBinderExecutionError || cause instanceof KeyProviderError || cause instanceof KeyRevokedError) throw cause;
    throw new AuditBinderPublicationError("api-prepare", [], [], cause); }

}

export function auditSchedulerEnableForApi(params: {
  workspace: string;
  enabled: boolean;
}) {
  return auditSchedulerSetEnabled(params);
}

export async function auditSchedulerEnableForApiAsync(params: Parameters<typeof auditSchedulerEnableForApi>[0], options: AuditPublicationOptions = {}) {
  try {
  return await auditSchedulerSetEnabledAsync(params, options);
  } catch (cause) { if (cause instanceof AuditSelectionError || cause instanceof AuditBinderPublicationError || cause instanceof AuditBinderExecutionError || cause instanceof KeyProviderError || cause instanceof KeyRevokedError) throw cause;
    throw new AuditBinderPublicationError("api-prepare", [], [], cause); }

}

/** Explicit initialization prepares all three real recipes before replacing any member. */
export async function auditInitForApiAsync(workspace: string, options: AuditPublicationOptions = {}) {
  const policy = defaultAuditPolicy(), map = defaultAuditMapBuiltin();
  const prepared = await captureAuditPolicyMapPublication(workspace, { policy, builtin: map, active: map }, options).prepare();
  const saved = prepared.publish(); prepared.assertCurrent();
  return { policy: { ...saved.policy!, policy }, maps: { builtinPath: saved.builtin!.path, builtinSigPath: saved.builtin!.sigPath,
    activePath: saved.active!.path, activeSigPath: saved.active!.sigPath, map } };
}
export async function auditPolicyForApiAsync(workspace: string, options: AuditPublicationOptions = {}) {
  const selected = await loadAuditPolicyAttemptAsync(workspace, options); selected.assertCurrent();
  return { policy: selected.policy, signature: selected.verification() };
}
export async function auditMapListForApiAsync(workspace: string, options: AuditPublicationOptions = {}) {
  const selected = await loadAuditMapsAttemptAsync(workspace, "list", options); selected.assertCurrent();
  return [{ id: selected.builtin!.auditMap.id, name: selected.builtin!.auditMap.name, source: "builtin" as const },
    { id: selected.active!.auditMap.id, name: selected.active!.auditMap.name, source: "active" as const }];
}
export async function auditMapShowForApiAsync(params: Parameters<typeof auditMapShowForApi>[0], options: AuditPublicationOptions = {}) {
  const input = { ...params }, id = input.id ?? "active", selected = await loadAuditMapsAttemptAsync(input.workspace, id, options);
  selected.assertCurrent(); const signatures = { builtin: verifyAuditMapSelection(input.workspace, "builtin"), active: verifyAuditMapSelection(input.workspace, "active") };
  selected.assertCurrent(); return { map: selected.map, mapSha256: sha256Hex(canonicalize(selected.map)), signatures };
}
export async function auditPolicyApplyForApiAsync(params: Parameters<typeof auditPolicyApplyForApi>[0], options: AuditPublicationOptions = {}) {
  const input = structuredClone(params), caller = { ...options }, parsed = auditPolicySchema.parse(input.policy);
  caller.beforePublish?.(); caller.assertInputsCurrent?.(); caller.assertPreparationInputsCurrent?.();
  const originalLog = captureWorkspaceLogAuthority(input.workspace), beforePublish = () => { caller.beforePublish?.(); originalLog.assertCurrent(); };
  const prepared = await prepareAuditPolicyAsync(input.workspace, parsed, { ...caller, beforePublish }), saved = prepared.publish().policy!;
  let hash: string | null = null;
  try {
    const stable = () => { prepared.assertCurrent(); originalLog.assertCurrent(); };
    const attempt = await appendTransparencyEntryAttemptAsync({ workspace: input.workspace, type: "AUDIT_POLICY_APPLIED", agentId: "workspace",
      artifact: { kind: "policy", sha256: sha256Hex(Buffer.from(canonicalize(parsed), "utf8")), id: "audit-policy" } }, { beforeCommit: stable, beforeMember: stable });
    hash = attempt.entry.hash; stable(); attempt.assertCurrent(); return { ...saved, transparencyHash: hash };
  } catch (cause) {
    if (cause instanceof TransparencyMerkleLagError) hash = cause.entryHash;
    throw new AuditPolicyMapPublicationError("policy-log", prepared.paths, hash === null ? [] : [hash], cause, prepared.createdDirectories, null, true);
  }
}
export async function auditMapApplyForApiAsync(params: Parameters<typeof auditMapApplyForApi>[0], options: AuditPublicationOptions = {}) {
  const input = structuredClone(params), caller = { ...options }, parsed = auditMapSchema.parse(input.map);
  caller.beforePublish?.(); caller.assertInputsCurrent?.(); caller.assertPreparationInputsCurrent?.();
  const originalLog = captureWorkspaceLogAuthority(input.workspace), beforePublish = () => { caller.beforePublish?.(); originalLog.assertCurrent(); };
  const prepared = await prepareAuditMapActiveAsync(input.workspace, parsed, { ...caller, beforePublish }), saved = prepared.publish().active!;
  let hash: string | null = null;
  try {
    const stable = () => { prepared.assertCurrent(); originalLog.assertCurrent(); };
    const attempt = await appendTransparencyEntryAttemptAsync({ workspace: input.workspace, type: "AUDIT_MAP_APPLIED", agentId: "workspace",
      artifact: { kind: "policy", sha256: sha256Hex(Buffer.from(canonicalize(parsed), "utf8")), id: parsed.auditMap.id } }, { beforeCommit: stable, beforeMember: stable });
    hash = attempt.entry.hash; stable(); attempt.assertCurrent(); return { ...saved, transparencyHash: hash };
  } catch (cause) {
    if (cause instanceof TransparencyMerkleLagError) hash = cause.entryHash;
    throw new AuditPolicyMapPublicationError("map-log", prepared.paths, hash === null ? [] : [hash], cause, prepared.createdDirectories, null, true);
  }
}

export function auditRequestCreateForApiAsync(params: Parameters<typeof auditRequestCreateForApi>[0], options: AuditPublicationOptions = {}) {
  const input = structuredClone(params), scope = parseScope(input);
  return createAuditEvidenceRequestAsync({ workspace: resolve(input.workspace), scopeType: scope.scopeType, scopeId: scope.scopeId,
    requestedItems: input.requestedItems, expectedMapSha256: input.expectedMapSha256, requesterUserId: input.requesterUserId }, { ...options });
}
export function auditRequestRejectForApiAsync(params: Parameters<typeof auditRequestRejectForApi>[0], options: AuditPublicationOptions = {}) {
  const requestId = safeIdSchema.parse(params.requestId); return rejectAuditEvidenceRequestAsync({ ...params, requestId, workspace: resolve(params.workspace) }, { ...options });
}
