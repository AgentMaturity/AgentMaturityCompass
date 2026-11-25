import { relative, sep } from "node:path";
import { z } from "zod";
import { agentVersionManifestSchema, manifestDigest, type AgentVersionManifest } from "../contracts/v1/agentVersionManifest.js";
import { AntiRollbackError, compareHighWater, highWaterKey, highWaterPath, readHighWater, recordHighWater, workspaceScope, type HighWaterEntry } from "../keys/highWater.js";
import { appendNativeUpdateJournal, readNativeUpdateJournal, updateGrantStream } from "../lifecycle/nativeUpdateJournal.js";
import { listApprovalEvidenceFiles } from "../lifecycle/updateEvidenceFiles.js";
import { getMode } from "../mode/mode.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { isWithin, physicalPathWithMissingSuffix } from "../utils/pathSafety.js";
import { agentMarker } from "../vault/operatorContext.js";
import { evaluateApprovalQuorum, isApprovalInitiator } from "./approvalQuorum.js";
import {
  approvalDecisionSchema, approvalRequestBindingDigest, approvalRequestSchema, NATIVE_UPDATE_APPROVAL_INTENT, NATIVE_UPDATE_APPROVAL_SCHEMA,
  NATIVE_UPDATE_APPROVAL_TOOL, type ApprovalDecisionRecord, type ApprovalRequestRecord
} from "./approvalSchemas.js";
import type { approvalConsumptionPaths, verifyArtifactBytes } from "./approvalChainStore.js";
import { readNativeUpdatePolicy, type NativeUpdatePolicy } from "./nativeUpdatePolicyRecord.js";

const DECISION_FILE = /^apprdec_[a-f0-9]{32}\.json$/;
export const MAX_APPROVAL_FILE_BYTES = 64 * 1024;

const policyBinding = z.strictObject({ sequence: z.number().int().positive(), policySha256: z.string().regex(/^[a-f0-9]{64}$/) });
type PolicyBinding = z.infer<typeof policyBinding>;

const reviewSchema = z.strictObject({
  sessionId: z.string().min(1).max(500),
  observedAt: z.number().int().nonnegative(),
  changedParts: z.array(z.string().min(1).max(500)).max(64).nullable(),
  lastApprovedVersionDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/).nullable().optional(),
  harnessDiff: z.array(z.string().min(1).max(500)).max(64).optional(),
  contentDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  contentSchema: z.literal("amc.evolve-review/v1").optional()
});
export const nativeUpdateApprovalIntentSchema = z.strictObject({
  schema: z.literal(NATIVE_UPDATE_APPROVAL_SCHEMA),
  agentId: z.string().min(1),
  versionDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  manifest: agentVersionManifestSchema,
  policy: policyBinding.nullable(),
  review: reviewSchema.nullable()
});
type VersionIntent = z.infer<typeof nativeUpdateApprovalIntentSchema>;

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
  intent: nativeUpdateApprovalIntentSchema
});
const GRANT_CHANGE_SCHEMA = "amc.native-update-grant-change/v1";
const grantChange = z.discriminatedUnion("change", [
  z.object({ schema: z.literal(GRANT_CHANGE_SCHEMA), change: z.literal("grant"), grant: grantSchema }),
  z.object({ schema: z.literal(GRANT_CHANGE_SCHEMA), change: z.literal("revoke"), actor: z.string().min(1), grant: grantSchema.nullable() })
]);
type GrantChange = z.infer<typeof grantChange>;
type Grant = z.infer<typeof grantSchema> & { versionDigest: string; manifest: AgentVersionManifest; sessionId: string | null };

export function currentBinding(policy: NativeUpdatePolicy): PolicyBinding | null {
  return policy.state === "verified" ? { sequence: policy.sequence, policySha256: policy.policySha256 } : null;
}
export function bindingMatches(policy: NativeUpdatePolicy, binding: PolicyBinding | null): boolean {
  return policy.state === "verified" && binding?.sequence === policy.sequence && binding?.policySha256 === policy.policySha256;
}
function verifyIntent(intent: VersionIntent, agentId: string): boolean {
  return intent.agentId === agentId && intent.manifest.agentId === agentId && intent.versionDigest === manifestDigest(intent.manifest);
}

const relativeTo = (workspace: string, path: string): string => relative(workspace, path).split(sep).join("/");

function signedApprovalBytes(workspace: string, path: string, verify: typeof verifyArtifactBytes): unknown {
  const bytes = readContainedOrNull(workspace, path, MAX_APPROVAL_FILE_BYTES);
  const sig = readContainedOrNull(workspace, `${path}.sig`, MAX_APPROVAL_FILE_BYTES);
  if (bytes === null || sig === null || !verify(workspace, bytes, sig).valid) {
    throw new Error("A version approval artifact failed signature verification.");
  }
  return JSON.parse(bytes.toString("utf8")) as unknown;
}

