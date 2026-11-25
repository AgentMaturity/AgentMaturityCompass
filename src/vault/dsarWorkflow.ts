import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { getPrivateKeyPem, signHexDigest, verifyHexDigestAny } from "../crypto/keys.js";
import { getPurposeKeyHistory } from "../keys/signingKeys.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { ensureContainedDir, readContained, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { interactiveOperator } from "./operatorContext.js";
import { getVaultSecret, setVaultSecret } from "./vault.js";
import { decryptVaultPayload, encryptVaultPayload, type VaultEnvelope } from "./vaultCrypto.js";
import { approvalRequestBindingDigest, loadApprovalConsumed } from "../approvals/approvalChainStore.js";
import { consumeApprovedExecution, createSubjectErasureApproval, SUBJECT_ERASURE_APPROVAL_TOOL, verifyApprovalForExecution } from "../approvals/approvalEngine.js";
import { authorizeSubjectErasureApproval, subjectErasureApprovalIntent } from "./dsarApprovalAuthority.js";
import { readBoundedSubjectEvidence, readVerifiedSubjectMatches, searchSessionSubjects, type SessionSubjectHit } from "../session/sessionSubjectSearch.js";
import { MANUAL_CONTENT_MESSAGE, NARROW_SUBJECT_SEARCH, subjectOmissionName, type ContentOmission } from "../session/subjectSearchOmissions.js";
import { executeSubjectErasure, projectSubjectErasureOutcome, subjectErasureVerificationLines } from "./dsarErasure.js";
import { appendDsarWorkflowStep, boundReviewOmissions, erasureEntrySettled, fitDsarAccessStep, fitDsarSearchStep, readDsarWorkflowSteps,
  searchCoverageFailed, validDsarRequestId, type DsarStep, type VerifiedDsarStep } from "./dsarWorkflowRecords.js";

type Step<A extends DsarStep["action"]> = Extract<DsarStep, { action: A }>;
type RequestType = Step<"open">["type"];
type Exclusion = Step<"review">["exclusions"][number];

const IDENTIFIER_KEY = "dsar-identifier-hmac-v1";
const MAX_PACKAGE_BYTES = 512 * 1024;
const ERASURE_APPROVAL_REQUIREMENT = "Erasure requires two separately signed-in reviewer accounts, neither of them the requester.";
const OUTSIDE = ["provider-and-mcp-retention", "distributed-exports", "backups-and-mirrors", "external-logs", "workspace-files"] as const;
const MANUAL = ["compaction-and-memory", "signed-inline-payload-and-metadata", "receipts-and-audit-metadata",
  "unverified-or-unsupported-stores", "search-limit-omissions"] as const;

function manualContent(omissions: readonly ContentOmission[] | undefined, quarantinedSessions?: readonly string[]) {
  return omissions?.length ? { message: MANUAL_CONTENT_MESSAGE, omissions,
    ...(quarantinedSessions?.length ? { quarantinedSessions } : {}) } : null;
}

function assertPerson(workspace: string): void {
  if (!interactiveOperator({ workspace }).ok) throw new Error("A person at their own terminal must run this request step.");
  if (process.env.AMC_NO_SIGN === "1") throw new Error("Request steps require signed records.");
}

function withRequestLock<T>(workspace: string, operation: () => T): T {
  assertPerson(workspace);
  const root = ensureContainedDir(workspace, ".amc/vault/dsar/workflow");
  return withControlFileLock({ root, name: "workflow", operation });
}

function fingerprints(workspace: string, identifiers: readonly string[], createKey: boolean): string[] {
  if (identifiers.length < 1 || identifiers.length > 8 || identifiers.some(id => typeof id !== "string" ||
    !id.trim() || Buffer.byteLength(id) > 256)) throw new Error("Enter one to eight identifiers of at most 256 bytes each.");
  let key = getVaultSecret(workspace, IDENTIFIER_KEY);
  if (key === null && createKey) {
    key = randomBytes(32).toString("hex");
    setVaultSecret(workspace, IDENTIFIER_KEY, key);
  }
  if (key === null || !/^[a-f0-9]{64}$/.test(key)) throw new Error("The request identifier key is unavailable.");
  return identifiers.map(id => createHmac("sha256", Buffer.from(key, "hex"))
    .update(id.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase()).digest("hex"));
}

function last<A extends DsarStep["action"]>(records: readonly VerifiedDsarStep[], action: A): Step<A> | undefined {
  const match = [...records].reverse().find(row => row.body.action === action);
  return match?.body as Step<A> | undefined;
}

