import { createPreAuthAuditLimiter } from "../gateway/preAuthAudit.js";
import { matchBridgeRoute } from "../bridge/bridgeModelRouter.js";
import { verifyLeaseToken, type VerifyLeaseOptions } from "../leases/leaseVerifier.js";
import { readRevokedLeaseIds } from "../leases/leaseStore.js";
import { openLedger } from "../ledger/ledger.js";
import { sha256Hex } from "../utils/hash.js";
import { normalizeWorkspaceId } from "./workspaceId.js";
import type { WorkspaceManager } from "./workspaceManager.js";

export interface LeaseAdmission {
  ok: boolean;
  error?: string;
  status: number;
}

const MISMATCH: LeaseAdmission = { ok: false, error: "lease workspace mismatch", status: 403 };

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
  request?: HostRequest
): LeaseAdmission {
  try {
    const workspace = manager.existingWorkspaceDir(workspaceId);
    const revocations = readRevokedLeaseIds(workspace);
    if (!revocations.ok) {
      return {
        ok: false,
        error: `lease revocation signature invalid: ${revocations.reason}`,
        status: 401
      };
    }
    const revokedLeaseIds = revocations.ids;
    const verification = verifyLeaseToken({
      workspace: workspace,
      token: leaseToken,
      expectedWorkspaceId: workspaceId,
      ...bridgeUse(request), revokedLeaseIds
    });
    if (verification.ok) {
      return { ok: true, status: 200 };
    }
    const error = verification.error ?? "lease verification failed";
    const status = error.includes("scope denied") ||
      error.includes("route denied") ||
      error.includes("model denied") ||
      error.includes("agent mismatch") ||
      error.includes("workspace mismatch")
      ? 403
      : 401;
    return {
      ok: false,
      error,
      status
    };
  } catch (error) {
    return {
      ok: false,
      error: String(error),
      status: 401
    };
  }
}

function appendOverrideAudit(manager: WorkspaceManager, urlWorkspaceId: string, claimWorkspaceId: string, pathname: string): void {
  try {
    const workspace = manager.existingWorkspaceDir(urlWorkspaceId);
    const ledger = openLedger(workspace);
    try {
      const sessionId = `host-router-${Date.now()}`;
      const payload = JSON.stringify({
        auditType: "SUSPICIOUS_WORKSPACE_OVERRIDE_ATTEMPT",
        severity: "HIGH",
        leaseWorkspaceId: claimWorkspaceId,
        requestedWorkspaceId: urlWorkspaceId,
        path: pathname
      });
      ledger.startSession({
        sessionId,
        runtime: "unknown",
        binaryPath: "amc-host-router",
        binarySha256: sha256Hex("amc-host-router")
      });
      ledger.appendEvidenceWithReceipt({
        sessionId,
        runtime: "unknown",
        eventType: "audit",
        payload,
        inline: true,
        payloadExt: "json",
        meta: {
          auditType: "SUSPICIOUS_WORKSPACE_OVERRIDE_ATTEMPT",
          severity: "HIGH",
          leaseWorkspaceId: claimWorkspaceId,
          requestedWorkspaceId: urlWorkspaceId,
          trustTier: "OBSERVED"
        },
        receipt: {
          kind: "guard_check",
          agentId: "unknown",
          providerId: "host-router",
          model: null,
          bodySha256: sha256Hex(Buffer.from(payload, "utf8"))
        }
      });
      ledger.sealSession(sessionId);
    } finally {
      ledger.close();
    }
  } catch {
    // best effort audit logging
  }
}

/**
 * Admits a lease for a `/w/<workspace>/` request. A lease that names another workspace is always refused with the same
 * answer; it is recorded in the requested workspace's signed ledger only when it verifies under the workspace it names,
 * so a caller with no credential cannot write rows. Unverified attempts go to the process log at a bounded rate.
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
      return verifyWorkspaceLeaseToken(manager, urlWorkspaceId, leaseToken, request);
    }
    if (verifyWorkspaceLeaseToken(manager, claimWorkspaceId, leaseToken, request).ok) {
      appendOverrideAudit(manager, urlWorkspaceId, claimWorkspaceId, pathname);
    } else if (logLimiter.shouldAudit(clientIp, "LEASE_INVALID_OR_MISSING")) {
      console.error(`host router: unverified lease naming workspace ${claimWorkspaceId} refused on workspace ${urlWorkspaceId} from ${clientIp}`);
    }
    return MISMATCH;
  };
}
