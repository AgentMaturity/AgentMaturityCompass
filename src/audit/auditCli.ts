import type { AuditPublicationOptions } from "./binderPublication.js";
import { captureOrgFiles, orgPairBytes, assertOrgPairsCurrent } from "../org/preparedOrgPairs.js";
import { auditPolicyPath } from "./auditPolicyStore.js";
import { auditMapActivePath } from "./auditMapStore.js";
import { physicalPathWithMissingSuffix, safeIdSchema } from "../utils/pathSafety.js";
import { assertOwnerMode } from "../mode/mode.js";
import { readStatedSessionActor } from "../setup/nativeApprovalIdentity.js";
import type { UserRole } from "../auth/roles.js";
import { isApprovalInitiator } from "../approvals/approvalQuorum.js";
import { approvalRuleForAction, loadApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import { loadEvidenceRequest } from "./evidenceRequestStore.js";
import { resolve } from "node:path";
import YAML from "yaml";
import { readUtf8 } from "../utils/fs.js";
import type { TrustContext } from "../trust/trustContext.js";
import { exportEnterpriseAudit, type EnterpriseAuditExportFormat } from "./enterpriseAuditExport.js";
import {
  auditBinderCreateForApi,
  auditBinderExportExecuteForApi,
  auditBinderExportForApi,
  auditBinderExportRequestForApi,
  auditBinderVerifyFile,
  auditBindersForApi,
  auditInitForApi, auditInitForApiAsync,
  auditMapApplyForApi, auditMapApplyForApiAsync,
  auditMapListForApi, auditMapListForApiAsync,
  auditMapShowForApi, auditMapShowForApiAsync,
  auditMapVerifyForApi,
  auditPolicyApplyForApi, auditPolicyApplyForApiAsync,
  auditPolicyForApi, auditPolicyForApiAsync,
  auditRequestApproveForApi,
  auditRequestCreateForApiAsync,
  auditRequestFulfillForApi,
  auditRequestListForApi,
  auditRequestRejectForApi, auditRequestRejectForApiAsync,
  auditSchedulerEnableForApi, auditSchedulerEnableForApiAsync,
  auditSchedulerRunNowForApi,
  auditSchedulerStatusForApi
} from "./auditApi.js";
import { verifyAuditWorkspace } from "./binderVerifier.js";

/** Reuse the registered operations owner gate; commandPath is error context only, never an authority choice. */
export function assertAuditCliOwnerMode(workspace: string, commandPath: string): void {
  try { assertOwnerMode(workspace, "ops init"); }
  catch (cause) {
    if (!(cause instanceof Error) || cause.message !== "Command 'ops init' is blocked in agent mode. Switch to owner mode with: amc mode owner") throw cause;
    throw new Error(`Command '${commandPath}' is blocked in agent mode. Switch to owner mode with: amc mode owner`, { cause });
  }
}

/**
 * The signed-in user behind an audit request command. A typed name only restates who that user is, because the requester
 * and the approver decide who may approve the request; the role is the one the matching Studio route requires.
 */
function auditRequestSessionActor(workspace: string, input: { command: string; sessionTokenFile?: string; flag: string; typed?: string; role: UserRole }) {
  const actor = readStatedSessionActor(workspace, input);
  if (!actor.roles.includes(input.role)) throw new Error(`${input.command} requires the ${input.role} role`);
  return actor;
}

function parseJsonOrYaml(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return YAML.parse(raw) as unknown;
  }
}

function parseRequestedItems(items: string): string[] {
  return items
    .split(",")
    .map((row) => row.trim());
}

export function auditApplyPolicyCli(params: {
  workspace: string;
  file: string;
}) {
  return auditPolicyApplyForApi({
    workspace: params.workspace,
    policy: parseJsonOrYaml(readUtf8(resolve(params.file)))
  });
}

export function auditMapShowCli(params: {
  workspace: string;
  id?: "builtin" | "active";
}) {
  return auditMapShowForApi(params);
}

export function auditMapApplyCli(params: {
  workspace: string;
  file: string;
}) {
  return auditMapApplyForApi({
    workspace: params.workspace,
    map: parseJsonOrYaml(readUtf8(resolve(params.file)))
  });
}

export function auditMapVerifyCli(workspace: string) {
  return auditMapVerifyForApi(workspace);
}

export function auditBinderCreateCli(params: {
  workspace: string;
  scope: "workspace" | "node" | "agent";
  id?: string;
  outFile?: string;
  requestId?: string;
}, options: AuditPublicationOptions = {}) {
  if (params.outFile) {
    return auditBinderExportForApi({
      workspace: params.workspace,
      scopeType: params.scope.toUpperCase(),
      scopeId: params.id,
      outFile: params.outFile,
      requestId: params.requestId
    }, {...options,terminal:true});
  }
  return auditBinderCreateForApi({
    workspace: params.workspace,
    scopeType: params.scope.toUpperCase(),
    scopeId: params.id,
    requestId: params.requestId
  }, options);
}