function load(workspace: string, requestId: string) {
  const records = readDsarWorkflowSteps(workspace, requestId);
  const opened = last(records, "open");
  if (!opened || records[0]?.body.action !== "open") throw new Error("No signed request was found.");
  return { records, opened, head: records.at(-1)!.body };
}

function matchingIdentifiers(workspace: string, opened: Step<"open">, identifiers: readonly string[]): void {
  if (canonicalize(fingerprints(workspace, identifiers, false)) !== canonicalize(opened.identifiers)) {
    throw new Error("The identifiers do not match this request. Enter the same identifiers in the original order.");
  }
}

function requirePhase(records: readonly VerifiedDsarStep[], phases: readonly DsarStep["action"][], message: string): void {
  const head = records.at(-1);
  if (!head || !phases.includes(head.body.action)) throw new Error(message);
}

function report(workspace: string, requestId: string, records: readonly VerifiedDsarStep[]) {
  const head = records.at(-1)!;
  const opened = last(records, "open")!;
  const search = last(records, "search");
  const review = last(records, "review");
  const approval = last(records, "approval");
  const access = last(records, "access");
  const erasure = projectSubjectErasureOutcome(workspace, requestId, last(records, "erasure"));
  const note = last(records, "rectification-note");
  const closed = last(records, "close");
  return {
    requestId, type: opened.type,
    state: head.body.action === "erasure" ? "erasure-recorded" : head.body.action === "close" ? "closed" : head.body.action,
    signedEventId: head.eventId, search: search ?? null, review: review ?? null, approval: approval ?? null,
    manualContent: manualContent(review?.contentOmissions ?? search?.contentOmissions,
      review?.quarantinedSessions ?? search?.coverage?.quarantinedSessions),
    recheckManualContent: manualContent(access?.contentOmissions, access?.quarantinedSessions),
    ...(search?.contentOmissions?.some(entry => entry.code === "hit-limit") ? { searchHint: NARROW_SUBJECT_SEARCH } : {}),
    ...(opened.type === "erasure" ? { erasureApprovalRequirement: ERASURE_APPROVAL_REQUIREMENT } : {}),
    access: access ?? null, erasure: erasure ?? null, rectificationNote: note ?? null,
    manualAction: closed?.manualAction ?? MANUAL, outside: closed?.outside ?? OUTSIDE, outcome: closed?.outcome ?? null
  };
}

function record(workspace: string, requestId: string, prior: readonly VerifiedDsarStep[], step: DsarStep) {
  appendDsarWorkflowStep(workspace, requestId, prior, step);
  return report(workspace, requestId, load(workspace, requestId).records);
}

export function openSubjectRequest(workspace: string, type: RequestType, identifiers: readonly string[]) {
  return withRequestLock(workspace, () => {
    if (type !== "access" && type !== "erasure" && type !== "rectification-note") throw new Error("Choose a request type.");
    const requestId = randomUUID();
    return record(workspace, requestId, [], { action: "open", type, identifiers: fingerprints(workspace, identifiers, true) });
  });
}

export function readSubjectRequest(workspace: string, requestId: string) {
  assertPerson(workspace);
  const result = report(workspace, requestId, load(workspace, requestId).records);
  if (!result.erasure?.entries.some(entry => entry.status === "removed")) return { ...result, verifiedRemovals: [] };
  try {
    const rows = readBoundedSubjectEvidence(workspace).rows;
    const lines = subjectErasureVerificationLines(workspace, rows, requestId);
    return { ...result, verifiedRemovals: lines.length > 0 ? lines : "unavailable" };
  } catch {
    return { ...result, verifiedRemovals: "unavailable" };
  }
}

export function searchSubjectRequest(workspace: string, requestId: string, identifiers: readonly string[], deadlineMs?: number) {
  return withRequestLock(workspace, () => {
    const { records, opened } = load(workspace, requestId);
    requirePhase(records, ["open", "search"], "Search can run before the review is signed.");
    matchingIdentifiers(workspace, opened, identifiers);
    const result = searchSessionSubjects(workspace, identifiers, undefined, deadlineMs);
    const quarantine = result.contentOmissions.find(entry => entry.code === "quarantined-sessions");
    return record(workspace, requestId, records, fitDsarSearchStep({ action: "search", hits: [...result.hits],
      complete: result.complete, omissions: [...result.omissions], coverageFailures: [...result.coverageFailures],
      ...(result.historyRefusal ? { historyRefusal: oneLineText(result.historyRefusal, 512) } : {}),
      contentOmissions: [...result.contentOmissions], coverage: { rowsScanned: result.rowsScanned,
        sessionsScanned: result.sessionsScanned, rowsChecked: result.rowsChecked, sessionsChecked: result.sessionsChecked,
        ...(quarantine ? { quarantinedSessionCount: quarantine.count, quarantinedSessions: [...(result.quarantinedSessions ?? [])] } : {}) } }));
  });
}

