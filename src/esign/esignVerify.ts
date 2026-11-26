import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { listApprovalDecisions, loadApprovalRequestRecord } from "../approvals/approvalChainStore.js";
import type { ApprovalRequestRecord } from "../approvals/approvalSchemas.js";
import { loadTimeConfig } from "../time/tsaClient.js";
import { evaluateTime, DEFAULT_TOLERANCE_MINUTES } from "../time/timeEvidence.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { applicableEsignRule, floorEsignSelectors } from "./esignEnforce.js";
import { listEsignatureIds, readEsignatureRow, type EsignatureRow } from "./esignLedger.js";
import { esignPolicyChangeAt, readEsignPolicy } from "./esignPolicy.js";
import { esignProblem, esignRequiredFor } from "./esignQuorum.js";
import { closedMeaningLabel, ESIGN_LIMITS, esignatureSha256, manifestationLine, recordDigestOf, signingStatement } from "./esignRecord.js";
import type { Esignature, EsignAttachment, EsignSelector, SignedRecord } from "./esignSchemas.js";

type SignatureStatus = "valid" | "invalid" | "orphan";
export interface SignatureCheck {
  signatureId: string;
  status: SignatureStatus;
  reasons: string[];
  manifestation: string;
  printedName: string;
  userId: string;
  meaning: { id: string; label: string };
  signedAt: string;
  attestedTime: string | null;
  ledger: { sessionId: string; eventId: string; eventHash: string; row: Record<string, unknown> } | null;
}

const withReasons = (check: SignatureCheck, extra: readonly string[]): SignatureCheck => {
  const reasons = [...check.reasons, ...extra];
  return { ...check, reasons, status: reasons.length === 0 ? "valid" : "invalid" };
};
type RecordStatus = "complete" | "missing" | "invalid" | "not-required";
export interface RecordCheck {
  /** `unreadable-signature`: a signature row that is missing, unsealed, edited or malformed; its id is the signature id. */
  record: { kind: SignedRecord["kind"] | "unreadable-signature"; id: string; recordDigest: string | null };
  required: unknown;
  signatures: SignatureCheck[];
  missing: string[];
  status: RecordStatus;
}
export interface EsignReport {
  ok: boolean;
  status: "verified" | "invalid" | "esign-required-missing";
  exitCode: 0 | 1 | 3;
  records: RecordCheck[];
  orphans: SignatureCheck[];
  notices: readonly string[];
}

function toleranceMinutes(workspace: string): number {
  try { return loadTimeConfig(workspace).toleranceMinutes; } catch { return DEFAULT_TOLERANCE_MINUTES; }
}

/** The checks every signature shares: sealed row, embedded copy, chain link, digests, statement, policy entry, time. */
function checkSignature(workspace: string, record: Esignature, chain: EsignAttachment["chain"] | null, request: ApprovalRequestRecord | null,
  reason: string | null = null): SignatureCheck {
  const reasons: string[] = [];
  let row: EsignatureRow | null = null;
  try { row = readEsignatureRow(workspace, record.signatureId); } catch { reasons.push("ledger-row-missing-or-unverified"); }
  if (row !== null) {
    if (canonicalize(row.record) !== canonicalize(record)) reasons.push("ledger-row-differs");
    if (chain !== null && (chain.eventId !== row.eventId || chain.eventHash !== row.eventHash)) reasons.push("chain-link");
    if (row.recordSha256 !== esignatureSha256(row.record)) reasons.push("record-sha256");
    const attested = row.time.attested;
    if (attested !== null) {
      if (attested.messageImprint.digest !== row.recordSha256) reasons.push("time-imprint");
      for (const finding of evaluateTime({ claimedAt: record.signedAt, upper: attested, toleranceMinutes: toleranceMinutes(workspace) }).findings) reasons.push(`time-${finding}`);
    }
  }
  if (record.recordDigest !== recordDigestOf(record.record)) reasons.push("record-digest");
  const label = closedMeaningLabel(record.meaning.id);
  if (label !== null && label !== record.meaning.label) reasons.push("meaning-label");
  // Each signature is checked under the statement format it was made with: version 1 when it names none (review M3-3).
  const statement = signingStatement({ record: record.record, meaning: record.meaning, printedName: record.signer.printedName, username: record.signer.username, request,
    version: record.statementVersion ?? 1, reason });
  if (sha256Hex(statement) !== record.statementSha256) reasons.push("statement");
  if (record.policy !== null) {
    const change = esignPolicyChangeAt(workspace, record.policy.sequence);
    if (change?.change !== "install" || change.policySha256 !== record.policy.policySha256) reasons.push("policy-reference");
  }
  const attested = row?.time.attested ?? null;
  return {
    signatureId: record.signatureId, status: reasons.length === 0 ? "valid" : "invalid", reasons,
    manifestation: manifestationLine(record, attested === null ? null : { tsa: attested.tsa.subject, genTime: attested.genTime }),
    printedName: record.signer.printedName, userId: record.signer.userId, meaning: record.meaning, signedAt: record.signedAt,
    attestedTime: attested?.genTime ?? null,
    ledger: row === null ? null : { sessionId: row.sessionId, eventId: row.eventId, eventHash: row.eventHash, row: row.row }
  };
}

