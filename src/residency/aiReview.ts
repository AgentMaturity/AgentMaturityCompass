/** One owner proposal, bound to the signed list it would replace and to the exact bytes it would publish. */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import YAML from "yaml";
import { countedApprovalDecisions, listApprovalRequests, type ApprovalRequestRecord } from "../approvals/approvalChainStore.js";
import { cancelApprovalRequestForIntent, consumeApprovedExecution, createApprovalForIntent, verifyApprovalForExecution } from "../approvals/approvalEngine.js";
import { evaluateApprovalQuorum } from "../approvals/approvalQuorum.js";
import { getApprovalInboxItem } from "../approvals/approvalInbox.js";
import { readContained, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { aiChanges, aiDeclarationsOf, aiDestinations, AiRuleError, aisSchema, declaredAis, nameAndAddress, pageList, type AiDeclaration } from "./allowedAis.js";
import { ownerAi } from "./destinationMatch.js";
import { destinationRegistrySchema, loadDestinationRegistrySnapshot } from "./destinationRegistry.js";
import { reviewedDeviceModel } from "./deviceDestination.js";
import { OFFLINE_REHEARSAL, type DestinationRegistrySnapshot, type DestinationRegistryV1 } from "./types.js";

export const AI_REVIEW_TOOL = "residency.allowed-ais";
const agentId = "default";
type Snapshot = Extract<DestinationRegistrySnapshot, { state: "verified" }>;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const proposal = z.strictObject({
  previous: digest, registrySha256: digest, ais: aisSchema, askedBy: z.string().min(1), initiator: z.string().min(1),
  clientRequestId: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/), paper: z.unknown()
});
export const listChanged = (): AiRuleError => new AiRuleError("AI_LIST_CHANGED", "It changed while you were reading. Open it again.");
export const reviewOpen = (): AiRuleError => new AiRuleError("AI_REVIEW_OPEN", "Two people are deciding about these settings. Wait for their answer.");
const path = (id: string) => ".amc/residency/" + id + ".json";

export function aiReplacement(workspace: string, registry: DestinationRegistryV1, ais: AiDeclaration[], vocabulary: readonly string[]): DestinationRegistryV1 {
  const place = registry.destinations.find(row => row.destinationId === "a4-local")!.region!.jurisdiction;
  const rows = aiDestinations(ais, place, vocabulary, workspace);
  return destinationRegistrySchema.parse({ ...registry, destinations: [...registry.destinations.filter(d => !ownerAi(d)), ...rows],
    rules: registry.rules.map(rule => ({ ...rule, acceptsTransferBasis: rows.some(row => !!row.transferBasis) })) });
}

function intent(snapshot: Snapshot, next: DestinationRegistryV1, input: {
  initiator: string; askedBy: string; clientRequestId: string; ais: AiDeclaration[];
}) {
  const { registry, digestSha256: previous } = snapshot;
  const place = registry.destinations.find(row => row.destinationId === "a4-local")!.region!.jurisdiction;
  const { added, changed, removed } = aiChanges(aiDeclarationsOf(registry), aiDeclarationsOf(next, input.ais));
  const ais = declaredAis(next, true, registry), wanted = ais.filter(a => added.includes(a.provider) || changed.includes(a.provider));
  const addressed = wanted.filter(a => a.address).map(nameAndAddress).join(", ");
  const title = added.length ? "Allow " + wanted.map(nameAndAddress).join(", ") + " for every agent here"
    : "Change where " + wanted.map(a => a.name).join(", ") + " may answer" + (addressed && ": " + addressed);
  const paper = { place, ais, added, changed, removed, title,
    removedNames: declaredAis(registry).filter(a => removed.includes(a.provider)).map(nameAndAddress),
    deviceModel: reviewedDeviceModel(registry, place), practice: registry.destinations.some(d => d.destinationId === OFFLINE_REHEARSAL) };
  return { previous, registrySha256: sha256Hex(YAML.stringify(next)), ais: input.ais, initiator: input.initiator,
    askedBy: input.askedBy, clientRequestId: input.clientRequestId, paper };
}

type Intent = ReturnType<typeof intent>;
type Checked = { payload: Intent; next: DestinationRegistryV1 };
class MovedProposal extends Error {}
function read(workspace: string, request: ApprovalRequestRecord, snapshot: Snapshot): Checked {
  if (request.agentId !== agentId || request.toolName !== AI_REVIEW_TOOL || request.actionClass !== "SECURITY" ||
    request.riskTier !== "high" || request.requiredApprovals < 2 || !request.requireDistinctUsers ||
    !/^allowed-ais-[a-f0-9]{64}-[a-f0-9-]{36}$/.test(request.intentId)) throw listChanged();
  const bytes = readContained(workspace, path(request.intentId), 131072);
  if (sha256Hex(bytes) !== request.boundHashes.intentHash) throw listChanged();
  const saved = proposal.parse(parseCanonicalJson(bytes));
  if (saved.previous !== snapshot.digestSha256 || saved.initiator !== request.initiator) throw listChanged();
  const next = aiReplacement(workspace, snapshot.registry, saved.ais, saved.ais.map(ai => ai.jurisdiction));
  const payload = intent(snapshot, next, saved);
  if (payload.registrySha256 !== saved.registrySha256) throw new MovedProposal();
  if (canonicalize(payload) !== bytes.toString("utf8")) throw listChanged();
  return { payload, next };
}

