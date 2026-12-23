import { checkShareStatus, recordShare, ShareRefusal } from "./caseShare.js";
import { readDraft } from "./caseDraft.js";
import type { ReviewBinding } from "./externalShare.js";
import { loadApprovalConsumed } from "../approvals/approvalChainStore.js";
import { visibleApprovalName } from "../utils/terminalEscape.js";
import { FULL_REPORT_EXPORT } from "./disclosureTools.js";
import { captureAuditOutputAliases } from "./binderOutputAliases.js";
import { fulfillAuditEvidenceRequestAsync } from "./evidenceRequestFulfillment.js";
import { captureAuditPolicyMapPublication, AuditPolicyMapPublicationError, verifyAuditMapSelection } from "./auditPolicyMapPublication.js";
import { defaultAuditMapBuiltin } from "./auditMapBuiltin.js";
import { appendTransparencyEntryAttemptAsync, captureWorkspaceLogAuthority } from "../transparency/asyncWorkspaceAppend.js";
import { TransparencyMerkleLagError } from "../transparency/merkleIndexState.js";
import { KeyProviderError } from "../keys/provider.js";
import { KeyRevokedError } from "../keys/keyRevocations.js";
import { assertOrgPairsCurrent, captureOrgFiles } from "../org/preparedOrgPairs.js";
import { AuditSelectionError, captureStudioDestination, parseScope, requireSeparateFulfillment } from "./auditSelection.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import { captureAuditApiAuthority, AuditBinderExecutionError } from "./binderRequestBoundary.js";
import { AuditBinderPublicationError, type AuditPublicationOptions } from "./binderPublication.js";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { z } from "zod";
import { disclosureApprovals } from "./evidenceReview.js";
import { captureApprovedExecutionConsumptionEntry, createApprovalForIntent } from "../approvals/approvalEngine.js";
import { appendTransparencyEntry } from "../transparency/logChain.js";
import { savePendingExport, removePendingExport, capturePendingExport } from "./externalShare.js";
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
  createAuditBinderArtifact, createAuditBinderArtifactAttempt, type AuditBinderCreateResult,
  defaultAuditPublicationPath,
  binderInventory
} from "./binderArtifact.js";
import { verifyAuditBinderFile, verifyAuditWorkspace } from "./binderVerifier.js";
import { unreadableAuditResult, verifyIndustryPackAuditFile } from "../domains/industryPackAudit.js";
import { inCheckPass } from "../utils/checkPass.js";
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
  review?: ReviewBinding;
  /** The signed-in owner who requested the external report. */
  initiator: string;
  scopeType?: string | null;
  scopeId?: string | null;
  outFile?: string | null;
  requestId?: string | null;
}, options: Pick<AuditPublicationOptions, "studioExport"> = {}): {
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
  const target = resolve(params.workspace, outFile);
  if (!visibleApprovalName(target) || !visibleApprovalName(scope.scopeId))
    throw new AuditSelectionError("Choose a report location and scope with visible characters on one line.");
  if (options.studioExport) captureStudioDestination(params.workspace, scope.scopeType, scope.scopeId, target)();
  const files = captureOrgFiles([target, target + ".sha256"], options.studioExport ? params.workspace : undefined);
  if (files.members.some(item => item.bytes !== null))
    throw new AuditSelectionError("That export or its receipt already exists. Choose a new file name.", 409);
  const requestId = `auditexp_${randomUUID().replace(/-/g, "")}`;
  const intentId = `audit-export-${requestId}`;
  const approval = createApprovalForIntent({
    workspace: params.workspace,
    initiator: params.initiator,
    agentId: params.agentId,
    intentId,
    toolName: FULL_REPORT_EXPORT,
    quorumFloor: { requiredApprovals: 2, requireDistinctUsers: true },
    actionClass: "SECURITY",
    requestedMode: "EXECUTE",
    effectiveMode: "EXECUTE",
    riskTier: "high",
    intentPayload: {
      ...(params.review ? {v:2,review:params.review} : {}),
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
    ...(params.review ? {v:2 as const,review:params.review} : {v:1 as const}),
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
  if (loadApprovalConsumed({workspace,agentId:"default",approvalRequestId})) throw new ShareRefusal("SHARE_USED");
  const { pending, path, before, expectedIntentHash } = capturePendingExport(workspace, approvalRequestId);
  requireSeparateFulfillment(pending.evidenceRequestId);
  parseScope(pending);
  checkShareStatus(workspace,approvalRequestId,pending.agentId);
  const snapshot = pending.review ? readDraft(workspace,pending.review,true) : null;

  const approval = { workspace, approvalId: pending.approvalRequestId, expectedAgentId: pending.agentId, expectedIntentId: pending.intentId,
    expectedIntentHash, expectedToolName: FULL_REPORT_EXPORT, expectedActionClass: "SECURITY" as const };
  let assertPrepared: (() => void) | undefined;
  const originalInputs = inCheckPass(() => { original(); snapshot?.check(); assertOrgPairsCurrent(before); });
  const grant = captureApprovedExecutionConsumptionEntry(workspace).selectGrant({ ...approval, executionId: pending.requestId }, {
    beforePublish() { originalInputs(); assertPrepared?.(); },
    assertOutputsSafe: options.assertOutputsSafe
  });
  disclosureApprovals(grant.request, grant.decisions);
  const beforePublish = inCheckPass(() => { originalInputs(); grant.assertCurrent(); originalInputs(); });
  beforePublish(); let created: AuditBinderCreateResult | null = null, consumed: boolean | null = null, removed = false;
  try {
    const attempt = await createAuditBinderArtifactAttempt({ workspace, scopeType: pending.scopeType, scopeId: pending.scopeId,
      ...(snapshot ? {review:snapshot.draft,nowTs:snapshot.draft.binder.generatedTs} : {}),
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
    created = attempt.result;
    beforePublish(); grant.assertCommittedCurrent();

    original(); assertOrgPairsCurrent(before); removePendingExport(workspace, pending.approvalRequestId); removed = true;
    if (pending.review) await recordShare(workspace,created,pending.review,approvalRequestId,expectedIntentHash,pending.requestId,
      () => { options.beforePublish?.(); attempt.assertLogCurrent(); });
    return created;
  } catch (cause) { if (created === null && (cause instanceof KeyProviderError || cause instanceof KeyRevokedError)) throw cause;
    throw new AuditBinderExecutionError("approved-export", created === null ? null : { outFile: created.outFile, sha256: created.sha256 }, consumed, removed, cause); }
  } catch (cause) { if (cause instanceof ShareRefusal || cause instanceof AuditSelectionError || cause instanceof AuditBinderPublicationError || cause instanceof AuditBinderExecutionError || cause instanceof KeyProviderError || cause instanceof KeyRevokedError) throw cause;
    throw new AuditBinderPublicationError("api-prepare", [], [], cause); }

}

export function auditBindersForApi(workspace: string) {
  const inventory = binderInventory(workspace);
  try {
    const copy = loadBinderCache({ workspace, scopeType: "WORKSPACE", scopeId: "workspace" });
    return { ...inventory, cache: { workspace: copy, status: copy ? "VERIFIED" as const : "MISSING" as const } };
  } catch (error) {
    if (!(error instanceof UnverifiedRecordError) || error.code !== "BINDER_UNVERIFIED") throw error;
    return { ...inventory, cache: { workspace: null, status: "HELD" as const } };
  }
}

/**
 * Studio's binder verify (P0-20): the route confines `file` to the binder exports directory by path, and only bytes
 * read under that directory's real path are verified (P0-55). A file reached through a link, or not a regular file,
 * reads as the same generic UNREADABLE as a missing one. A request never names a public key.
 */
type VerificationResponse = ReturnType<typeof auditBinderVerifyFile> & {
  ownKey?: boolean; keyNotice?: string; code?: string; parts?: string[]; types?: string[]; error?: string
};
export function auditBinderVerifyForApi(params: { file: string; workspace: string; trust: TrustContext }): VerificationResponse {
  const file = resolve(params.file);
  const bytes = readExportedBinderBytes(params.workspace, file);
  if (bytes === null) return { ...unreadableAuditResult(file, params.trust), ownKey:false };
  const result = auditBinderVerifyFile({ file, bytes, workspace:params.workspace, trust:params.trust });
  const seal = result.report.issuerAdmission.signatures.find(item => item.signature === "binder.sig");
  let ownKey = false;
  if (result.report.integrity.status === "pass" && seal?.keyId) {
    try {
      ownKey = workspaceSelfTrust(params.workspace).explicitPins.some(pin =>
        pin.keyId === seal.keyId && pin.purposes.includes("artifact-seal"));
    } catch { /* A missing key history cannot establish ownership. */ }
  }
  return { ...result, ownKey,
    ...(ownKey && seal?.status === "not-pinned" ? { keyNotice: "This workspace sealed the file. The key is absent from your trusted list." } : {}),
    ...("privateText" in result ? result.privateText : {}) };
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