export function auditBinderExportRequestCli(params: {
  workspace: string;
  agentId: string;
  scope: "workspace" | "node" | "agent";
  id?: string;
  outFile?: string;
  requestId?: string;
  sessionTokenFile?: string;
}) {
  const actor = auditRequestSessionActor(params.workspace, { command: "audit binder export-request",
    sessionTokenFile: params.sessionTokenFile, flag: "--actor", role: "OWNER" });
  return auditBinderExportRequestForApi({
    workspace: params.workspace,
    initiator: actor.username,
    agentId: params.agentId,
    scopeType: params.scope.toUpperCase(),
    scopeId: params.id,
    outFile: params.outFile,
    requestId: params.requestId
  });
}

export function auditBinderExportExecuteCli(params: {
  workspace: string;
  approvalRequestId: string;
  sessionTokenFile?: string;
}, options: AuditPublicationOptions = {}) {
  const { workspace, approvalRequestId, sessionTokenFile } = params;
  const owner = () => auditRequestSessionActor(workspace, { command: "audit binder export-execute", sessionTokenFile, flag: "--actor", role: "OWNER" });
  const actor = owner();
  const original = options.beforePublish;
  return auditBinderExportExecuteForApi({ workspace, approvalRequestId }, { ...options, beforePublish() {
    original?.();
    const current = owner();
    if (actor.userId !== current.userId || actor.username !== current.username) throw new Error("The owner changed during export.");
  } });
}

export function auditBinderVerifyCli(params: {
  workspace?: string;
  file: string;
  pubkeyPath?: string;
  trust: TrustContext;
}) {
  return auditBinderVerifyFile({
    workspace: params.workspace,
    file: params.file,
    publicKeyPath: params.pubkeyPath,
    trust: params.trust
  });
}

export function auditBindersCli(workspace: string) {
  return auditBindersForApi(workspace);
}

export function auditRequestListCli(workspace: string) {
  return auditRequestListForApi(workspace);
}

export function auditRequestApproveCli(params: {
  workspace: string;
  requestId: string;
  sessionTokenFile?: string;
  actor?: string;
  reason: string;
}) {
  assertAuditCliOwnerMode(params.workspace, "audit request approve");
  const actor = auditRequestSessionActor(params.workspace, { command: "audit request approve", sessionTokenFile: params.sessionTokenFile,
    flag: "--actor", typed: params.actor, role: "OWNER" });
  // Refuse the requester here, before the engine signs an approval request it would then refuse this decision on.
  const request = loadEvidenceRequest(params.workspace, safeIdSchema.parse(params.requestId));
  if (request.status === "OPEN" && isApprovalInitiator({ initiator: `sha256-16:${request.requesterUserIdHash}` }, actor)
    && approvalRuleForAction(loadApprovalPolicy(params.workspace), "SECURITY").requireDistinctUsers) {
    throw new Error("initiator cannot approve their own request; this action class requires a different approver (approval policy requireDistinctUsers)");
  }
  return auditRequestApproveForApi({
    workspace: params.workspace,
    requestId: params.requestId,
    actorUserId: actor.userId,
    actorUsername: actor.username,
    actorRoles: actor.roles,
    reason: params.reason,
    actorAuthentication: "authenticated"
  });
}

/** What `audit request approve` did: an existing approval flow records no decision, so the output says so. */
export function auditRequestApproveSummary(out: { created: boolean; approvalRequestId: string }): string {
  const head = out.created ? "Evidence request approval flow started; your approval is recorded"
    : "An approval flow already exists for this request; no decision was recorded. If it is still pending, approve it with: amc approvals approve";
  return `${head}\napprovalRequestId: ${out.approvalRequestId}`;
}

export function auditRequestRejectCli(params: {
  workspace: string;
  requestId: string;
}) {
  return auditRequestRejectForApi(params);
}

export function auditRequestFulfillCli(params: {
  workspace: string;
  requestId: string;
  outFile?: string;
}, options: AuditPublicationOptions = {}) {
  return auditRequestFulfillForApi(params, options);
}

export function auditSchedulerStatusCli(workspace: string) {
  return auditSchedulerStatusForApi(workspace);
}

export function auditSchedulerRunNowCli(params: {
  workspace: string;
  scope?: "workspace" | "node" | "agent";
  id?: string;
}, options: AuditPublicationOptions = {}) {
  return auditSchedulerRunNowForApi({
    workspace: params.workspace,
    scopeType: params.scope?.toUpperCase(),
    scopeId: params.id
  }, options);
}

export function auditSchedulerEnableCli(params: {
  workspace: string;
  enabled: boolean;
}) {
  return auditSchedulerEnableForApi(params);
}

export function auditVerifyWorkspaceCli(workspace: string) {
  return verifyAuditWorkspace({
    workspace
  });
}

