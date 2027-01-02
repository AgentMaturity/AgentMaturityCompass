import { z } from "zod";
import { activeUserRecord } from "../auth/authApi.js";
import { getPublicKeyHistory } from "../crypto/keys.js";
import { issueSessionLease } from "../leases/delegatedLease.js";
import { revokedLeaseIdSet } from "../leases/leaseStore.js";
import { agentLeaseRevocationId, delegationChainRefusal, verifyLeaseToken } from "../leases/leaseVerifier.js";
import { regulatedLeaseProfile } from "../leases/regulatedProfile.js";
import { sha256Hex } from "../utils/hash.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { assertScheduleOwner, readSchedules, type Schedule } from "./scheduleStore.js";

const limitMs = 15 * 60_000;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
/** Retain only identifiers and expiry under the ledger signature. Neither the bearer nor its signature goes into the task. */
export const permitRecord = z.strictObject({ leaseId: z.string().regex(/^lease_[a-f0-9]{32}$/),
  issuedTs: z.number().int().nonnegative().safe(), expiresTs: z.number().int().positive().safe(), delegationChainDigest: digest,
  keys: digest });
export type PermitRecord = z.infer<typeof permitRecord>;

const route = (id: string) => `/api/v1/triggers/${id}`;
const workOrder = (id: string, configDigest: string) => `workflow:${id}:${configDigest}`;
const keySet = (workspace: string) => sha256Hex(JSON.stringify(getPublicKeyHistory(workspace, "lease")));
function unavailable(): never { throw new Error("The signed workflow or its dedicated event permission is unavailable."); }
function event(workspace: string, s: Schedule, alreadySent = false) {
  assertScheduleOwner(workspace);
  const d = s.dispatch;
  if ((!s.enabled && !alreadySent) || d?.kind !== "event" || d.expiresTs <= Date.now()) return unavailable();
  const owner = activeUserRecord(workspace, d.ownerUserId);
  if (!owner?.roles.includes("OWNER") || owner.roles.includes("AGENT")) return unavailable();
  return d;
}

export function issueWorkflowPermit(workspace: string, id: string, configDigest: string) {
  const read = readSchedules(workspace);
  if (!read.ok || read.digest !== configDigest) return unavailable();
  const s = read.schedules.find(item => item.id === id);
  if (!s) return unavailable();
  const d = event(workspace, s);
  const ttlMs = Math.min(limitMs, regulatedLeaseProfile(workspace).maxLeaseTtlMs ?? limitMs);
  const issued = issueSessionLease({ workspace, workspaceId: workspaceIdFromDirectory(workspace),
    principalKey: `LOCAL_USER:${d.ownerUserId}`, agentId: s.runAs, ttlMs, notAfterTs: d.expiresTs,
    workOrderId: workOrder(s.id, configDigest), scopes: ["workflow:trigger"], routeAllowlist: [route(s.id)],
    executeActionClasses: [], modelAllowlist: [d.model ?? "stub"], maxRequestsPerMinute: 1,
    maxTokensPerMinute: d.maxTokens, maxCostUsdPerDay: null });
  const permit = verifyWorkflowPermit(workspace, s, configDigest, issued.token);
  return { token: issued.token, leaseId: permit.leaseId, expiresTs: permit.expiresTs, path: route(s.id) };
}

export function verifyWorkflowPermit(workspace: string, s: Schedule, configDigest: string, token: string): PermitRecord {
  const d = event(workspace, s), model = d.model ?? "stub", path = route(s.id);
  const verified = verifyLeaseToken({ workspace, token, revokedLeaseIds: revokedLeaseIdSet(workspace),
    expectedWorkspaceId: workspaceIdFromDirectory(workspace), expectedAgentId: s.runAs,
    requiredScope: "workflow:trigger", routePath: path, model });
  const p = verified.payload;
  if (!verified.ok || !p || p.v !== 2 || p.principal?.userId !== d.ownerUserId || p.workOrderId !== workOrder(s.id, configDigest) ||
    p.routeAllowlist.length !== 1 || p.routeAllowlist[0] !== path || p.modelAllowlist.length !== 1 || p.modelAllowlist[0] !== model ||
    p.executeActionClasses?.length !== 0 || p.maxRequestsPerMinute !== 1 || p.maxTokensPerMinute !== d.maxTokens ||
    p.ancestorLeaseIds || p.spiffeId !== null || p.claimKind || p.maxCostUsdPerDay !== null) return unavailable();
  const permit = permitRecord.parse({ leaseId: p.leaseId, issuedTs: p.issuedTs, expiresTs: p.expiresTs,
    delegationChainDigest: p.delegationChainDigest, keys: keySet(workspace) });
  assertWorkflowPermitCurrent(workspace, s, permit);
  return permit;
}

/** Called only for newly verified credentials or their previously admitted, authenticated queue binding. */
export function assertWorkflowPermitCurrent(workspace: string, s: Schedule, permit: PermitRecord, alreadySent = false) {
  const d = event(workspace, s, alreadySent), now = Date.now(), revoked = revokedLeaseIdSet(workspace), profile = regulatedLeaseProfile(workspace);
  if (!profile.verified || permit.issuedTs > now || permit.expiresTs <= now || permit.expiresTs > d.expiresTs ||
    permit.expiresTs - permit.issuedTs > Math.min(limitMs, profile.maxLeaseTtlMs ?? limitMs) ||
    permit.keys !== keySet(workspace) || revoked.has(permit.leaseId) || revoked.has(agentLeaseRevocationId(s.runAs)) ||
    delegationChainRefusal(workspace, { agentId: s.runAs, expiresTs: permit.expiresTs, spiffeId: null,
      delegationChainDigest: permit.delegationChainDigest }, revoked)) unavailable();
}