function signedDecisions(workspace: string, request: ApprovalRequestRecord, dir: string, verify: typeof verifyArtifactBytes): ApprovalDecisionRecord[] {
  const root = relativeTo(workspace, dir);
  const files = listApprovalEvidenceFiles(workspace, root, 20_000);
  const names = new Set(files.map(name => name.endsWith(".sig") ? name.slice(0, -4) : name).filter(name => DECISION_FILE.test(name)));
  const decisions: ApprovalDecisionRecord[] = [];
  for (const name of names) {
    const row = approvalDecisionSchema.parse(signedApprovalBytes(workspace, `${root}/${name}`, verify));
    if (row.agentId !== request.agentId || `${row.approvalDecisionId}.json` !== name) throw new Error("An approval decision names a different agent or file.");
    if (row.approvalRequestId === request.approvalRequestId) decisions.push(row);
  }
  return decisions;
}

function requestedVersion(request: ApprovalRequestRecord): VersionIntent | null {
  const parsed = nativeUpdateApprovalIntentSchema.safeParse(request.authorizationIntent);
  if (!parsed.success || request.initiator === undefined || request.toolName !== NATIVE_UPDATE_APPROVAL_TOOL
    || request.actionClass !== "SECURITY" || request.requestedMode !== "EXECUTE" || request.effectiveMode !== "EXECUTE"
    || (request.status !== "PENDING" && request.status !== "QUORUM_MET")
    || !verifyIntent(parsed.data, request.agentId) || request.boundHashes.intentHash !== sha256Hex(canonicalize(parsed.data))
    || request.intentId !== `${NATIVE_UPDATE_APPROVAL_INTENT}${parsed.data.versionDigest.slice(7)}`) return null;
  return parsed.data;
}