function selectedHits(search: Step<"search">, exclusions: readonly Exclusion[]) {
  const indexes = new Set(exclusions.map(({ hit }) => hit));
  if (indexes.size !== exclusions.length || exclusions.some(({ hit }) => !Number.isSafeInteger(hit) || hit < 0 || hit >= search.hits.length)) {
    throw new Error("Choose unique hit numbers from the search results.");
  }
  return search.hits.filter((_, index) => !indexes.has(index));
}

export class SubjectReviewRefusal extends Error {}

function reviewCoverage(search: Step<"search">, acknowledged: boolean) {
  const omissions = search.contentOmissions;
  if (searchCoverageFailed(search)) {
    if (search.coverageFailures?.includes("omission-address-limit")) {
      throw new SubjectReviewRefusal(`Search coverage is incomplete because the references exceed the signed record limit. ${NARROW_SUBJECT_SEARCH}`);
    }
    if (search.historyRefusal) throw new SubjectReviewRefusal(search.historyRefusal);
    throw new SubjectReviewRefusal("Search coverage is incomplete. Run the search again before recording a review.");
  }
  if (!omissions?.length) return {};
  if (acknowledged !== true) {
    const classes = omissions.map(entry => subjectOmissionName(entry.code)).join(", ");
    const narrow = omissions.some(entry => entry.code === "hit-limit") ? ` ${NARROW_SUBJECT_SEARCH}` : "";
    throw new SubjectReviewRefusal(`Search left out ${classes}. Use --acknowledge-omissions after checking the list.${narrow}`);
  }
  const quarantinedSessions = search.coverage?.quarantinedSessions;
  return { contentOmissions: omissions, omissionDigest: sha256Hex(canonicalize(omissions)),
    ...(quarantinedSessions?.length ? { quarantinedSessions } : {}) };
}

export function reviewSubjectRequest(workspace: string, requestId: string, exclusions: readonly Exclusion[], acknowledgeOmissions = false) {
  return withRequestLock(workspace, () => {
    const { records, head } = load(workspace, requestId);
    if (head.action !== "search") throw new Error("Run and inspect the search before recording a review.");
    const acknowledged = reviewCoverage(head, acknowledgeOmissions);
    const hits = selectedHits(head, exclusions);
    const reviewSha256 = sha256Hex(canonicalize({ hits, exclusions, search: records.at(-1)!.eventHash }));
    return record(workspace, requestId, records, { action: "review", exclusions: [...exclusions], reviewSha256, ...acknowledged });
  });
}

function checkGrant(workspace: string, requestId: string, reviewSha256: string, approval: Step<"approval"> & { requesterUserId: string },
  omissionDigest?: string) {
  return verifyApprovalForExecution({ workspace, approvalId: approval.approvalId, expectedAgentId: approval.agentId,
    expectedIntentId: `dsar:${requestId}`,
    expectedIntentHash: sha256Hex(canonicalize(subjectErasureApprovalIntent(requestId, reviewSha256, approval.requesterUserId, omissionDigest))),
    expectedToolName: SUBJECT_ERASURE_APPROVAL_TOOL, expectedActionClass: "WRITE_HIGH" });
}

export function requestSubjectErasureApproval(workspace: string, requestId: string, agentId: string, sessionTokenFile: string) {
  return withRequestLock(workspace, () => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(agentId)) throw new Error("The approval agent ID is invalid.");
    const { authority, records } = authorizeSubjectErasureApproval(workspace, requestId, sessionTokenFile);
    const existing = last(records, "approval");
    if (existing?.requesterUserId !== undefined) {
      if (existing.requesterUserId !== authority.requesterUserId) throw new Error("Only the requester account can renew this erasure approval.");
      const status = checkGrant(workspace, requestId, authority.reviewSha256, { ...existing, requesterUserId: existing.requesterUserId }, authority.omissionDigest).status;
      if (!["EXPIRED", "DENIED", "CANCELLED"].includes(status ?? "")) return report(workspace, requestId, records);
    }
    const created = createSubjectErasureApproval(authority, agentId);
    return record(workspace, requestId, records, { action: "approval", approvalId: created.approval.approvalRequestId,
      agentId: created.request.agentId, requestBindingDigest: approvalRequestBindingDigest(created.request), requesterUserId: authority.requesterUserId });
  });
}

