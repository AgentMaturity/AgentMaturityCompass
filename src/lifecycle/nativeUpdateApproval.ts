import { relative, sep } from "node:path";
import { z } from "zod";
import {
  approvalConsumptionPaths, approvalRequestBindingDigest, assertVersionApprovalPerson, NATIVE_UPDATE_APPROVAL_INTENT,
  NATIVE_UPDATE_APPROVAL_TOOL, verifyArtifactBytes
} from "../approvals/approvalChainStore.js";
import { createApprovalForIntentAsync } from "../approvals/approvalEngine.js";
import { evaluateApprovalQuorum, isApprovalInitiator } from "../approvals/approvalQuorum.js";
import { approvalDecisionSchema, approvalRequestSchema, type ApprovalDecisionRecord, type ApprovalRequestRecord } from "../approvals/approvalSchemas.js";
import { withConfigSignaturePairLock } from "../config/configSignaturePair.js";
import { sessionPrincipal, type BoundApproval } from "../governor/boundRecords.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { appendNativeUpdateJournal, readNativeUpdateJournal, updateGrantStream } from "./nativeUpdateJournal.js";
import { readNativeUpdatePolicy, type NativeUpdatePolicy } from "./nativeUpdatePolicy.js";
import { listApprovalEvidenceFiles } from "./updateEvidenceFiles.js";
import { agentVersionManifestSchema, manifestDigest, type AgentVersionManifest } from "./versionManifest.js";

export const NATIVE_UPDATE_APPROVAL_SCHEMA = "amc.native-update-approval/v2";
const DECISION_FILE = /^apprdec_[a-f0-9]{32}\.json$/;
const MAX_APPROVAL_FILE_BYTES = 64 * 1024;

const policyBinding = z.strictObject({ sequence: z.number().int().positive(), policySha256: z.string().regex(/^[a-f0-9]{64}$/) });
type PolicyBinding = z.infer<typeof policyBinding>;

const reviewSchema = z.strictObject({
  sessionId: z.string().min(1).max(500),
  observedAt: z.number().int().nonnegative(),
  changedParts: z.array(z.string().min(1).max(500)).max(64).nullable(),
  lastApprovedVersionDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/).nullable().optional(),
  harnessDiff: z.array(z.string().min(1).max(500)).max(64).optional()
});
const intentSchema = z.strictObject({
  schema: z.literal(NATIVE_UPDATE_APPROVAL_SCHEMA),
  agentId: z.string().min(1),
  versionDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  manifest: z.lazy(() => agentVersionManifestSchema),
  policy: policyBinding.nullable(),
  review: reviewSchema.nullable()
});
type VersionIntent = z.infer<typeof intentSchema>;

const grantSchema = z.object({
  approvalId: z.string().regex(/^apprreq_[a-f0-9]{32}$/),
  requestDigestSha256: z.string().regex(/^[a-f0-9]{64}$/),
  approvedAt: z.number().int(),
  approvers: z.array(z.object({
    decisionId: z.string().regex(/^apprdec_[a-f0-9]{32}$/),
    userId: z.string().min(1),
    roles: approvalDecisionSchema.shape.roles,
    decisionTs: z.number().int()
  })).min(1),
  intent: intentSchema
});
const grantChange = z.object({
  schema: z.literal("amc.native-update-grant-change/v1"),
  change: z.enum(["grant", "revoke"]),
  actor: z.string().min(1).optional(),
  grant: grantSchema
}).refine(value => value.change !== "revoke" || value.actor !== undefined);
type Grant = z.infer<typeof grantSchema> & { versionDigest: string; manifest: AgentVersionManifest; sessionId: string | null };

