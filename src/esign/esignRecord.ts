import { approvalRequestBindingDigest, type ApprovalDecisionKind, type ApprovalRequestRecord } from "../approvals/approvalSchemas.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { ESIGN_MEANING_LABELS, type Esignature, type SignedRecord } from "./esignSchemas.js";

/**
 * The two limits every signing surface states (design L1, L2) and the responsibility sentence (section 0). Printed beside
 * the statement, never inside it: the statement is hashed into each record, so its wording must not move with these.
 */
export const ESIGN_LIMITS = [
  "AMC supplies electronic signature controls. Compliance with 21 CFR Part 11 or EU Annex 11 is the customer's validated process.",
  "Limit: anyone holding this workspace's signing keys can forge a signature record.",
  "Limit: AMC cannot tell that two accounts belong to two different people."
] as const;

export function recordDigestOf(record: SignedRecord): string {
  return sha256Hex(canonicalize(record));
}

export function esignatureSha256(record: Esignature): string {
  return sha256Hex(canonicalize(record));
}

/** The engine replaces an erasure decision's reason with fixed text; the signed record digests the reason actually written. */
export function recordedDecisionReason(request: Pick<ApprovalRequestRecord, "toolName">, decision: ApprovalDecisionKind, reason: string): string {
  if (request.toolName !== "amc.vault.dsar.erase") return reason;
  return decision === "DENY" ? "Erasure review denied." : "Erasure review approved.";
}

export function approvalDecisionRecord(request: ApprovalRequestRecord, decision: ApprovalDecisionKind, reason: string): SignedRecord {
  return {
    kind: "approval-decision", agentId: request.agentId, approvalRequestId: request.approvalRequestId,
    requestBindingDigest: approvalRequestBindingDigest(request), decision, mode: decision === "APPROVE_EXECUTE" ? "EXECUTE" : "SIMULATE",
    reasonSha256: sha256Hex(recordedDecisionReason(request, decision, reason))
  };
}

/** The label a closed meaning always carries; null for an organisation meaning (its label comes from the signed policy). */
export function closedMeaningLabel(id: string): string | null {
  return Object.hasOwn(ESIGN_MEANING_LABELS, id) ? ESIGN_MEANING_LABELS[id as keyof typeof ESIGN_MEANING_LABELS] : null;
}

/** Top-level facts of the reviewed authorization intent, one line each, in key order (bounded). */
function intentLines(request: ApprovalRequestRecord): string[] {
  const intent = request.authorizationIntent ?? {};
  const lines = Object.keys(intent).sort().flatMap(key => {
    const value = intent[key];
    return ["string", "number", "boolean"].includes(typeof value) ? [`  ${oneLineText(key, 64)}: ${oneLineText(String(value), 200)}`] : [];
  }).slice(0, 20);
  const review = intent.review as { contentDigest?: unknown } | undefined;
  if (typeof review?.contentDigest === "string") lines.push(`  evolve landing, review content digest: ${oneLineText(review.contentDigest, 80)}`);
  return lines;
}

/** The current statement format, written as `statementVersion` into each new signature made with its reason at hand. */
export const ESIGN_STATEMENT_VERSION = 2;
/** How much of the canonical call arguments the statement shows before it truncates them (and names the digest of the whole). */
const MAX_ARGUMENT_CHARS = 4_000;
const MAX_REASON_CHARS = 1_000;

/**
 * Version 2 (review M3-3): the request's full call arguments as canonical JSON, escaped onto one line so no value can
 * start a line of its own; bounded, with a stated truncation and the digest of the whole value. A request that kept no
 * arguments says they are bound only by the request binding digest.
 */
function argumentLines(request: ApprovalRequestRecord): string[] {
  if (request.authorizationIntent === undefined) return ["  call arguments: not kept with this request; they are bound only by the request binding digest"];
  const full = canonicalize(request.authorizationIntent);
  if (full.length <= MAX_ARGUMENT_CHARS) return [`  call arguments (canonical JSON): ${oneLineText(full, MAX_ARGUMENT_CHARS)}`];
  return [`  call arguments (canonical JSON, the first ${MAX_ARGUMENT_CHARS} of ${full.length} characters): ${oneLineText(full, MAX_ARGUMENT_CHARS)}`,
    `  [arguments truncated here; sha256 of the full canonical arguments: ${sha256Hex(full)}]`];
}