function approvedStart(workspace: string, requestId: string, records: readonly VerifiedDsarStep[], review: Step<"review">,
  approval: Step<"approval">, pending: readonly SessionSubjectHit[], omissionDigest?: string) {
  const { requesterUserId } = approval;
  if (!requesterUserId) throw new Error("The erasure approval has no authenticated requester. File a new approval before erasing.");
  const executionId = `dsar:${requestId}`;
  const consumed = loadApprovalConsumed({ workspace, agentId: approval.agentId, approvalRequestId: approval.approvalId });
  const started = last(records, "erase-started");
  if (consumed) {
    if (consumed.executionId !== executionId || started?.approvalId !== approval.approvalId || started?.reviewSha256 !== review.reviewSha256) {
      throw new Error("The approval was used for a different erasure.");
    }
  } else {
    const checked = checkGrant(workspace, requestId, review.reviewSha256, { ...approval, requesterUserId }, omissionDigest);
    if (!checked.ok || !checked.approval?.requireDistinctUsers || checked.approval.requiredApprovals < 2 ||
      checked.approval.initiator !== requesterUserId || approvalRequestBindingDigest(checked.approval) !== approval.requestBindingDigest) {
      throw new Error(`AMC could not verify the erasure approval. ${ERASURE_APPROVAL_REQUIREMENT}`);
    }
  }
  appendDsarWorkflowStep(workspace, requestId, records, { action: "erase-started", approvalId: approval.approvalId,
    reviewSha256: review.reviewSha256, pendingSha256: sha256Hex(canonicalize(pending)) });
  if (consumed) return;
  const spent = consumeApprovedExecution({ workspace, approvalId: approval.approvalId, expectedAgentId: approval.agentId, executionId });
  if (!spent.consumed) throw new Error("The approval was already used. Review the request record before retrying.");
}

export function eraseSubjectRequest(workspace: string, requestId: string) {
  return withRequestLock(workspace, () => {
    const { records, opened } = load(workspace, requestId);
    const approval = last(records, "approval"), review = last(records, "review"), search = last(records, "search");
    if (opened.type !== "erasure" || !approval || !review || !search) throw new Error("Review the results and obtain erasure approval first.");
    requirePhase(records, ["approval", "erase-started", "erase-interrupted", "erasure"], "This request cannot run erasure.");
    const previous = last(records, "erasure");
    const settled = previous?.entries.filter(erasureEntrySettled) ?? [];
    const pending = selectedHits(search, review.exclusions).filter(hit => !settled.some(
      entry => entry.eventId === hit.eventId && entry.field === hit.field));
    if (previous && pending.length === 0) return report(workspace, requestId, records);
    approvedStart(workspace, requestId, records, review, approval, pending, boundReviewOmissions(search, review)?.omissionDigest);
    const current = load(workspace, requestId).records;
    let result: ReturnType<typeof executeSubjectErasure>;
    try {
      result = executeSubjectErasure({ workspace, requestId, hits: pending });
    } catch {
      return record(workspace, requestId, current, { action: "erase-interrupted" });
    }
    const auditEventIds = [...new Set([...(previous?.auditEventIds ?? []), ...result.auditEventIds])];
    return record(workspace, requestId, current, { action: "erasure", entries: [...settled, ...result.entries], auditEventIds });
  });
}

type SubjectAccessPackage = {
  schema: "amc.dsar-access/v1";
  requestId: string;
  reviewSha256: string;
  envelope: VaultEnvelope;
  signatureB64: string;
};

function packagePath(requestId: string): string {
  return `.amc/vault/dsar/access/${requestId}.json`;
}

function packageDigest(pack: Omit<SubjectAccessPackage, "signatureB64">): string {
  return sha256Hex(canonicalize(pack));
}

export function openSubjectAccessPackage(workspace: string, pack: SubjectAccessPackage, passphrase: string, publicKeyPem?: string): unknown {
  assertPerson(workspace);
  try {
    const { signatureB64, ...signed } = pack;
    if (signed.schema !== "amc.dsar-access/v1" || !validDsarRequestId(signed.requestId) || !/^[a-f0-9]{64}$/.test(signed.reviewSha256) ||
      !verifyHexDigestAny(packageDigest(signed), signatureB64, publicKeyPem ? [publicKeyPem] : getPurposeKeyHistory(workspace, "artifact-seal"))) {
      throw new Error("Package signature invalid.");
    }
    return JSON.parse(decryptVaultPayload(signed.envelope, passphrase).toString("utf8")) as unknown;
  } catch (cause) {
    throw new Error("The access package could not be verified or opened.", { cause });
  }
}

