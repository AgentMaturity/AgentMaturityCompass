import { SELECTED_REPORT_EXPORT } from "./disclosureTools.js";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { assertOrgPairsCurrent, captureOrgFiles, orgPairBytes } from "../org/preparedOrgPairs.js";
import { isApprovalInitiator } from "../approvals/approvalQuorum.js";
import { inCheckPass } from "../utils/checkPass.js";
import { safeIdSchema } from "../utils/pathSafety.js";
import { captureAuditOutputAliases } from "./binderOutputAliases.js";
import type { AuditPublicationOptions } from "./binderPublication.js";
import { rmSync } from "node:fs";
import { z } from "zod";
import {
  createApprovalForIntent,
  decideApprovalForIntent
} from "../approvals/approvalEngine.js";
import { assertRequestMap, evidenceIntent, requestDigest, reviewEvidence, type EvidenceReview } from "./evidenceReview.js";
import { AdminTokenApprovalRefusedError } from "../approvals/adminTokenApproval.js";
import { ensureDir, pathExists, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { type UserRole } from "../auth/roles.js";
import {
  createEvidenceRequest, createEvidenceRequestAsync,
  listEvidenceRequests,
  captureVerifiedEvidenceRequest, loadEvidenceRequest,
  updateEvidenceRequest, rejectEvidenceRequestAsync
} from "./evidenceRequestStore.js";
import { AuditSelectionError, parseAuditInput, requestedItems } from "./auditSelection.js";
import { pendingApprovalSchema, type EvidenceRequest } from "./evidenceRequestSchema.js";

function pendingDir(workspace: string): string {
  return join(workspace, ".amc", "audit", "requests", "pending");
}

function pendingPath(workspace: string, requestId: string): string {
  return join(pendingDir(workspace), `${safeIdSchema.parse(requestId)}.approval.json`);
}

function savePendingApproval(workspace: string, pending: z.infer<typeof pendingApprovalSchema>): string {
  ensureDir(pendingDir(workspace));
  const path = pendingPath(workspace, pending.requestId);
  writeFileAtomic(path, JSON.stringify(pendingApprovalSchema.parse(pending), null, 2), 0o600);
  return path;
}

function loadPendingApproval(workspace: string, requestId: string): z.infer<typeof pendingApprovalSchema> {
  const path = pendingPath(workspace, requestId);
  if (!pathExists(path)) {
    throw new Error(`pending approval not found for request ${requestId}`);
  }
  const snapshot = captureOrgFiles([path], workspace);
  const bytes = orgPairBytes(snapshot, path);
  if (!bytes) throw new Error("Pending evidence approval is missing");
  const pending = pendingApprovalSchema.parse(JSON.parse(bytes.toString("utf8")) as unknown);
  if (requestId !== pending.requestId) throw new Error("Pending evidence approval belongs to another request");
  assertOrgPairsCurrent(snapshot);
  return pending;
}

function removePendingApproval(workspace: string, requestId: string): void {
  const path = pendingPath(workspace, requestId);
  if (pathExists(path)) {
    rmSync(path, { force: true });
  }
}



const toRequestedItems = (input: unknown) => parseAuditInput(requestedItems, input);

export function createAuditEvidenceRequest(params: {
  workspace: string;
  scopeType: "WORKSPACE" | "NODE" | "AGENT";
  scopeId: string;
  requestedItems: Array<string | EvidenceRequest["requestedItems"][number]>;
  requesterUserId: string;
  expectedMapSha256?: string;
}) {
  return createEvidenceRequest({
    workspace: params.workspace,
    scopeType: params.scopeType,
    scopeId: params.scopeType === "WORKSPACE" ? "workspace" : params.scopeId,
    requestedItems: toRequestedItems(params.requestedItems),
    expectedMapSha256: params.expectedMapSha256,
    requesterUserIdHash: sha256Hex(params.requesterUserId).slice(0, 16)
  });
}

export const listAuditEvidenceRequests = inCheckPass((workspace: string, user?: string) => {
  return listEvidenceRequests(workspace).map(request => {
    if (request.status === "HELD") {
      return { ...request, pendingApprovalRequestId: null, review: { state: "HELD" as const, canReview: false } };
    }
    const file = pendingPath(workspace, request.requestId);
    try {
      const pending = pathExists(file) ? loadPendingApproval(workspace, request.requestId) : null;
      const review = reviewEvidence(workspace, request, pending, user);
      return { ...request, pendingApprovalRequestId: review.state === "HELD" ? null : pending?.approvalRequestId ?? null, review };
    } catch {
      const review: EvidenceReview = { state: "HELD", requestSha256: requestDigest(request), canReview: false };
      return { ...request, pendingApprovalRequestId: null, review };
    }
  });
});

export function requestAuditEvidenceApproval(params: {
  workspace: string;
  requestId: string;
  agentId?: string;
  actorUserId: string;
  actorUsername: string;
  actorRoles: UserRole[];
  reason: string;
  /**
   * H-1: only an authenticated owner's decision is recorded; a self-asserted actor only raises the request. The Studio
   * admin token names no person, so it is refused before anything is filed.
   */
  actorAuthentication: "authenticated" | "self-asserted" | "admin-token";
  expectedEvidenceDigestSha256?: string;
}) {
  if (params.actorAuthentication === "admin-token") throw new AdminTokenApprovalRefusedError();
  const observed = captureVerifiedEvidenceRequest(params.workspace, params.requestId), request = observed.request;
  if (params.expectedEvidenceDigestSha256 !== undefined && requestDigest(request) !== params.expectedEvidenceDigestSha256)
    throw new AuditSelectionError("This request has changed. Reload the list and review it again.", 409);
  if (request.status !== "OPEN") {
    throw new Error(`request is not OPEN: ${request.status}`);
  }
  assertRequestMap(params.workspace, request);
  if (params.actorAuthentication !== "authenticated" || !params.actorRoles.includes("OWNER"))
    throw new AuditSelectionError("Sign in as an owner to start the review.", 409);
  const initiator = `sha256-16:${request.requesterUserIdHash}`;
  if (isApprovalInitiator({ initiator }, { userId: params.actorUserId, username: params.actorUsername }))
    throw new AuditSelectionError("The initiator cannot approve their own request. Ask another owner to review it.", 409);
  const existingPath = pendingPath(params.workspace, request.requestId);
  if (pathExists(existingPath)) {
    const existing = loadPendingApproval(params.workspace, request.requestId);
    if (reviewEvidence(params.workspace, request, existing).state === "HELD")
      throw new AuditSelectionError("Check the signed request and its approval before continuing.", 409);
    return {
      request,
      approvalRequestId: existing.approvalRequestId,
      intentId: existing.intentId,
      created: false
    };
  }

  const agentId = params.agentId?.trim() || "default";
  const intentId = `audit-request-${request.requestId}-${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  observed.assertCurrent();
  const created = createApprovalForIntent({
    workspace: params.workspace,
    // The auditor who filed the evidence request started it (P1-78); the request keeps them only as an id hash. The owner
    // filing this approval is its first approver, as the dual-control flow below records.
    initiator,
    quorumFloor: { requiredApprovals: 2, requireDistinctUsers: true },
    agentId,
    intentId,
    toolName: SELECTED_REPORT_EXPORT,
    actionClass: "SECURITY",
    requestedMode: "EXECUTE",
    effectiveMode: "EXECUTE",
    riskTier: "high",
    intentPayload: evidenceIntent(request),

    leaseConstraints: {
      scopes: [],
      routeAllowlist: [],
      modelAllowlist: []
    }
  });

  observed.assertCurrent();
  // Kept before the decision: the engine can still refuse it (a policy that asks for an electronic signature), and a
  // signed request that nothing points to could never be decided, while each retry would sign one more.
  savePendingApproval(params.workspace, {
    v: 1,
    requestId: request.requestId,
    approvalRequestId: created.approval.approvalRequestId,
    intentId,
    agentId,
    createdTs: Date.now()
  });
  // Record owner approval decision as the start of the dual-control flow.
  decideApprovalForIntent({
    workspace: params.workspace,
    agentId,
    approvalId: created.approval.approvalRequestId,
    decision: "APPROVED",
    mode: "EXECUTE",
    reason: params.reason || "audit evidence request approved by owner",
    userId: params.actorUserId,
    username: params.actorUsername,
    userRoles: params.actorRoles,
    reviewerAuthentication: "authenticated"
  });

  observed.assertCurrent();
  return {
    request,
    approvalRequestId: created.approval.approvalRequestId,
    intentId,
    created: true
  };
}

export function rejectAuditEvidenceRequest(params: {
  workspace: string;
  requestId: string;
}) {
  const request = loadEvidenceRequest(params.workspace, params.requestId);
  if (request.status === "FULFILLED") {
    throw new Error("fulfilled request cannot be rejected");
  }
  const next: EvidenceRequest = {
    ...request,
    status: "REJECTED"
  };
  updateEvidenceRequest({
    workspace: params.workspace,
    request: next
  });
  removePendingApproval(params.workspace, params.requestId);
  return next;
}

/** A completed request mutation can precede a refused or partial pending-file removal. */
class AuditEvidenceRequestExecutionError extends Error {
  readonly code = "AUDIT_REQUEST_EXECUTION_INCOMPLETE";
  constructor(readonly requestId: string, readonly completedRequest: Awaited<ReturnType<typeof rejectEvidenceRequestAsync>>["progress"],
    readonly pendingRemoveAttempted: boolean, readonly pendingRemoveReturned: boolean, readonly pendingRemoveAcknowledged: boolean, cause: unknown) {
    super("audit evidence request mutation completed but its pending-file continuation did not finish", { cause }); this.name = "AuditEvidenceRequestExecutionError";
  }
}
export async function createAuditEvidenceRequestAsync(params: Parameters<typeof createAuditEvidenceRequest>[0], options: AuditPublicationOptions = {}) {
  const input = structuredClone(params), workspace = resolve(input.workspace), caller = { ...options };
  const attempt = await createEvidenceRequestAsync({ workspace, scopeType: input.scopeType,
    scopeId: input.scopeType === "WORKSPACE" ? "workspace" : input.scopeId, requestedItems: toRequestedItems(input.requestedItems),
    expectedMapSha256: input.expectedMapSha256,
    requesterUserIdHash: sha256Hex(input.requesterUserId).slice(0, 16) }, caller);
  attempt.assertCurrent(); return { request: attempt.request, path: attempt.path, sigPath: attempt.sigPath };
}
export async function rejectAuditEvidenceRequestAsync(params: Parameters<typeof rejectAuditEvidenceRequest>[0], options: AuditPublicationOptions = {}) {
  const requestId = safeIdSchema.parse(params.requestId), workspace = resolve(params.workspace), caller = { ...options };
  const path = pendingPath(workspace, requestId), original = captureOrgFiles([path], workspace); let expected = original;
  const beforePublish = () => { caller.beforePublish?.(); assertOrgPairsCurrent(expected); };
  const originalOutputs = caller.assertOutputsSafe; let aliases: (() => void) | null = null, selectedPaths: string | null = null;
  const attempt = await rejectEvidenceRequestAsync({ workspace, requestId }, { ...caller, beforePublish,
    assertOutputsSafe(paths) { originalOutputs?.(paths); const key = JSON.stringify(paths);
      if (selectedPaths !== null && selectedPaths !== key) throw new Error("audit request output selection changed");
      if (aliases === null) { selectedPaths = key; aliases = captureAuditOutputAliases(paths, [path]); }
      aliases(); assertOrgPairsCurrent(expected); } });
  let pendingRemoveAttempted = false, pendingRemoveReturned = false, pendingRemoveAcknowledged = false;
  try {
    attempt.assertCurrent();
    if (orgPairBytes(original, path) !== null) {
      pendingRemoveAttempted = true; rmSync(path, { force: true }); pendingRemoveReturned = true;
      const absent = captureOrgFiles([path], workspace);
      if (orgPairBytes(absent, path) !== null) throw new Error("removed audit request pending file is not absent");
      expected = absent; pendingRemoveAcknowledged = true;
    }
    attempt.assertCurrent(); return attempt.request;
  } catch (cause) { throw new AuditEvidenceRequestExecutionError(requestId, attempt.progress, pendingRemoveAttempted, pendingRemoveReturned, pendingRemoveAcknowledged, cause); }
}