function currentBinding(policy: NativeUpdatePolicy): PolicyBinding | null {
  return policy.state === "verified" ? { sequence: policy.sequence, policySha256: policy.policySha256 } : null;
}
function bindingMatches(policy: NativeUpdatePolicy, binding: PolicyBinding | null): boolean {
  return policy.state === "verified" && binding?.sequence === policy.sequence && binding?.policySha256 === policy.policySha256;
}
function verifyIntent(intent: VersionIntent, agentId: string): boolean {
  return intent.agentId === agentId && intent.manifest.agentId === agentId && intent.versionDigest === manifestDigest(intent.manifest);
}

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
  const intent = intentSchema.parse({
    schema: NATIVE_UPDATE_APPROVAL_SCHEMA, agentId: manifest.agentId, versionDigest,
    policy: currentBinding(policy), manifest, review: input.review ?? null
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

const relativeTo = (workspace: string, path: string): string => relative(workspace, path).split(sep).join("/");

function signedApprovalBytes(workspace: string, path: string): unknown {
  const bytes = readContainedOrNull(workspace, path, MAX_APPROVAL_FILE_BYTES);
  const sig = readContainedOrNull(workspace, `${path}.sig`, MAX_APPROVAL_FILE_BYTES);
  if (bytes === null || sig === null || !verifyArtifactBytes(workspace, bytes, sig).valid) {
    throw new Error("A version approval artifact failed signature verification.");
  }
  return JSON.parse(bytes.toString("utf8")) as unknown;
}

function signedDecisions(workspace: string, request: ApprovalRequestRecord, dir: string): ApprovalDecisionRecord[] {
  const root = relativeTo(workspace, dir);
  const files = listApprovalEvidenceFiles(workspace, root, 20_000);
  const names = new Set(files.map(name => name.endsWith(".sig") ? name.slice(0, -4) : name).filter(name => DECISION_FILE.test(name)));
  const decisions: ApprovalDecisionRecord[] = [];
  for (const name of names) {
    const row = approvalDecisionSchema.parse(signedApprovalBytes(workspace, `${root}/${name}`));
    if (row.agentId !== request.agentId || `${row.approvalDecisionId}.json` !== name) throw new Error("An approval decision names a different agent or file.");
    if (row.approvalRequestId === request.approvalRequestId) decisions.push(row);
  }
  return decisions;
}

function requestedVersion(request: ApprovalRequestRecord): VersionIntent | null {
  const parsed = intentSchema.safeParse(request.authorizationIntent);
  if (!parsed.success || request.initiator === undefined || request.toolName !== NATIVE_UPDATE_APPROVAL_TOOL
    || request.actionClass !== "SECURITY" || request.requestedMode !== "EXECUTE" || request.effectiveMode !== "EXECUTE"
    || (request.status !== "PENDING" && request.status !== "QUORUM_MET")
    || !verifyIntent(parsed.data, request.agentId) || request.boundHashes.intentHash !== sha256Hex(canonicalize(parsed.data))
    || request.intentId !== `${NATIVE_UPDATE_APPROVAL_INTENT}${parsed.data.versionDigest.slice(7)}`) return null;
  return parsed.data;
}

function verifiedApprovers(request: ApprovalRequestRecord, decisions: ApprovalDecisionRecord[], now: number) {
  const binding = approvalRequestBindingDigest(request);
  if (decisions.some(row => row.decision === "DENY" || row.requestDigestSha256 !== binding)) return [];
  const users = new Set<string>();
  const eligible = decisions.filter(row => row.decision === "APPROVE_EXECUTE" && row.authentication === "authenticated"
    && row.decisionTs >= request.createdTs && row.decisionTs <= now && row.decisionTs < request.expiresTs
    && !isApprovalInitiator(request, row) && row.roles.some(role => request.rolesAllowed.includes(role)))
    .sort((left, right) => left.decisionTs - right.decisionTs || left.approvalDecisionId.localeCompare(right.approvalDecisionId))
    .filter(row => !users.has(row.userId) && users.add(row.userId));
  const quorum = evaluateApprovalQuorum({ request, decisions: eligible, now });
  return quorum.status === "QUORUM_MET" ? eligible.slice(0, Math.max(1, quorum.required)) : [];
}

function latestGrantChange(workspace: string, agentId: string) {
  const head = readNativeUpdateJournal(workspace, updateGrantStream(agentId));
  if (head === null) return null;
  const change = grantChange.parse(head.meta);
  const { intent, approvedAt, approvers } = change.grant;
  if (intent.policy === null || !verifyIntent(intent, agentId) || approvedAt !== Math.max(...approvers.map(row => row.decisionTs))) {
    throw new Error("The signed version grant is inconsistent.");
  }
  return { ...change, sequence: head.sequence, grant: {
    ...change.grant, manifest: intent.manifest, versionDigest: intent.versionDigest, sessionId: intent.review?.sessionId ?? null
  } };
}

/** Called under the approval writer’s publication lock. Only the first completion of a request can publish a grant. */
export function recordNativeUpdateGrant(workspace: string, agentId: string, requestId: string, decisionId: string): void {
  const paths = approvalConsumptionPaths({ workspace, agentId, approvalRequestId: requestId });
  const requestFile = `${relativeTo(workspace, paths.requests)}/${requestId}.json`;
  const request = approvalRequestSchema.parse(signedApprovalBytes(workspace, requestFile));
  const intent = requestedVersion(request);
  const policy = readNativeUpdatePolicy(workspace);
  if (intent === null || request.agentId !== agentId || request.approvalRequestId !== requestId || !bindingMatches(policy, intent.policy)) return;
  const prior = latestGrantChange(workspace, agentId);
  if (prior?.grant.approvalId === requestId) return;
  const consumption = relativeTo(workspace, paths.consumption);
  if (readContainedOrNull(workspace, consumption, MAX_APPROVAL_FILE_BYTES) !== null
    || readContainedOrNull(workspace, `${consumption}.sig`, MAX_APPROVAL_FILE_BYTES) !== null) return;
  const now = Date.now();
  const approvers = verifiedApprovers(request, signedDecisions(workspace, request, paths.decisions), now);
  if (!approvers.some(row => row.approvalDecisionId === decisionId)) return;
  const approvalId = request.approvalRequestId;
  appendNativeUpdateJournal(workspace, updateGrantStream(agentId), (prior?.sequence ?? 0) + 1, {
    schema: "amc.native-update-grant-change/v1", change: "grant",
    grant: { approvalId, intent, requestDigestSha256: approvalRequestBindingDigest(request),
      approvedAt: approvers.at(-1)!.decisionTs,
      approvers: approvers.map(row => ({ decisionId: row.approvalDecisionId, userId: row.userId, roles: row.roles, decisionTs: row.decisionTs })) }
  });
}

export function revokeNativeUpdateApproval(input: { workspace: string; agentId: string; sessionTokenFile: string }): { revoked: boolean } {
  const { workspace, agentId, sessionTokenFile } = input;
  return withConfigSignaturePairLock(workspace, () => {
    assertVersionApprovalPerson(workspace, "Revoking a version approval");
    const actor = sessionPrincipal(workspace, sessionTokenFile);
    if (!actor.roles.includes("OWNER")) throw new Error("Sign in as an owner to revoke a version approval.");
    const prior = latestGrantChange(workspace, agentId);
    if (prior === null || prior.change === "revoke") return { revoked: false };
    appendNativeUpdateJournal(workspace, updateGrantStream(agentId), prior.sequence + 1, {
      schema: "amc.native-update-grant-change/v1", change: "revoke", actor: actor.userId, grant: grantSchema.parse(prior.grant)
    });
    return { revoked: true };
  });
}

export function nativeUpdateApprovals(workspace: string, agentId: string, currentDigest: string, now: number, policy?: NativeUpdatePolicy):
  { current: Grant | null; latest: Grant | null; invalid: boolean } {
  try {
    const change = latestGrantChange(workspace, agentId);
    if (change === null) return { current: null, latest: null, invalid: false };
    const { grant } = change;
    const matches = change.change === "grant" && grant.versionDigest === currentDigest && grant.approvedAt <= now
      && bindingMatches(policy ?? readNativeUpdatePolicy(workspace), grant.intent.policy);
    return { current: matches ? grant : null, latest: grant, invalid: false };
  } catch {
    return { current: null, latest: null, invalid: true };
  }
}
