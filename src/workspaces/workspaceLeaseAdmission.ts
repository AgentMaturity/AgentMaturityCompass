import { createPreAuthAuditLimiter } from "../gateway/preAuthAudit.js";
import { matchBridgeRoute } from "../bridge/bridgeModelRouter.js";
import { appendLeaseAudit, recordRefusedLease, signedLeasePayload } from "../leases/leaseRefusalAudit.js";
import { readLeaseToken, verifyLeaseToken, type VerifyLeaseOptions } from "../leases/leaseVerifier.js";
import { readRevokedLeaseIds } from "../leases/leaseStore.js";
import { normalizeWorkspaceId } from "./workspaceId.js";
import type { WorkspaceManager } from "./workspaceManager.js";

export interface LeaseAdmission {
  ok: boolean;
  error?: string;
  status: number;
}

const MISMATCH: LeaseAdmission = { ok: false, error: "lease workspace mismatch", status: 403 };
// One answer for every lease the named workspace did not sign, whether or not that workspace exists.
const UNSIGNED: LeaseAdmission = { ok: false, error: "signature verification failed", status: 401 };

function workspaceFromLeaseToken(token: string): string | null {
  try {
    const [payloadPart] = token.split(".");
    if (!payloadPart) {
      return null;
    }
    const normalized = payloadPart.replace(/-/g, "+").replace(/_/g, "/");
    const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
    const bytes = Buffer.from(`${normalized}${pad}`, "base64");
    const payload = JSON.parse(bytes.toString("utf8")) as { workspaceId?: unknown };
    if (typeof payload.workspaceId !== "string") {
      return null;
    }
    return normalizeWorkspaceId(payload.workspaceId);
  } catch {
    return null;
  }
}

interface HostRequest {
  method: string | undefined;
  workspacePath: string;
  search?: string;
  contentType?: string;
  contentEncoding?: string;
}

// The host authenticates the route before proxying the body. The inner Bridge
// checks the exact model and lease again. Generic workspace access stays denied.
function bridgeUse(request?: HostRequest): Pick<VerifyLeaseOptions, "requiredScope" | "requestMethod" | "routePath" | "textRequest"> {
  if (request?.method !== "POST") return {};
  const { workspacePath } = request;
  if (workspacePath === "/bridge/evidence" || workspacePath === "/bridge/telemetry") {
    return { requiredScope: "bridge:report", requestMethod: request.method };
  }
  const match = matchBridgeRoute(workspacePath);
  return match ? {
    requiredScope: "gateway:llm", requestMethod: request.method, routePath: match.gatewayPath,
    textRequest: { target: match.gatewayPath + (request.search ?? ""), contentType: request.contentType,
      contentEncoding: request.contentEncoding }
  } : {};
}

function verifyWorkspaceLeaseToken(
  manager: WorkspaceManager,
  workspaceId: string,
  leaseToken: string,
  pathname: string,
  request?: HostRequest
): LeaseAdmission {
  const read = readLeaseToken(leaseToken);
  if (typeof read === "string") return { ok: false, error: read, status: 401 }; // said from the token alone
  let workspace: string;
  let verification: { ok: boolean; error?: string };
  try {
    workspace = manager.existingWorkspaceDir(workspaceId);
    const revocations = readRevokedLeaseIds(workspace);
    verification = revocations.ok
      ? verifyLeaseToken({ workspace, token: leaseToken, expectedWorkspaceId: workspaceId, ...bridgeUse(request), revokedLeaseIds: revocations.ids })
      : { ok: false, error: `lease revocation signature invalid: ${revocations.reason}` };
  } catch {
    return UNSIGNED; // no such workspace, or its keys cannot be read
  }
  if (verification.ok) return { ok: true, status: 200 };
  if (signedLeasePayload(workspace, leaseToken) === null) return UNSIGNED;
  const error = verification.error ?? "lease verification failed";
  recordRefusedLease({ workspace, source: "host-router", token: leaseToken, reason: error, path: pathname });
  const status = error.includes("scope denied") ||
    error.includes("route denied") ||
    error.includes("model denied") ||
    error.includes("agent mismatch") ||
    error.includes("workspace mismatch")
    ? 403
    : 401;
  return { ok: false, error, status };
}

function appendOverrideAudit(manager: WorkspaceManager, urlWorkspaceId: string, claimWorkspaceId: string, pathname: string): void {
  let workspace: string;
  try {
    workspace = manager.existingWorkspaceDir(urlWorkspaceId);
  } catch {
    return; // no such workspace, so no ledger to write to
  }
  appendLeaseAudit(workspace, "host-router", null, {
    auditType: "SUSPICIOUS_WORKSPACE_OVERRIDE_ATTEMPT",
    severity: "HIGH",
    leaseWorkspaceId: claimWorkspaceId,
    requestedWorkspaceId: urlWorkspaceId,
    path: pathname
  });
}

/**
 * Admits a lease for a `/w/<workspace>/` request. A lease that names another workspace is always refused with the same
 * answer; it is recorded in the requested workspace's signed ledger only when it verifies under the workspace it names,
 * so a caller with no credential cannot write rows. Unverified attempts go to the process log at a bounded rate. A
 * lease that the workspace it names signed and refuses (ended, revoked, outside its limits) is a row in that workspace.
 */
export function createWorkspaceLeaseAdmission(
  manager: WorkspaceManager
): (urlWorkspaceId: string, leaseToken: string, pathname: string, clientIp: string, request?: HostRequest) => LeaseAdmission {
  const logLimiter = createPreAuthAuditLimiter({
    appendSummary: (row) => console.error(`host router: ${row.suppressed} further unverified lease workspace mismatches suppressed from ${row.clientIp}`)
  });
  return (urlWorkspaceId, leaseToken, pathname, clientIp, request) => {
    const claimWorkspaceId = workspaceFromLeaseToken(leaseToken);
    if (!claimWorkspaceId || claimWorkspaceId === urlWorkspaceId) {
      return verifyWorkspaceLeaseToken(manager, urlWorkspaceId, leaseToken, pathname, request);
    }
    if (verifyWorkspaceLeaseToken(manager, claimWorkspaceId, leaseToken, pathname, request).ok) {
      appendOverrideAudit(manager, urlWorkspaceId, claimWorkspaceId, pathname);
    } else if (logLimiter.shouldAudit(clientIp, "LEASE_INVALID_OR_MISSING")) {
      console.error(`host router: unverified lease naming workspace ${claimWorkspaceId} refused on workspace ${urlWorkspaceId} from ${clientIp}`);
    }
    return MISMATCH;
  };
}