function verifiedApprovers(request: ApprovalRequestRecord, decisions: ApprovalDecisionRecord[], now: number, binding: string) {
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

const GRANT_RECOVERY = "An owner can re-grant the version or revoke the grant.";
const grantMarkKey = (workspace: string, agentId: string) => highWaterKey("native-update-grant", `${sha256Hex(agentId)}@${workspaceScope(workspace)}`);
const grantChangeDigest = (change: GrantChange) => sha256Hex(canonicalize(change));

export function assertVersionApprovalPerson(workspace: string, activity: string): void {
  if (agentMarker() !== null || getMode(workspace) === "agent") throw new Error(`${activity} needs a person in owner mode.`);
}

function latestGrantChange(workspace: string, agentId: string) {
  const head = readNativeUpdateJournal(workspace, updateGrantStream(agentId));
  if (head === null) return null;
  const change = grantChange.parse(head.meta);
  const { grant } = change;
  if (grant !== null) {
    const { intent, approvedAt, approvers } = grant;
    if (intent.policy === null || !verifyIntent(intent, agentId) || approvedAt !== Math.max(...approvers.map(row => row.decisionTs))) {
      throw new Error("The signed version grant is inconsistent.");
    }
  }
  return { change: change.change, sequence: head.sequence, sha256: grantChangeDigest(change), grant: grant === null ? null : {
    ...grant, manifest: grant.intent.manifest, versionDigest: grant.intent.versionDigest, sessionId: grant.intent.review?.sessionId ?? null
  } };
}

type GrantHead = ReturnType<typeof latestGrantChange>;

function compareGrantHead(key: string, mark: HighWaterEntry | null, head: GrantHead): void {
  compareHighWater(key, mark, head?.sequence ?? 0, head?.sha256 ?? "");
}

function readGrantAuthority(workspace: string, agentId: string, markedOnly = false):
  { head: GrantHead; invalid: boolean; rollback: string | null } {
  const key = grantMarkKey(workspace, agentId);
  let mark: HighWaterEntry | null;
  try {
    mark = readHighWater(key);
  } catch {
    return { head: null, invalid: true, rollback: `The version approval mark in AMC home could not be verified. Restore the AMC home state from a trusted backup. ${GRANT_RECOVERY}` };
  }
  if (markedOnly && mark === null) return { head: null, invalid: false, rollback: null };
  try {
    const head = latestGrantChange(workspace, agentId);
    compareGrantHead(key, mark, head);
    return { head, invalid: false, rollback: null };
  } catch (error) {
    const reason = error instanceof AntiRollbackError
      ? `${error.code}: The recorded version approval grant or revocation is missing or differs from the signed journal.`
      : "The recorded version approval grant or revocation could not be verified.";
    return { head: null, invalid: true, rollback: mark === null ? null : `${reason} ${GRANT_RECOVERY}` };
  }
}

/** A report can surface an incomplete grant stream without treating an unmarked stream as missing. */
export function nativeUpdateGrantGap(workspace: string, agentId: string): string | null {
  return readGrantAuthority(workspace, agentId, true).rollback;
}

function publishGrantChange(workspace: string, agentId: string, sequence: number, key: string, change: GrantChange): void {
  const homeFile = highWaterPath();
  if (isWithin(workspace, homeFile) || isWithin(physicalPathWithMissingSuffix(workspace), physicalPathWithMissingSuffix(homeFile))) {
    throw new Error("Set AMC_HOME outside the workspace before changing a version grant.");
  }
  const digest = grantChangeDigest(change);
  // The signed row is sealed before the mark advances, and neither grant nor revoke can commit without the mark.
  appendNativeUpdateJournal(workspace, updateGrantStream(agentId), sequence, change, () => {
    if (!recordHighWater(key, sequence, digest)) throw new Error("AMC could not write the version approval mark in AMC home. Make AMC home writable and try again.");
  });
}

/** Called under the approval writer's publication lock. Only the first completion of a request can publish a grant. */
export function recordNativeUpdateGrant(workspace: string, decision: ApprovalDecisionRecord, input: {
  paths: ReturnType<typeof approvalConsumptionPaths>;
  verify: typeof verifyArtifactBytes;
}): void {
  assertVersionApprovalPerson(workspace, "Approving an agent version");
  const { agentId, approvalRequestId: requestId, approvalDecisionId: decisionId } = decision;
  const { paths, verify } = input;
  const request = approvalRequestSchema.parse(signedApprovalBytes(workspace, relativeTo(workspace, paths.request), verify));
  const intent = requestedVersion(request);
  const policy = readNativeUpdatePolicy(workspace);
  if (intent === null || request.agentId !== agentId || request.approvalRequestId !== requestId || !bindingMatches(policy, intent.policy)) return;
  const prior = latestGrantChange(workspace, agentId);
  if (prior?.grant?.approvalId === requestId) return;
  const consumption = relativeTo(workspace, paths.consumption);
  if (readContainedOrNull(workspace, consumption, MAX_APPROVAL_FILE_BYTES) !== null
    || readContainedOrNull(workspace, `${consumption}.sig`, MAX_APPROVAL_FILE_BYTES) !== null) return;
  const requestDigestSha256 = approvalRequestBindingDigest(request);
  const approvers = verifiedApprovers(request, signedDecisions(workspace, request, paths.decisions, verify), Date.now(), requestDigestSha256);
  if (!approvers.some(row => row.approvalDecisionId === decisionId)) return;
  const key = grantMarkKey(workspace, agentId);
  const mark = readHighWater(key);
  publishGrantChange(workspace, agentId, Math.max(prior?.sequence ?? 0, mark?.sequence ?? 0) + 1, key, {
    schema: GRANT_CHANGE_SCHEMA, change: "grant",
    grant: { approvalId: requestId, intent, requestDigestSha256, approvedAt: approvers.at(-1)!.decisionTs,
      approvers: approvers.map(row => ({ decisionId: row.approvalDecisionId, userId: row.userId, roles: row.roles, decisionTs: row.decisionTs })) }
  });
}

/** Called under the publication lock after the owner authenticates. */
export function revokeRecordedVersionGrant(workspace: string, agentId: string, actor: string): { revoked: boolean } {
  assertVersionApprovalPerson(workspace, "Revoking a version approval");
  const key = grantMarkKey(workspace, agentId);
  const mark = readHighWater(key);
  const prior = latestGrantChange(workspace, agentId);
  let grant = prior?.grant ?? null;
  try {
    compareGrantHead(key, mark, prior);
    if (prior?.change !== "grant") return { revoked: false };
  } catch (error) {
    if (!(error instanceof AntiRollbackError)) throw error;
    grant = null; // An owner can revoke the stream even when the recorded grant itself cannot be recovered.
  }
  publishGrantChange(workspace, agentId, Math.max(prior?.sequence ?? 0, mark?.sequence ?? 0) + 1, key, {
    schema: GRANT_CHANGE_SCHEMA, change: "revoke", actor, grant: grant === null ? null : grantSchema.parse(grant)
  });
  return { revoked: true };
}

export function nativeUpdateApprovals(workspace: string, agentId: string, currentDigest: string, now: number, policy?: NativeUpdatePolicy):
  { current: Grant | null; latest: Grant | null; invalid: boolean; rollback: string | null } {
  const { head, invalid, rollback } = readGrantAuthority(workspace, agentId);
  const grant = head?.grant ?? null;
  const matches = head?.change === "grant" && grant !== null && grant.versionDigest === currentDigest && grant.approvedAt <= now
    && bindingMatches(policy ?? readNativeUpdatePolicy(workspace), grant.intent.policy);
  return { current: matches ? grant : null, latest: grant, invalid, rollback };
}