function subjectLines(record: SignedRecord, request: ApprovalRequestRecord | null, version: 1 | 2, reason: string | null): string[] {
  switch (record.kind) {
    case "approval-decision":
      if (version === 2) return [
        `Approval request ${oneLineText(record.approvalRequestId, 128)} for agent ${oneLineText(record.agentId, 128)}`,
        ...(request === null ? [] : [`  tool: ${oneLineText(request.toolName, 128)}; action class: ${request.actionClass}`, ...argumentLines(request)]),
        `  request binding digest: ${record.requestBindingDigest}`,
        `  decision: ${record.decision}; mode: ${record.mode}`,
        reason === null ? "  reason: not available" : reason.length > MAX_REASON_CHARS
          ? `  reason (the first ${MAX_REASON_CHARS} of ${reason.length} characters): ${oneLineText(reason, MAX_REASON_CHARS)}` : `  reason: ${oneLineText(reason, MAX_REASON_CHARS)}`,
        `  reason digest: ${record.reasonSha256}`
      ];
      return [
        `Approval request ${oneLineText(record.approvalRequestId, 128)} for agent ${oneLineText(record.agentId, 128)}`,
        ...(request === null ? [] : [`  tool: ${oneLineText(request.toolName, 128)}; action class: ${request.actionClass}`, ...intentLines(request)]),
        `  request binding digest: ${record.requestBindingDigest}`,
        `  decision: ${record.decision}; mode: ${record.mode}; reason digest: ${record.reasonSha256}`
      ];
    case "validation-package":
      return [
        `Validation package (${oneLineText(record.type, 64)}) for agent ${oneLineText(record.agentId, 128)}`,
        `  package digest: ${record.packageDigestSha256}`,
        `  binder digest: ${record.binderSha256}`,
        "  AMC shows the digests, not the binder content; reviewing the content is your procedure."
      ];
    case "record-digest":
      return [
        `File ${oneLineText(record.fileName, 255)} (${record.sizeBytes} bytes)`,
        `  sha256: ${record.sha256}`,
        ...(record.label === "" ? [] : [`  label: ${oneLineText(record.label, 200)}`]),
        "  AMC shows the name, size and hash, not the content; reviewing the content is your procedure."
      ];
  }
}

/**
 * The exact text printed before the password prompt (what you see is what you sign). Pure: verification recomputes it
 * from the record and its signed source, and refuses a record whose `statementSha256` does not match.
 */
export function signingStatement(input: {
  record: SignedRecord; meaning: { id: string; label: string }; printedName: string; username: string;
  request: ApprovalRequestRecord | null;
  /** Absent: version 1 (signatures made before review M3-3). */ version?: 1 | 2;
  /** Version 2, an approval decision: the reason as recorded, whose digest is in the record; null when it is not at hand. */ reason?: string | null;
}): string {
  return [
    "Electronic signature",
    ...subjectLines(input.record, input.request, input.version ?? 1, input.reason ?? null),
    `Meaning: ${oneLineText(input.meaning.label, 200)} (${oneLineText(input.meaning.id, 70)})`,
    `Signer: ${oneLineText(input.printedName, 256)} (${oneLineText(input.username, 256)})`,
    `Record digest: ${recordDigestOf(input.record)}`,
    "Your password is required to sign. Signing has the meaning shown above."
  ].join("\n");
}

function recordLabel(record: SignedRecord): string {
  switch (record.kind) {
    case "approval-decision": return `approval decision ${record.approvalRequestId}`;
    case "validation-package": return `validation package ${record.packageDigestSha256.slice(0, 16)}`;
    case "record-digest": return `file ${record.fileName}`;
  }
}

/**
 * One line per signature, the same everywhere (design 6.1), terminal-escaped. `current` names what the registry says
 * now, never rewriting the record.
 */
export function manifestationLine(record: Esignature, attested: { tsa: string; genTime: string } | null,
  current?: { username: string | null; revoked: boolean }): string {
  const when = record.signedAt.replace("T", " ").replace(/\.\d+Z$|Z$/, "");
  const now = current === undefined ? "" : current.revoked ? " (account revoked since)"
    : current.username !== null && current.username !== record.signer.username ? ` (now: ${current.username})` : "";
  const time = attested === null ? "claimed host clock" : `attested by ${attested.tsa} at ${attested.genTime}`;
  return oneLineText(`Signed by ${record.signer.printedName} (${record.signer.username})${now} on ${when} UTC, meaning: ${record.meaning.label}; `
    + `${recordLabel(record.record)}; record ${record.recordDigest.slice(0, 16)}; time: ${time}`, 1024);
}
