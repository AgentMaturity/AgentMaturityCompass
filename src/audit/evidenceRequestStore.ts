import { randomUUID } from "node:crypto";
import { readdirSync, renameSync } from "node:fs";
import { appendTransparencyEntry } from "../transparency/logChain.js";
import { ensureDir, pathExists, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { captureOrgFiles, orgPairBytes, assertOrgPairsCurrent } from "../org/preparedOrgPairs.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { childPath, safeIdSchema } from "../utils/pathSafety.js";
import { controlMapDigest } from "./evidenceReview.js";
import { AuditSelectionError } from "./auditSelection.js";
import { signFileWithAuditor } from "../org/orgSigner.js";
import { auditRequestsClosedDir, auditRequestsOpenDir, ensureAuditDirs } from "./auditPolicyStore.js";
import { evidenceRequestSchema, type EvidenceRequest } from "./evidenceRequestSchema.js";

function openRequestPath(workspace: string, requestId: string): string {
  return childPath(auditRequestsOpenDir(workspace), "the evidence requests folder", `${requestId}.json`);
}

function closedRequestPath(workspace: string, requestId: string): string {
  return childPath(auditRequestsClosedDir(workspace), "the evidence requests folder", `${requestId}.json`);
}

export function createEvidenceRequest(params: {
  workspace: string;
  scopeType: "WORKSPACE" | "NODE" | "AGENT";
  scopeId: string;
  requestedItems: EvidenceRequest["requestedItems"];
  requesterUserIdHash: string;
  expectedMapSha256?: string;
}): {
  request: EvidenceRequest;
  path: string;
  sigPath: string;
} {
  ensureAuditDirs(params.workspace);
  const request = evidenceRequestSchema.parse({
    v: 1,
    requestId: `req_${randomUUID().replace(/-/g, "")}`,
    createdTs: Date.now(),
    scope: {
      type: params.scopeType,
      id: params.scopeId
    },
    requestedItems: params.requestedItems,
    controlMapSha256: controlMapDigest(params.workspace, params.requestedItems, params.expectedMapSha256),
    status: "OPEN",
    requesterUserIdHash: params.requesterUserIdHash
  });
  const path = openRequestPath(params.workspace, request.requestId);
  writeFileAtomic(path, JSON.stringify(request, null, 2), 0o600);
  const sigPath = signFileWithAuditor(params.workspace, path);
  appendTransparencyEntry({
    workspace: params.workspace,
    type: "AUDIT_EVIDENCE_REQUEST_CREATED",
    agentId: "workspace",
    artifact: {
      kind: "approval",
      id: request.requestId,
      sha256: sha256Hex(Buffer.from(JSON.stringify(request), "utf8"))
    }
  });
  return {
    request,
    path,
    sigPath
  };
}

/** Verify the bytes that drive the review, including the request identity. A
 * partial move between the open and closed folders cannot select a winner. */
export function captureVerifiedEvidenceRequest(workspace: string, requestId: string) {
  try {
    safeIdSchema.parse(requestId);
    const open = openRequestPath(workspace, requestId), closed = closedRequestPath(workspace, requestId);
    const before = captureOrgFiles([open, open + ".sig", closed, closed + ".sig"], workspace);
    const [path, other] = orgPairBytes(before, open) !== null ? [open, closed] as const : [closed, open] as const;
    const bytes = orgPairBytes(before, path), signature = orgPairBytes(before, path + ".sig");
    if (!bytes || !signature || orgPairBytes(before, other) || orgPairBytes(before, other + ".sig")
      || !verifyAuditorSignatureBytes(workspace, "BUNDLE", bytes, signature).valid) throw new Error();
    const request = evidenceRequestSchema.parse(JSON.parse(bytes.toString("utf8")) as unknown);
    if (request.requestId !== requestId || (path === open) !== (request.status === "OPEN" || request.status === "APPROVED"))
      throw new Error();
    const assertCurrent = () => assertOrgPairsCurrent(before);
    assertCurrent();
    return { request, assertCurrent, paths: before.members.map(row => row.path) };
  } catch {
    throw new AuditSelectionError("AMC could not verify the signed evidence request. Check the original and its signature before reviewing it.", 409);
  }
}

type HeldRequest = { requestId: string; status: "HELD"; requesterUserIdHash: null };

export function listEvidenceRequests(workspace: string): (EvidenceRequest | HeldRequest)[] {
  const ids = new Set<string>();
  for (const dir of [auditRequestsOpenDir(workspace), auditRequestsClosedDir(workspace)]) {
    if (!pathExists(dir)) continue;
    for (const name of readdirSync(dir)) {
      const match = /^(.+)\.json(?:\.sig)?$/.exec(name);
      if (match && safeIdSchema.safeParse(match[1]).success) ids.add(match[1]!);
    }
  }
  const rows = [...ids].map((requestId): EvidenceRequest | HeldRequest => {
    try { return loadEvidenceRequest(workspace, requestId); }
    catch (error) {
      if (!(error instanceof AuditSelectionError)) throw error;
      return { requestId, status: "HELD", requesterUserIdHash: null };
    }
  });
  return rows.sort((a, b) => a.status === "HELD" ? b.status === "HELD" ? 0 : -1 : b.status === "HELD" ? 1 : b.createdTs - a.createdTs);
}

export function loadEvidenceRequest(workspace: string, requestId: string): EvidenceRequest {
  return captureVerifiedEvidenceRequest(workspace, requestId).request;
}

export function updateEvidenceRequest(params: {
  workspace: string;
  request: EvidenceRequest;
}): {
  path: string;
  sigPath: string;
} {
  ensureAuditDirs(params.workspace);
  const next = evidenceRequestSchema.parse(params.request);
  const isClosed = next.status === "REJECTED" || next.status === "FULFILLED";
  const path = isClosed
    ? closedRequestPath(params.workspace, next.requestId)
    : openRequestPath(params.workspace, next.requestId);
  writeFileAtomic(path, JSON.stringify(next, null, 2), 0o600);
  const sigPath = signFileWithAuditor(params.workspace, path);

  if (isClosed) {
    const openPath = openRequestPath(params.workspace, next.requestId);
    if (pathExists(openPath) && openPath !== path) {
      renameSync(openPath, path);
      const movedSig = `${openPath}.sig`;
      if (pathExists(movedSig)) {
        renameSync(movedSig, `${path}.sig`);
      }
      writeFileAtomic(path, JSON.stringify(next, null, 2), 0o600);
      signFileWithAuditor(params.workspace, path);
    }
  }

  const eventType =
    next.status === "APPROVED"
      ? "AUDIT_EVIDENCE_REQUEST_APPROVED"
      : next.status === "REJECTED"
        ? "AUDIT_EVIDENCE_REQUEST_REJECTED"
        : next.status === "FULFILLED"
          ? "AUDIT_EVIDENCE_REQUEST_FULFILLED"
          : "AUDIT_EVIDENCE_REQUEST_CREATED";
  appendTransparencyEntry({
    workspace: params.workspace,
    type: eventType,
    agentId: "workspace",
    artifact: {
      kind: "approval",
      id: next.requestId,
      sha256: sha256Hex(Buffer.from(JSON.stringify(next), "utf8"))
    }
  });

  return {
    path,
    sigPath
  };
}

export { createEvidenceRequestAsync, rejectEvidenceRequestAsync } from "./evidenceRequestPublication.js";