function recordStatus(signatures: readonly SignatureCheck[], missing: readonly string[], required: boolean): RecordStatus {
  if (signatures.some(signature => signature.status === "invalid")) return "invalid";
  if (missing.length > 0) return "missing";
  return required ? "complete" : "not-required";
}

/** Signatures embedded in one request's decisions, checked against the signed request (design 7). */
export function checkApprovalSignatures(workspace: string, agentId: string, approvalId: string): RecordCheck {
  const request = loadApprovalRequestRecord({ workspace, agentId, approvalRequestId: approvalId, requireValidSignature: true });
  const decisions = listApprovalDecisions({ workspace, agentId: request.agentId, approvalRequestId: request.approvalRequestId, includeUncounted: true });
  const tolerance = toleranceMinutes(workspace) * 60_000;
  const signatures: SignatureCheck[] = [];
  const missing: string[] = [];
  for (const decision of decisions) {
    if (decision.esign === undefined) {
      if (esignRequiredFor(request, decision.decision)) missing.push(decision.approvalDecisionId);
      continue;
    }
    const required = esignRequiredFor(request, decision.decision) ? request.esignRequirement! : null;
    const problem = esignProblem(required, request, decision, decision.esign);
    const late = Math.abs(Date.parse(decision.esign.record.signedAt) - decision.decisionTs) > tolerance;
    signatures.push(withReasons(checkSignature(workspace, decision.esign.record, decision.esign.chain, request, decision.reason),
      [...(problem === null ? [] : [`binding-${problem}`]), ...(late ? ["signed-at"] : [])]));
  }
  return { record: { kind: "approval-decision", id: request.approvalRequestId, recordDigest: null }, required: request.esignRequirement ?? null,
    signatures, missing, status: recordStatus(signatures, missing, request.esignRequirement !== undefined) };
}

function readRows(workspace: string): { rows: EsignatureRow[]; unreadable: string[] } {
  const rows: EsignatureRow[] = [];
  const unreadable: string[] = [];
  for (const id of listEsignatureIds(workspace)) {
    try { rows.push(readEsignatureRow(workspace, id)); } catch { unreadable.push(id); }
  }
  return { rows, unreadable };
}
const allRows = (workspace: string): EsignatureRow[] => readRows(workspace).rows;

function requiredFor(workspace: string, selector: EsignSelector): boolean {
  return applicableEsignRule([selector], readEsignPolicy(workspace), floorEsignSelectors()) !== null;
}

/** Signatures over one exported file (`record-digest`), matched by the file's sha256. */
export function checkFileSignatures(workspace: string, file: string): RecordCheck {
  const bytes = readFileSync(file);
  const sha256 = sha256Hex(bytes);
  const signatures = allRows(workspace).filter(row => row.record.record.kind === "record-digest" && row.record.record.sha256 === sha256)
    .map(row => checkSignature(workspace, row.record, null, null));
  const required = requiredFor(workspace, "record-digest");
  const missing = required && !signatures.some(signature => signature.status === "valid") ? [basename(file)] : [];
  return { record: { kind: "record-digest", id: sha256, recordDigest: null }, required, signatures, missing, status: recordStatus(signatures, missing, required) };
}

/** Signatures over a validation package, matched by its package digest; every record field must equal the package's own. */
export function checkPackageSignatures(workspace: string, body: { agentId: string; type: string; packageDigestSha256: string; binderSha256: string;
  workspaceSignerId: string }): RecordCheck {
  const expected: SignedRecord = { kind: "validation-package", agentId: body.agentId, type: body.type, packageDigestSha256: body.packageDigestSha256,
    binderSha256: body.binderSha256, workspaceSignerId: body.workspaceSignerId };
  const signatures = allRows(workspace)
    .filter(row => row.record.record.kind === "validation-package" && row.record.record.packageDigestSha256 === body.packageDigestSha256)
    .map(row => withReasons(checkSignature(workspace, row.record, null, null),
      canonicalize(row.record.record) === canonicalize(expected) ? [] : ["record-source"]));
  const required = requiredFor(workspace, "validation-package");
  const missing = required && !signatures.some(signature => signature.status === "valid") ? [body.packageDigestSha256] : [];
  return { record: { kind: "validation-package", id: body.packageDigestSha256, recordDigest: recordDigestOf(expected) }, required, signatures, missing,
    status: recordStatus(signatures, missing, required) };
}

