import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { leaseRunIdentity, type LeaseRunIdentity } from "./leaseRunIdentity.js";
import { revokedLeaseIdSet } from "./leaseStore.js";
import { verifyLeaseToken } from "./leaseVerifier.js";

/** Attribute the opening lease only. The normal per-tool decision still checks the caller and current scope. */
export function nativeLeaseFields(workspace: string, agentId: string, token?: string): { runIdentity?: LeaseRunIdentity } {
  if (!token) return {};
  try {
    const verified = verifyLeaseToken({ workspace, token, expectedAgentId: agentId,
      expectedWorkspaceId: workspaceIdFromDirectory(workspace), requiredScope: "toolhub:execute",
      revokedLeaseIds: revokedLeaseIdSet(workspace) });
    if (verified.ok && verified.payload) return { runIdentity: leaseRunIdentity(workspace, verified.payload, null) };
  } catch {
    // An unavailable revocation store cannot establish an identity.
  }
  return {};
}