function movedSinceRequest(workspace: string, request: ApprovalRequestRecord, snapshot: Snapshot): boolean {
  try {
    read(workspace, request, snapshot);
    return false;
  } catch (error) {
    // After the signed answers check out, bringing an AI home or joining two hosts can make the old places impossible.
    return error instanceof MovedProposal || (error instanceof AiRuleError &&
      (error.code === "A4_AI_LOCATION" || error.code === "A4_AI_CONFLICT"));
  }
}

/** The approval pages receive the same checked paper as the owner. A stale or damaged proposal has no paper. */
export function aiReviewFor(workspace: string, request: ApprovalRequestRecord): Intent | null {
  try {
    const snapshot = loadDestinationRegistrySnapshot(workspace);
    if (snapshot.state === "verified" && pageList(snapshot.registry)) return read(workspace, request, snapshot).payload;
  } catch { /* No partial display. */ }
  return null;
}

function current(workspace: string, snapshot: Snapshot) {
  const latest = listApprovalRequests({ workspace, agentId }).find(r => r.toolName === AI_REVIEW_TOOL);
  if (!latest?.intentId.startsWith("allowed-ais-" + snapshot.digestSha256 + "-")) return null;
  const item = getApprovalInboxItem({ workspace, agentId, approvalRequestId: latest.approvalRequestId });
  if (item.status === "CONSUMED" || item.status === "CANCELLED") return null;
  return item;
}

type Waiting = {
  approvalRequestId: string; askedBy: string; status: "PENDING" | "QUORUM_MET" | "DENIED" | "EXPIRED";
  ais: ReturnType<typeof declaredAis>; added: string[]; removed: string[]; yes: number; needed: number; note: string | null;
};
export function waitingForAis(workspace: string, snapshot: Snapshot, details: boolean): Waiting | null {
  try {
    const item = current(workspace, snapshot);
    if (!item?.chainIntegrity.valid || !item.contextIntegrity.valid || item.status === "CANCELLED" || item.status === "CONSUMED" ||
      (item.status === "QUORUM_MET" && !item.executionReady)) return null;
    const { payload, next } = read(workspace, item.request, snapshot);
    const { status, request, quorum } = item;
    // Closed requests report zero in the live quorum. Keep the decisions that counted before the close.
    const decisions = countedApprovalDecisions(item.decisions);
    const yes = status === "DENIED" || status === "EXPIRED" ? evaluateApprovalQuorum({
      request: { ...request, status: "PENDING" }, decisions, now: request.createdTs
    }).received : quorum.received;
    return { approvalRequestId: request.approvalRequestId, status, askedBy: payload.askedBy, ais: declaredAis(next, details, snapshot.registry),
      added: payload.paper.added, removed: payload.paper.removed, yes, needed: quorum.required,
      note: status === "DENIED" ? decisions.find(d => d.decision === "DENY")?.reason ?? null : null };
  } catch { return null; }
}

export function requestAis(workspace: string, snapshot: Snapshot, next: DestinationRegistryV1,
  input: Parameters<typeof intent>[2], assertCurrent: () => void, record: (digest: string, id: string) => void): void {
  const intentPayload = intent(snapshot, next, input);
  const item = current(workspace, snapshot);
  if (item) {
    if (item.request.boundHashes.intentHash === sha256Hex(canonicalize(intentPayload))) {
      read(workspace, item.request, snapshot);
      return;
    }
    if (item.status === "PENDING" || item.status === "QUORUM_MET") {
      // A move can make a verified proposal impossible to publish. Start a new vote with no decisions carried over.
      if (!item.chainIntegrity.valid || !item.contextIntegrity.valid || !movedSinceRequest(workspace, item.request, snapshot)) throw reviewOpen();
      assertCurrent();
      if (item.status === "PENDING") cancelApprovalRequestForIntent({ workspace, agentId, approvalId: item.request.approvalRequestId });
    }
  }
  const intentId = "allowed-ais-" + snapshot.digestSha256 + "-" + randomUUID();
  writeContained(workspace, path(intentId), canonicalize(intentPayload), 0o600, "create");
  assertCurrent();
  const { approval } = createApprovalForIntent({ workspace, agentId, intentId, initiator: input.initiator,
    toolName: AI_REVIEW_TOOL, actionClass: "SECURITY", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high",
    quorumFloor: { requiredApprovals: 2, requireDistinctUsers: true }, intentPayload });
  record(intentPayload.registrySha256, approval.approvalRequestId);
}

export function approvedAis(workspace: string, snapshot: Snapshot, approvalId: string): Checked {
  const item = current(workspace, snapshot);
  if (item?.request.approvalRequestId !== approvalId) throw listChanged();
  if (item.status !== "QUORUM_MET") throw new AiRuleError("AI_REVIEW_REQUIRED", "The new list still needs approval. Open House rules again.");
  try { return read(workspace, item.request, snapshot); } catch { throw listChanged(); }
}

export function useAiApproval(workspace: string, approvalId: string, payload: Intent, digestSha256: string): void {
  if (digestSha256 !== payload.registrySha256) throw listChanged();
  const verified = verifyApprovalForExecution({ workspace, approvalId, expectedAgentId: agentId, expectedActionClass: "SECURITY",
    expectedToolName: AI_REVIEW_TOOL, expectedIntentHash: sha256Hex(canonicalize(payload)) });
  if (!verified.ok || verified.approval?.initiator !== payload.initiator ||
    !consumeApprovedExecution({ workspace, approvalId, expectedAgentId: agentId, executionId: digestSha256 }).consumed) throw listChanged();
}

export function withdrawStaleAiReview(workspace: string, snapshot: Snapshot): void {
  const item = current(workspace, snapshot);
  if (item?.status === "PENDING") cancelApprovalRequestForIntent({ workspace, agentId, approvalId: item.request.approvalRequestId });
}