/**
 * Every signature row and every approval request that carries a requirement. An approval row that no decision embeds is
 * an orphan: reported, never counted. File and package rows are checked without their source (that needs --file or
 * --validation-package).
 */
export function checkAllSignatures(workspace: string, opts: { agentId?: string; since?: number; requests: readonly ApprovalRequestRecord[] }): {
  records: RecordCheck[]; orphans: SignatureCheck[];
} {
  const read = readRows(workspace);
  const rows = read.rows.filter(row => opts.since === undefined || Date.parse(row.record.signedAt) >= opts.since);
  const requestKeys = new Map<string, { agentId: string; approvalId: string }>();
  for (const request of opts.requests) {
    if (request.esignRequirement !== undefined && (opts.since === undefined || request.createdTs >= opts.since)) {
      requestKeys.set(`${request.agentId}/${request.approvalRequestId}`, { agentId: request.agentId, approvalId: request.approvalRequestId });
    }
  }
  for (const row of rows) {
    const signed = row.record.record;
    if (signed.kind === "approval-decision" && (opts.agentId === undefined || signed.agentId === opts.agentId)) {
      requestKeys.set(`${signed.agentId}/${signed.approvalRequestId}`, { agentId: signed.agentId, approvalId: signed.approvalRequestId });
    }
  }
  // A row that no longer reads cannot be filtered by agent or date; it fails every --all report rather than vanish from it.
  const records: RecordCheck[] = read.unreadable.map(id => ({ record: { kind: "unreadable-signature" as const, id, recordDigest: null }, required: null,
    signatures: [], missing: [], status: "invalid" as const }));
  const embedded = new Set<string>();
  for (const { agentId, approvalId } of requestKeys.values()) {
    try {
      const check = checkApprovalSignatures(workspace, agentId, approvalId);
      for (const signature of check.signatures) embedded.add(signature.signatureId);
      records.push(check);
    } catch {
      records.push({ record: { kind: "approval-decision", id: approvalId, recordDigest: null }, required: null, signatures: [],
        missing: [], status: "invalid" });
    }
  }
  const orphans: SignatureCheck[] = [];
  for (const row of rows) {
    const signed = row.record.record;
    if (signed.kind === "approval-decision") {
      if (!embedded.has(row.record.signatureId) && (opts.agentId === undefined || signed.agentId === opts.agentId)) {
        orphans.push({ ...checkSignature(workspace, row.record, null, null), status: "orphan" });
      }
      continue;
    }
    if (opts.agentId !== undefined && (signed.kind !== "validation-package" || signed.agentId !== opts.agentId)) continue;
    const check = checkSignature(workspace, row.record, null, null);
    records.push({ record: { kind: signed.kind, id: signed.kind === "record-digest" ? signed.sha256 : signed.packageDigestSha256,
      recordDigest: row.record.recordDigest }, required: null, signatures: [check], missing: [], status: recordStatus([check], [], false) });
  }
  return { records, orphans };
}

/** Exit 0 when every required signature is present and valid, 1 when any present one is invalid (invalid wins), 3 when one is missing. */
export function esignReport(records: RecordCheck[], orphans: SignatureCheck[] = []): EsignReport {
  const invalid = records.some(record => record.status === "invalid");
  const missing = records.some(record => record.status === "missing");
  const status = invalid ? "invalid" : missing ? "esign-required-missing" : "verified";
  return { ok: status === "verified", status, exitCode: invalid ? 1 : missing ? 3 : 0, records, orphans, notices: ESIGN_LIMITS };
}

/** True when the workspace has anything to report: a policy (any state), a floor selector, or a signature row. */
export function esignInUse(workspace: string): boolean {
  // A refused organisation floor throws here: whether signatures are required cannot be known, so callers report it.
  const floor = floorEsignSelectors();
  return readEsignPolicy(workspace).state !== "absent" || floor.length > 0 || listEsignatureIds(workspace).length > 0;
}
