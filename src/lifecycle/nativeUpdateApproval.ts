import { approvalRequestBindingDigest } from "../approvals/approvalChainStore.js";
import { createApprovalForIntentAsync } from "../approvals/approvalEngine.js";
import { NATIVE_UPDATE_APPROVAL_INTENT, NATIVE_UPDATE_APPROVAL_SCHEMA, NATIVE_UPDATE_APPROVAL_TOOL } from "../approvals/approvalSchemas.js";
import {
  assertVersionApprovalPerson, bindingMatches, currentBinding, nativeUpdateApprovalIntentSchema,
  revokeRecordedVersionGrant, MAX_APPROVAL_FILE_BYTES
} from "../approvals/nativeUpdateGrant.js";
import { readNativeUpdatePolicy } from "../approvals/nativeUpdatePolicyRecord.js";
import { withConfigSignaturePairLock } from "../config/configSignaturePair.js";
import { sessionPrincipal, type BoundApproval } from "../governor/boundRecords.js";
import { canonicalize } from "../utils/json.js";
import { agentVersionManifestSchema, manifestDigest, type AgentVersionManifest } from "../contracts/v1/agentVersionManifest.js";

export { nativeUpdateApprovals } from "../approvals/nativeUpdateGrant.js";

export async function requestNativeUpdateApproval(input: {
  workspace: string; manifest: AgentVersionManifest; sessionTokenFile: string;
  review?: { sessionId: string; observedAt: number; changedParts: readonly string[] | null; lastApprovedVersionDigest?: string | null; harnessDiff?: readonly string[] };
}): Promise<BoundApproval> {
  const { workspace, sessionTokenFile } = input;
  const owner = () => {
    assertVersionApprovalPerson(workspace, "Requesting a version approval");
    const actor = sessionPrincipal(workspace, sessionTokenFile);
    if (!actor.roles.includes("OWNER")) throw new Error("Sign in as an owner to request a version approval.");
    return actor.userId;
  };
  const initiator = owner();
  const manifest = agentVersionManifestSchema.parse(input.manifest);
  const versionDigest = manifestDigest(manifest);
  const policy = readNativeUpdatePolicy(workspace);
  if (policy.state === "invalid") throw new Error(policy.missing);
  // HP-37: a session that ran a preset `amc evolve propose` wrote gets the evolve review content digest bound here.
  const { bindEvolveReview } = await import("../evolve/evolveReview.js");
  const review = input.review === undefined ? null : bindEvolveReview(workspace, manifest, input.review);
  const intent = nativeUpdateApprovalIntentSchema.parse({
    schema: NATIVE_UPDATE_APPROVAL_SCHEMA, agentId: manifest.agentId, versionDigest,
    policy: currentBinding(policy), manifest, review
  });
  if (Buffer.byteLength(canonicalize(intent), "utf8") > MAX_APPROVAL_FILE_BYTES / 4) throw new Error("The version review is too large.");
  const created = await createApprovalForIntentAsync({
    workspace, agentId: manifest.agentId, intentId: `${NATIVE_UPDATE_APPROVAL_INTENT}${versionDigest.slice(7)}`,
    toolName: NATIVE_UPDATE_APPROVAL_TOOL, actionClass: "SECURITY", requestedMode: "EXECUTE", effectiveMode: "EXECUTE",
    riskTier: "critical", intentPayload: intent, initiator
  }, { beforePublish: () => {
    const current = readNativeUpdatePolicy(workspace);
    if (owner() !== initiator || (policy.state === "absent" ? current.state !== "absent" : !bindingMatches(current, intent.policy))) {
      throw new Error("The version requester or update policy changed while creating the request.");
    }
  } });
  const request = created.result.request;
  return { agentId: request.agentId, approvalRequestId: request.approvalRequestId, requestBindingDigest: approvalRequestBindingDigest(request) };
}

export function revokeNativeUpdateApproval(input: { workspace: string; agentId: string; sessionTokenFile: string }): { revoked: boolean } {
  const { workspace, agentId, sessionTokenFile } = input;
  return withConfigSignaturePairLock(workspace, () => {
    assertVersionApprovalPerson(workspace, "Revoking a version approval");
    const actor = sessionPrincipal(workspace, sessionTokenFile);
    if (!actor.roles.includes("OWNER")) throw new Error("Sign in as an owner to revoke a version approval.");
    return revokeRecordedVersionGrant(workspace, agentId, actor.userId);
  });
}