function savedPackage(workspace: string, requestId: string, access: Step<"access">): SubjectAccessPackage {
  const bytes = readContained(workspace, packagePath(requestId), MAX_PACKAGE_BYTES);
  if (sha256Hex(bytes) !== access.packageSha256) throw new Error("The saved access package does not match its signed record.");
  return JSON.parse(bytes.toString("utf8")) as SubjectAccessPackage;
}

export function exportSubjectRequest(workspace: string, requestId: string, identifiers: readonly string[], passphrase: string, deadlineMs?: number) {
  return withRequestLock(workspace, () => {
    const { records, opened } = load(workspace, requestId);
    const search = last(records, "search"), review = last(records, "review"), access = last(records, "access");
    if (opened.type !== "access" || !search || !review) throw new Error("Review the access request before making a package.");
    requirePhase(records, ["review", "access", "close"], "This request cannot make an access package.");
    if (access) return { report: report(workspace, requestId, records), package: savedPackage(workspace, requestId, access) };
    const omitted = boundReviewOmissions(search, review);
    matchingIdentifiers(workspace, opened, identifiers);
    if (typeof passphrase !== "string" || passphrase.length < 12 || Buffer.byteLength(passphrase) > 1024) {
      throw new Error("Choose a separate recipient passphrase of at least 12 characters and at most 1024 bytes.");
    }
    const projection = readVerifiedSubjectMatches(workspace, selectedHits(search, review.exclusions), identifiers, undefined, deadlineMs);
    const complete = search.complete && projection.complete;
    const omissions = [...new Set([...search.omissions, ...projection.omissions])];
    const historyRefusal = projection.historyRefusal ? oneLineText(projection.historyRefusal, 512) : undefined;
    const plaintext = Buffer.from(JSON.stringify({ requestId, reviewSha256: review.reviewSha256, ...projection, complete, omissions, historyRefusal,
      manualContent: manualContent(omitted?.contentOmissions, omitted?.quarantinedSessions),
      recheckManualContent: manualContent(projection.contentOmissions, projection.quarantinedSessions) }), "utf8");
    if (plaintext.byteLength > MAX_PACKAGE_BYTES / 2) throw new Error("The access package exceeds its size limit.");
    const signed = { schema: "amc.dsar-access/v1" as const, requestId, reviewSha256: review.reviewSha256,
      envelope: encryptVaultPayload(plaintext, passphrase) };
    const pack = { ...signed, signatureB64: signHexDigest(packageDigest(signed), getPrivateKeyPem(workspace, "artifact-seal")) };
    const bytes = Buffer.from(canonicalize(pack), "utf8");
    const accessStep = fitDsarAccessStep({ action: "access", packageSha256: sha256Hex(bytes), fragments: projection.matches.length,
      complete, omissions, coverageFailures: projection.coverageFailures, contentOmissions: projection.contentOmissions,
      ...(projection.quarantinedSessions?.length ? { quarantinedSessions: [...projection.quarantinedSessions] } : {}),
      ...(historyRefusal ? { historyRefusal } : {}) });
    writeContained(workspace, packagePath(requestId), bytes, 0o600);
    return { report: record(workspace, requestId, records, accessStep), package: pack };
  });
}

export function recordSubjectRectificationNote(workspace: string, requestId: string, reason: Step<"rectification-note">["reason"]) {
  return withRequestLock(workspace, () => {
    const { records, opened } = load(workspace, requestId);
    if (opened.type !== "rectification-note") throw new Error("This request does not accept a correction note.");
    requirePhase(records, ["review"], "Review the results before signing a correction note.");
    return record(workspace, requestId, records, { action: "rectification-note", reason });
  });
}

export function closeSubjectRequest(workspace: string, requestId: string) {
  return withRequestLock(workspace, () => {
    const { records, head } = load(workspace, requestId);
    if (head.action === "close") return report(workspace, requestId, records);
    if (head.action !== "access" && head.action !== "erasure" && head.action !== "erase-interrupted" && head.action !== "rectification-note") {
      throw new Error("Record the request outcome before closing it.");
    }
    return record(workspace, requestId, records, { action: "close", outcome: head.action, manualAction: [...MANUAL], outside: [...OUTSIDE] });
  });
}