export function auditEnterpriseExportCli(params: {
  workspace: string;
  format: EnterpriseAuditExportFormat;
  output: string;
  limit?: number;
}) {
  return exportEnterpriseAudit(params);
}

export async function auditSchedulerEnableCliAsync(params: Parameters<typeof auditSchedulerEnableCli>[0], options: AuditPublicationOptions = {}) {
  return auditSchedulerEnableForApiAsync(params, options);
}

export async function auditInitCliAsync(workspace: string) {
  const beforePublish = () => assertAuditCliOwnerMode(workspace, "audit init"); beforePublish();
  return auditInitForApiAsync(workspace, { beforePublish });
}
export async function auditVerifyPolicyCliAsync(workspace: string) { return (await auditPolicyForApiAsync(workspace)).signature; }
export async function auditPrintPolicyCliAsync(workspace: string) { return (await auditPolicyForApiAsync(workspace)).policy; }
export async function auditMapListCliAsync(workspace: string) { return auditMapListForApiAsync(workspace); }
export async function auditMapShowCliAsync(params: Parameters<typeof auditMapShowCli>[0]) { return auditMapShowForApiAsync({ ...params }); }
export async function auditApplyPolicyCliAsync(params: Parameters<typeof auditApplyPolicyCli>[0]) {
  const input = { ...params }; assertAuditCliOwnerMode(input.workspace, "audit policy apply");
  const file = resolve(input.file), before = captureOrgFiles([file]), bytes = orgPairBytes(before, file), sameTarget = [auditPolicyPath(input.workspace), `${auditPolicyPath(input.workspace)}.sig`].some(path => physicalPathWithMissingSuffix(path) === physicalPathWithMissingSuffix(file));
  if (bytes === null) throw new Error("audit policy input file is missing");
  const policy = parseJsonOrYaml(bytes.toString("utf8")), beforePublish = () => { assertAuditCliOwnerMode(input.workspace, "audit policy apply"); if (!sameTarget) assertOrgPairsCurrent(before); };
  beforePublish(); return auditPolicyApplyForApiAsync({ workspace: input.workspace, policy }, { beforePublish, assertPreparationInputsCurrent() { assertOrgPairsCurrent(before); } });
}
export async function auditMapApplyCliAsync(params: Parameters<typeof auditMapApplyCli>[0]) {
  const input = { ...params }; assertAuditCliOwnerMode(input.workspace, "audit map apply");
  const file = resolve(input.file), before = captureOrgFiles([file]), bytes = orgPairBytes(before, file), sameTarget = [auditMapActivePath(input.workspace), `${auditMapActivePath(input.workspace)}.sig`].some(path => physicalPathWithMissingSuffix(path) === physicalPathWithMissingSuffix(file));
  if (bytes === null) throw new Error("audit map input file is missing");
  const map = parseJsonOrYaml(bytes.toString("utf8")), beforePublish = () => { assertAuditCliOwnerMode(input.workspace, "audit map apply"); if (!sameTarget) assertOrgPairsCurrent(before); };
  beforePublish(); return auditMapApplyForApiAsync({ workspace: input.workspace, map }, { beforePublish, assertPreparationInputsCurrent() { assertOrgPairsCurrent(before); } });
}

export async function auditRequestCreateCliAsync(params: { workspace: string; scope: "workspace" | "node" | "agent"; id?: string; items: string;
  sessionTokenFile?: string; requester?: string }, options: AuditPublicationOptions = {}) {
  const input = { ...params, workspace: resolve(params.workspace) };
  const actor = auditRequestSessionActor(input.workspace, { command: "audit request create", sessionTokenFile: input.sessionTokenFile,
    flag: "--requester", typed: input.requester, role: "AUDITOR" });
  // Keyed by username, as Studio create keys it: every approval path records the real username, so the initiator check matches on each.
  return auditRequestCreateForApiAsync({ workspace: input.workspace, scopeType: input.scope.toUpperCase(), scopeId: input.id,
    requestedItems: parseRequestedItems(input.items), requesterUserId: actor.username }, { ...options });
}
export function auditRequestRejectCliAsync(params: Parameters<typeof auditRequestRejectCli>[0], options: AuditPublicationOptions = {}) {
  const requestId = safeIdSchema.parse(params.requestId), input = { ...params, requestId, workspace: resolve(params.workspace) }, caller = options.beforePublish;
  if (process.env.AMC_NO_SIGN === "1") throw new Error("no-sign mode does not authorize policy signing");
  const beforePublish = () => { if (process.env.AMC_NO_SIGN === "1") throw new Error("no-sign mode does not authorize policy signing"); caller?.(); if (process.env.AMC_NO_SIGN === "1") throw new Error("no-sign mode does not authorize policy signing"); assertAuditCliOwnerMode(input.workspace, "audit request reject"); };
  beforePublish(); return auditRequestRejectForApiAsync(input, { ...options, beforePublish });
}
