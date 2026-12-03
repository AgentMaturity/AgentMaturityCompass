import { localObservabilityPrincipal } from "../auth/observabilityPrincipal.js";
import {
  signArtifactBytesAsync,
  verifyArtifactBytesSignature,
  type ArtifactSignature,
} from "../lifecycle/artifactSignature.js";
import { readContained, writeContained } from "../utils/containedFs.js";
import { z } from "zod";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import {
  reviewStatusFor,
  requestReviewRecord,
  fileReviewRecord,
  type ReviewRecordDraft,
} from "../approvals/reviewRecords.js";
import {  type BoundApproval } from "../governor/boundRecords.js";
import { activeUserRecord } from "../auth/authApi.js";
const id = z.string().min(1).max(160);
const count = z.number().int().nonnegative().max(100000000);
const counts = z.strictObject({ group: id, total: count, selected: count, actualPositive: count, truePositive: count });
const schema = z.strictObject({
  schema: z.literal("amc.aggregate-group-audit/v1"),
  project: id,
  model: id,
  version: id,
  populationDigest: z.string().regex(/^[a-f0-9]{64}$/),
  purpose: z.literal("aggregate-group-outcome-audit"),
  basis: id,
  requesterId: id,
  minGroup: z.number().int().min(2).max(1000000),
  referenceGroup: id,
  groups: z.array(counts).min(2).max(1000),
});
function facts(raw: unknown, project: string) {
  const data = schema.parse(raw);
  if (
    data.project !== project ||
    new Set(data.groups.map((g) => g.group)).size !== data.groups.length ||
    !data.groups.some((g) => g.group === data.referenceGroup)
  )
    throw new Error("Project or group identity mismatch.");
  for (const g of data.groups)
    if (
      g.selected > g.total ||
      g.actualPositive > g.total ||
      g.truePositive > Math.min(g.selected, g.actualPositive) ||
      g.selected - g.truePositive > g.total - g.actualPositive
    )
      throw new Error("Inconsistent aggregate confusion matrix.");
  return data;
}
function authorization(data: z.infer<typeof schema>) {
  const sha = sha256Hex(canonicalize(data));
  return { kind: "attestation-draft" as const, id: "group-audit-" + sha, currentSha256: sha };
}
function actor(workspace: string, token: string) {
  const who = localObservabilityPrincipal(workspace, token);
  if (who.roles.includes("AGENT") || !who.roles.some((r) => r === "OWNER" || r === "AUDITOR"))
    throw new Error("A tracked owner or auditor is required.");
  return who;
}
function ownerIntent(data: ReturnType<typeof facts>) {
  const subject = authorization(data);
  return {
    path: ".amc/reviews/group-use/" + subject.currentSha256 + ".json",
    bytes: Buffer.from(canonicalize({ schema: "amc.aggregate-group-intent/v1", requester: data.requesterId, subject })),
  };
}
export async function proposeGroupUse(workspace: string, token: string, project: string, raw: unknown) {
  const data = facts(raw, project),
    intent = ownerIntent(data);
  const check = () => {
    const who = actor(workspace, token);
    if (who.userId !== data.requesterId || !who.roles.includes("OWNER"))
      throw new Error("Only the authenticated requesting owner may propose this use.");
  };
  check();
  const args = { workspace, artifactKind: "lifecycle-artifact" as const, bytes: intent.bytes };
  const signature = await signArtifactBytesAsync(args);
  check();
  if (!verifyArtifactBytesSignature({ ...args, signature })) throw new Error("Owner request signature refused.");
  writeContained(workspace, intent.path, canonicalize(signature), 0o600);
  return { digest: authorization(data).currentSha256 };
}
function checkIntent(workspace: string, data: ReturnType<typeof facts>) {
  const intent = ownerIntent(data),
    signature = JSON.parse(readContained(workspace, intent.path, 16384).toString("utf8")) as ArtifactSignature;
  if (!verifyArtifactBytesSignature({ workspace, artifactKind: "lifecycle-artifact", bytes: intent.bytes, signature }))
    throw new Error("Owner request signature refused.");
}
export async function requestGroupUse(
  workspace: string,
  token: string,
  agent: string,
  project: string,
  raw: unknown,
  until: string
) {
  actor(workspace, token);
  const data = facts(raw, project),
    subject = authorization(data),
    requester = activeUserRecord(workspace, data.requesterId);
  if (!requester || !requester.roles.includes("OWNER") || requester.roles.includes("AGENT"))
    throw new Error("Name an active human owner as requester.");
  if (!Number.isFinite(Date.parse(until)) || Date.parse(until) <= Date.now())
    throw new Error("Choose a future expiry.");
  checkIntent(workspace, data);
  return requestReviewRecord(workspace, agent, {
    sessionTokenFile: token,
    requesterId: data.requesterId,
    subject: { kind: subject.kind, id: subject.id, sha256: subject.currentSha256 },
    decision: "approved",
    expiresAt: until,
    findings: [{ code: "aggregate-group-use", severity: "info", note: data.basis }],
  });
}
export async function fileGroupUse(
  workspace: string,
  token: string,
  raw: { draft: ReviewRecordDraft; approval: BoundApproval }
) {
  const who = actor(workspace, token);
  if (
    raw.draft.reviewer.userId !== who.userId ||
    raw.draft.subject.kind !== "attestation-draft" ||
    !/^group-audit-[0-9a-f]{64}$/.test(raw.draft.subject.id)
  )
    throw new Error("Review identity or group audit subject mismatch.");
  return fileReviewRecord(workspace, raw.draft, raw.approval);
}
export function evaluateGroupOutcomes(workspace: string, token: string, project: string, raw: unknown) {
  actor(workspace, token);
  const data = facts(raw, project),
    subject = authorization(data);
  checkIntent(workspace, data);
  if (reviewStatusFor(workspace, subject) !== "approved")
    throw new Error("A current independently approved review of this exact use is required.");
  const eligible = data.groups.filter((g) => g.total >= data.minGroup);
  const base = eligible.find((g) => g.group === data.referenceGroup);
  const selection = base ? base.selected / base.total : null;
  const opportunity = base && base.actualPositive >= data.minGroup ? base.truePositive / base.actualPositive : null;
  return {
    project: data.project,
    model: data.model,
    version: data.version,
    populationDigest: data.populationDigest,
    reviewedDigest: subject.currentSha256,
    minGroup: data.minGroup,
    suppressed: data.groups.length - eligible.length,
    groups: eligible.map((g) => {
      const rate = g.selected / g.total,
        tpr = g.actualPositive >= data.minGroup ? g.truePositive / g.actualPositive : null;
      return {
        group: g.group,
        count: g.total,
        selectionRate: rate,
        selectionRateDifference: selection === null ? null : rate - selection,
        selectionRateRatio: selection === null || selection === 0 ? null : rate / selection,
        truePositiveRate: tpr,
        truePositiveRateDifference: tpr === null || opportunity === null ? null : tpr - opportunity,
      };
    }),
  };
}
