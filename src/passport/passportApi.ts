import { captureOrgPairs, assertOrgPairsCurrent, captureOrgPairsAuthority, orgPairBytes } from "../org/preparedOrgPairs.js";
import { verifyLedgerForIssuance } from "../ledger/issuanceVerification.js";
import { capturePassportPolicyReadAdmission, verifyPassportPolicySignatureForApi as verifyPassportPolicySignature } from "./passportReadAdmission.js";
import { captureTransparencyState, assertTransparencyStateCurrent } from "../transparency/workspacePublication.js";
import { appendTransparencyEntryAttemptAsync, captureWorkspaceLogAuthority } from "../transparency/asyncWorkspaceAppend.js";
import { TransparencyMerkleLagError } from "../transparency/merkleIndexState.js";
import { createPassportArtifactAttemptAsync } from "./passportProducer.js";
import { capturePassportBadgeRead } from "./passportLazyReads.js";
import { loadPassportPolicyAttemptAsync, preparePassportPolicyAsync } from "./passportPairPublication.js";
import { passportPublicationFailure, type PassportPublicationOptions } from "./passportPublication.js";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { createApprovalForIntent, consumeApprovedExecution, verifyApprovalForExecution } from "../approvals/approvalEngine.js";
import { appendTransparencyEntry } from "../transparency/logChain.js";
import { PASSPORT_POLICY_CONFIGURED, witnessConfiguration } from "../transparency/configWitness.js";
import { ensureDir, pathExists, readUtf8, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { childPath } from "../utils/pathSafety.js";
import { passportPolicySchema, type PassportPolicy } from "./passportPolicySchema.js";
import {
  defaultPassportExportPath,
  createPassportArtifact,
  inspectPassportArtifact,
  listExportedPassportArtifacts
} from "./passportArtifact.js";
import {
  loadPassportCache,
  loadPassportPolicy,
  passportPolicyPath,
  savePassportPolicy,
  getPassportRevocation,
  passportRevocationStatus,
  revokePassport
} from "./passportStore.js";
import { publishPassportRevocation } from "./passportRevocationList.js";
import { computePassportExpiresTs } from "./passportConstants.js";
import { verifyPassportArtifactFile, verifyPassportWorkspace, type PassportVerifyResult } from "./passportVerifier.js";
import { loadTrustContext, workspaceSelfTrust, type TrustContext } from "../trust/trustContext.js";
import { untrustedReasons } from "../trust/verifierReport.js";

const pendingExportSchema = z.object({
  v: z.literal(1),
  requestId: z.string().min(1),
  approvalRequestId: z.string().min(1),
  intentId: z.string().min(1),
  agentId: z.string().min(1),
  scopeType: z.enum(["WORKSPACE", "NODE", "AGENT"]),
  scopeId: z.string().min(1),
  outFile: z.string().min(1),
  createdTs: z.number().int()
});

function pendingExportDir(workspace: string): string {
  return join(workspace, ".amc", "passport", "pending");
}

function pendingExportPath(workspace: string, approvalRequestId: string): string {
  return childPath(pendingExportDir(workspace), "the pending exports folder", `${approvalRequestId}.json`);
}

function savePendingExport(workspace: string, pending: z.infer<typeof pendingExportSchema>): string {
  ensureDir(pendingExportDir(workspace));
  const path = pendingExportPath(workspace, pending.approvalRequestId);
  writeFileAtomic(path, JSON.stringify(pendingExportSchema.parse(pending), null, 2), 0o600);
  return path;
}

function loadPendingExport(workspace: string, approvalRequestId: string): z.infer<typeof pendingExportSchema> {
  const path = pendingExportPath(workspace, approvalRequestId);
  if (!pathExists(path)) {
    throw new Error(`pending passport export not found: ${approvalRequestId}`);
  }
  return pendingExportSchema.parse(JSON.parse(readUtf8(path)) as unknown);
}

function removePendingExport(workspace: string, approvalRequestId: string): void {
  const path = pendingExportPath(workspace, approvalRequestId);
  if (pathExists(path)) {
    rmSync(path, { force: true });
  }
}

function parseScope(params: {
  scopeType?: string | null;
  scopeId?: string | null;
}): { scopeType: "WORKSPACE" | "NODE" | "AGENT"; scopeId: string } {
  const scopeRaw = String(params.scopeType ?? "WORKSPACE").toUpperCase();
  const scopeType = scopeRaw === "NODE" || scopeRaw === "AGENT" ? scopeRaw : "WORKSPACE";
  const scopeId = scopeType === "WORKSPACE" ? "workspace" : ((params.scopeId ?? "").trim() || "default");
  return {
    scopeType,
    scopeId
  };
}

function badgeStatus(label: "VERIFIED" | "INFORMATIONAL" | "UNTRUSTED"): "VERIFIED" | "INFO" | "UNTRUSTED" {
  if (label === "INFORMATIONAL") {
    return "INFO";
  }
  return label;
}

function riskSummary(passport: ReturnType<typeof inspectPassportArtifact>["passport"]): string {
  const values = passport.strategyFailureRisks;
  const rows = [
    values.ecosystemFocusRisk,
    values.clarityPathRisk,
    values.economicSignificanceRisk,
    values.riskAssuranceRisk,
    values.digitalDualityRisk
  ].filter((row): row is number => typeof row === "number");
  if (rows.length === 0) {
    return "UNKNOWN";
  }
  const avg = rows.reduce((sum, row) => sum + row, 0) / rows.length;
  if (avg >= 80) return "HIGH";
  if (avg >= 60) return "ELEVATED";
  return "MODERATE";
}

function resolveBaseUrl(baseUrl?: string | null): string {
  const trimmed = (baseUrl ?? "").trim();
  return (trimmed.length > 0 ? trimmed : "http://localhost:8787").replace(/\/+$/, "");
}

function encodePath(value: string): string {
  return encodeURIComponent(value);
}

export function passportPublicUrlForApi(params: {
  passportId: string;
  baseUrl?: string | null;
}): string {
  return `${resolveBaseUrl(params.baseUrl)}/api/v1/passport/${encodePath(params.passportId)}`;
}

export function passportVerifyUrlForApi(params: {
  passportId: string;
  baseUrl?: string | null;
}): string {
  return `${resolveBaseUrl(params.baseUrl)}/api/v1/passport/${encodePath(params.passportId)}/verify`;
}

export function passportQrForApi(params: {
  passportId: string;
  baseUrl?: string | null;
  size?: number;
}) {
  const verifyUrl = passportVerifyUrlForApi(params);
  const size = Number.isFinite(params.size) ? Math.max(128, Math.min(1024, Math.trunc(params.size!))) : 256;
  const qrCodeUrl = `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&data=${encodeURIComponent(verifyUrl)}`;
  return {
    verificationUrl: verifyUrl,
    qrCodeUrl
  };
}

function findPassportExportById(workspace: string, passportId: string): {
  file: string;
  sha256: string;
  generatedTs: number;
  scopeType: "WORKSPACE" | "NODE" | "AGENT";
  status: "VERIFIED" | "INFORMATIONAL" | "UNTRUSTED";
} | null {
  return listExportedPassportArtifacts(workspace).find((row) => row.passportId === passportId) ?? null;
}

function passportExpiresTs(passport: ReturnType<typeof inspectPassportArtifact>["passport"]): number {
  return typeof passport.expiresTs === "number" ? passport.expiresTs : computePassportExpiresTs(passport.generatedTs);
}

type PublicVerifyError = {
  code: string;
  message: string;
};

/** Explicit init: witnessed even when a lazy async reader created the (unwitnessed) default policy first. */
export function passportInitForApi(workspace: string) {
  const path = join(workspace, ".amc", "passport", "policy.yaml"), policy = loadPassportPolicy(workspace);
  witnessConfiguration(workspace, PASSPORT_POLICY_CONFIGURED, path);
  return { path, sigPath: `${path}.sig`, policy };
}

export function passportPolicyForApi(workspace: string): {
  policy: PassportPolicy;
  signature: ReturnType<typeof verifyPassportPolicySignature>;
} {
  return {
    policy: loadPassportPolicy(workspace),
    signature: verifyPassportPolicySignature(workspace)
  };
}

export function passportPolicyApplyForApi(params: {
  workspace: string;
  policy: unknown;
}) {
  const parsed = passportPolicySchema.parse(params.policy);
  const saved = savePassportPolicy(params.workspace, parsed);
  const entry = appendTransparencyEntry({
    workspace: params.workspace,
    type: "PASSPORT_POLICY_APPLIED",
    agentId: "workspace",
    artifact: {
      kind: "policy",
      sha256: sha256Hex(Buffer.from(canonicalize(parsed), "utf8")),
      id: "passport-policy"
    }
  });
  return {
    ...saved,
    transparencyHash: entry.hash
  };
}

export function passportReadinessGate(workspace: string): {
  ok: boolean;
  reasons: string[];
  warnings: string[];
} {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const sig = verifyPassportPolicySignature(workspace);
  if (!sig.valid) {
    reasons.push(`PASSPORT_POLICY_UNTRUSTED:${sig.reason ?? "unknown"}`);
  }
  const verify = verifyPassportWorkspace({
    workspace
  });
  if (!verify.ok) {
    warnings.push(...verify.errors.map((row) => `PASSPORT_VERIFY_WARN:${row}`));
  }
  return {
    ok: reasons.length === 0,
    reasons,
    warnings
  };
}

export function passportCreateForApi(params: {
  workspace: string;
  scopeType?: string | null;
  scopeId?: string | null;
  outFile?: string | null;
}) {
  const scope = parseScope(params);
  const outFile = params.outFile?.trim() || defaultPassportExportPath({
    workspace: params.workspace,
    scopeType: scope.scopeType,
    scopeId: scope.scopeId
  });
  return createPassportArtifact({
    workspace: params.workspace,
    scopeType: scope.scopeType,
    scopeId: scope.scopeId,
    outFile: resolve(params.workspace, outFile)
  });
}

export function passportExportLatestForApi(params: {
  workspace: string;
  scopeType?: string | null;
  scopeId?: string | null;
  outFile?: string | null;
}) {
  return passportCreateForApi(params);
}

export function passportVerifyForApi(params: {
  workspace?: string;
  file: string;
  publicKeyPath?: string;
  trust: TrustContext;
}) {
  const verified = verifyPassportArtifactFile({
    workspace: params.workspace,
    file: params.file,
    publicKeyPath: params.publicKeyPath,
    trust: params.trust
  });
  if (verified.ok && verified.passport) {
    appendTransparencyEntry({
      workspace: params.workspace ?? process.cwd(),
      type: "PASSPORT_VERIFIED",
      agentId: "workspace",
      artifact: {
        kind: "amcpass",
        sha256: verified.fileSha256,
        id: verified.passport.passportId
      }
    });
  } else {
    appendTransparencyEntry({
      workspace: params.workspace ?? process.cwd(),
      type: "PASSPORT_VERIFICATION_FAILED",
      agentId: "workspace",
      artifact: {
        kind: "amcpass",
        sha256: verified.fileSha256,
        id: "verify-failed"
      }
    });
  }
  return verified;
}

/** A passport that a person chose in the browser, in base64. AMC checks a copy of its own and keeps none. `signedHere`: this folder made it. */
export function passportVerifyBytesForApi({ workspace, data, trust }: {
  workspace: string; data: string; trust: TrustContext;
}): PassportVerifyResult & { signedHere: boolean } {
  const copies = mkdtempSync(join(tmpdir(), "amc-passport-check-"));
  try {
    const file = join(copies, "chosen.amcpass");
    writeFileSync(file, Buffer.from(data, "base64"), { mode: 0o600, flag: "wx" });
    return { ...passportVerifyForApi({ workspace, file, trust }), signedHere: verifyPassportArtifactFile({ workspace, file, trust: workspaceSelfTrust(workspace) }).ok };
  } finally { rmSync(copies, { recursive: true, force: true }); }
}

export function passportCacheLatestForApi(params: {
  workspace: string;
  scopeType?: string | null;
  scopeId?: string | null;
}) {
  const scope = parseScope(params);
  const cached = loadPassportCache({
    workspace: params.workspace,
    scopeType: scope.scopeType,
    scopeId: scope.scopeId
  });
  return {
    scope,
    passport: cached,
    signature: verifyPassportPolicySignature(params.workspace)
  };
}

export function passportBadgeForApi(params: {
  workspace: string;
  agentId: string;
}) {
  const policy = loadPassportPolicy(params.workspace);
  if (!policy.passportPolicy.governance.allowAgentReadOnlyBadge) {
    throw new Error("passport badge access disabled by policy");
  }
  let passport = loadPassportCache({
    workspace: params.workspace,
    scopeType: "AGENT",
    scopeId: params.agentId
  });
  if (!passport) {
    passport = passportCreateForApi({
      workspace: params.workspace,
      scopeType: "AGENT",
      scopeId: params.agentId
    }).passport;
  }
  // M2-5: a cached passport was VERIFIED when it was made; the badge shows VERIFIED only while the live ledger still passes.
  return renderPassportBadge(passport, passport.status.label === "VERIFIED" && !verifyLedgerForIssuance(params.workspace).ok);
}

function renderPassportBadge(passport: ReturnType<typeof inspectPassportArtifact>["passport"], ledgerNotClean = false) {
  const maturity = typeof passport.maturity.overall === "number" ? `${passport.maturity.overall.toFixed(1)}/5` : "no level yet";
  const assurance = typeof passport.checkpoints.lastAssuranceCert.riskAssuranceScore === "number"
    ? String(Math.round(passport.checkpoints.lastAssuranceCert.riskAssuranceScore))
    : "UNKNOWN";
  const value = typeof passport.valueDimensions.valueScore === "number"
    ? String(Math.round(passport.valueDimensions.valueScore))
    : "UNKNOWN";
  const badge = [
    ledgerNotClean ? "AMC INFO self-issued (ledger not verified now)" : `AMC ${badgeStatus(passport.status.label)} self-issued`,
    `maturity=${maturity}`,
    `assurance=${assurance}`,
    `risks=${riskSummary(passport)}`,
    `value=${value}`,
    `ts=${new Date(passport.generatedTs).toISOString()}`
  ].join(" • ");
  return {
    badge,
    passport
  };
}

/** Internal maintained lazy attempt; presentation never substitutes for its closed actual currentness. */
export async function passportBadgeAttemptForApiAsync(params: Parameters<typeof passportBadgeForApi>[0], options: PassportPublicationOptions = {}) {
  const input = { ...params }, pending = capturePassportBadgeRead(input, { ...options }), actual = await pending.read();
  try {
    actual.assertCurrent();
    return Object.freeze({ result: renderPassportBadge(actual.passport), assertCurrent: actual.assertCurrent,
      publishedPaths: actual.publishedPaths, createdDirectories: actual.createdDirectories, createdHash: actual.createdHash, exportedHash: actual.exportedHash,
      sharedProgressUnknown: actual.sharedProgressUnknown, policyAttempted: actual.policyAttempted, policyReturned: actual.policyReturned });
  } catch (cause) { throw Object.assign(passportPublicationFailure(input.workspace, "badge-presentation", actual.publishedPaths, actual.createdDirectories, null,
    cause, actual.createdHash, actual.exportedHash, actual.sharedProgressUnknown), { policyAttempted: actual.policyAttempted, policyReturned: actual.policyReturned }); }
}

export function passportExportsForApi(workspace: string) {
  return listExportedPassportArtifacts(workspace);
}

export function passportExportRequestForApi(params: {
  workspace: string;
  agentId: string;
  /** Who raises the approval request (P1-78): the authenticated principal, or the CLI's self-reported OS user. */
  initiator: string;
  scopeType?: string | null;
  scopeId?: string | null;
  outFile?: string | null;
}): {
  requestId: string;
  approvalRequestId: string;
  intentId: string;
} {
  const policy = loadPassportPolicy(params.workspace);
  if (!policy.passportPolicy.governance.requireDualControlForExternalSharing) {
    throw new Error("dual-control external sharing disabled; use direct export");
  }
  const scope = parseScope(params);
  const outFile = params.outFile?.trim() || defaultPassportExportPath({
    workspace: params.workspace,
    scopeType: scope.scopeType,
    scopeId: scope.scopeId
  });
  const requestId = `passexp_${randomUUID().replace(/-/g, "")}`;
  const intentId = `passport-export-${requestId}`;
  const approval = createApprovalForIntent({
    workspace: params.workspace,
    initiator: params.initiator,
    agentId: params.agentId,
    intentId,
    toolName: "passport.export",
    // Approval engine ActionClass set does not include GOVERNANCE; SECURITY is
    // the strictest existing class used for governance-grade dual control.
    actionClass: "SECURITY",
    requestedMode: "EXECUTE",
    effectiveMode: "EXECUTE",
    riskTier: "high",
    intentPayload: {
      requestId,
      scopeType: scope.scopeType,
      scopeId: scope.scopeId,
      outFile: resolve(params.workspace, outFile)
    },
    leaseConstraints: {
      scopes: [],
      routeAllowlist: [],
      modelAllowlist: []
    }
  });
  savePendingExport(params.workspace, {
    v: 1,
    requestId,
    approvalRequestId: approval.approval.approvalRequestId,
    intentId,
    agentId: params.agentId,
    scopeType: scope.scopeType,
    scopeId: scope.scopeId,
    outFile: resolve(params.workspace, outFile),
    createdTs: Date.now()
  });
  return {
    requestId,
    approvalRequestId: approval.approval.approvalRequestId,
    intentId
  };
}

export function passportExportExecuteForApi(params: {
  workspace: string;
  approvalRequestId: string;
}) {
  const pending = loadPendingExport(params.workspace, params.approvalRequestId);
  const approval = verifyApprovalForExecution({
    workspace: params.workspace,
    approvalId: pending.approvalRequestId,
    expectedAgentId: pending.agentId,
    expectedIntentId: pending.intentId,
    expectedToolName: "passport.export",
    expectedActionClass: "SECURITY"
  });
  if (!approval.ok) {
    throw new Error(`passport export approval not executable: ${approval.error ?? approval.status ?? "unknown"}`);
  }
  const out = passportExportLatestForApi({
    workspace: params.workspace,
    scopeType: pending.scopeType,
    scopeId: pending.scopeId,
    outFile: pending.outFile
  });
  consumeApprovedExecution({
    workspace: params.workspace,
    approvalId: pending.approvalRequestId,
    expectedAgentId: pending.agentId,
    executionId: pending.requestId
  });
  removePendingExport(params.workspace, pending.approvalRequestId);
  return out;
}

export function passportPublicForApi(params: {
  workspace: string;
  passportId: string;
  baseUrl?: string | null;
}) {
  const found = findPassportExportById(params.workspace, params.passportId);
  if (!found) {
    return null;
  }
  const inspected = inspectPassportArtifact(found.file);
  const revocation = getPassportRevocation(params.workspace, inspected.passport.passportId);
  const expiresTs = passportExpiresTs(inspected.passport);
  const nowTs = Date.now();
  const qr = passportQrForApi({
    passportId: inspected.passport.passportId,
    baseUrl: params.baseUrl
  });
  return {
    passportId: inspected.passport.passportId,
    generatedTs: inspected.passport.generatedTs,
    expiresTs,
    expired: nowTs > expiresTs,
    revoked: revocation !== null,
    revocation,
    scopeType: inspected.passport.scope.type,
    status: inspected.passport.status.label,
    fileSha256: found.sha256,
    verificationUrl: qr.verificationUrl,
    publicUrl: passportPublicUrlForApi({
      passportId: inspected.passport.passportId,
      baseUrl: params.baseUrl
    }),
    qrCodeUrl: qr.qrCodeUrl,
    passport: inspected.passport
  };
}

export function passportVerifyPublicForApi(params: {
  workspace: string;
  passportId: string;
  baseUrl?: string | null;
}) {
  const found = findPassportExportById(params.workspace, params.passportId);
  if (!found) {
    return null;
  }
  // A public verify endpoint: the server operator's trust context decides, never the workspace's own keys.
  const verified = passportVerifyForApi({
    workspace: params.workspace,
    file: found.file,
    trust: loadTrustContext()
  });
  const passport = verified.passport ?? inspectPassportArtifact(found.file).passport;
  // Fail closed: an unreadable or rolled-back signed revocation list counts as revoked-unknown, so ok stays false.
  let revocation: ReturnType<typeof passportRevocationStatus> = null;
  let revocationListError: string | null = null;
  try { revocation = passportRevocationStatus(params.workspace, passport.passportId); }
  catch (error) { revocationListError = error instanceof Error ? error.message : String(error); }
  const expiresTs = passportExpiresTs(passport);
  const nowTs = Date.now();
  const expired = nowTs > expiresTs;
  const revoked = revocation !== null;
  const runtimeErrors: PublicVerifyError[] = verified.errors.map((error) => ({
    code: error.code,
    message: error.message
  }));
  // Intact but untrusted (an unpinned or refused issuer, unanchored proofs): say why, with the key id to pin.
  if (!verified.report.trusted && verified.report.integrity.status === "pass") {
    runtimeErrors.push(...untrustedReasons(verified.report).map((message) => ({ code: "ISSUER_NOT_ADMITTED", message })));
  }
  if (expired && !runtimeErrors.some((error) => error.code === "PASSPORT_EXPIRED")) {
    runtimeErrors.push({
      code: "PASSPORT_EXPIRED",
      message: `passport expired at ${new Date(expiresTs).toISOString()}`
    });
  }
  if (revocationListError !== null && !runtimeErrors.some((error) => error.code === "PASSPORT_REVOCATION_LIST_INVALID")) {
    runtimeErrors.push({ code: "PASSPORT_REVOCATION_LIST_INVALID", message: `the passport revocation list could not be checked: ${revocationListError}` });
  }
  if (revoked && !runtimeErrors.some((error) => error.code === "PASSPORT_REVOKED")) {
    runtimeErrors.push({
      code: "PASSPORT_REVOKED",
      message: `passport revoked at ${new Date(revocation!.revokedTs).toISOString()}`
    });
  }
  const qr = passportQrForApi({
    passportId: passport.passportId,
    baseUrl: params.baseUrl
  });
  return {
    ok: verified.ok && !expired && !revoked && revocationListError === null,
    passportId: passport.passportId,
    verifiedTs: nowTs,
    fileSha256: verified.fileSha256,
    expired,
    expiresTs,
    revoked,
    revocation,
    verificationUrl: qr.verificationUrl,
    publicUrl: passportPublicUrlForApi({
      passportId: passport.passportId,
      baseUrl: params.baseUrl
    }),
    qrCodeUrl: qr.qrCodeUrl,
    errors: runtimeErrors,
    passport,
    report: verified.report
  };
}

/**
 * The passport in `file` when it is intact and this workspace's own artifact-seal key signed it (an expired passport may
 * still be revoked); null otherwise. Revocation reads the expiry from here, never from a file nobody checked.
 */
function ownVerifiedPassport(workspace: string, file: string, passportId: string): { expiresTs: number; sha256: string } | null {
  const verified = verifyPassportArtifactFile({ file, trust: workspaceSelfTrust(workspace) });
  const intact = verified.errors.every((error) => error.code === "PASSPORT_EXPIRED") && verified.report.issuerAdmission.status === "pass";
  return intact && verified.passport?.passportId === passportId ? { expiresTs: passportExpiresTs(verified.passport), sha256: verified.fileSha256 } : null;
}

export function passportRevokeForApi(params: {
  workspace: string;
  passportId: string;
  reason?: string | null;
  revokedBy?: string | null;
  /** A .amcpass this workspace made, when it is not under .amc/passport/exports; it must verify as this workspace's own. */
  file?: string;
}) {
  const found = params.file === undefined ? findPassportExportById(params.workspace, params.passportId) : { file: params.file, sha256: "" };
  if (!found) {
    return null;
  }
  const own = ownVerifiedPassport(params.workspace, found.file, params.passportId);
  if (params.file !== undefined && own === null) {
    throw new Error(`${params.file} is not a passport this workspace signed (it was changed, or another workspace made it), so nothing was revoked. `
      + "Pass the passport's id instead, or the unchanged .amcpass file this workspace exported.");
  }
  const entry = revokePassport({
    workspace: params.workspace,
    passportId: params.passportId,
    reason: params.reason,
    revokedBy: params.revokedBy
  });
  // The signed list an outsider can check. The local revocation above already holds on this machine if signing fails.
  let signedList: ReturnType<typeof publishPassportRevocation> | null = null;
  let signedListError: string | null = null;
  try {
    // An export whose file no longer verifies gives no expiry: its row is then never pruned.
    signedList = publishPassportRevocation(params.workspace, { passportId: params.passportId, reason: entry.reason ?? "unspecified",
      expiresTs: own?.expiresTs ?? null });
  } catch (error) {
    signedListError = error instanceof Error ? error.message : String(error);
  }
  appendTransparencyEntry({
    workspace: params.workspace,
    type: "PASSPORT_REVOKED",
    agentId: "workspace",
    artifact: {
      kind: "amcpass",
      sha256: own?.sha256 ?? found.sha256,
      id: params.passportId
    }
  });
  return {
    revoked: true,
    passportId: params.passportId,
    revokedTs: entry.revokedTs,
    reason: entry.reason,
    revokedBy: entry.revokedBy,
    signedList,
    signedListError
  };
}

export function passportRegistryForApi(params: {
  workspace: string;
  page?: number | null;
  pageSize?: number | null;
  baseUrl?: string | null;
}) {
  const all = listExportedPassportArtifacts(params.workspace);
  const nowTs = Date.now();
  const pageSize = Math.max(1, Math.min(100, Math.trunc(params.pageSize ?? 20)));
  const page = Math.max(1, Math.trunc(params.page ?? 1));
  const total = all.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const start = (page - 1) * pageSize;
  const items = all.slice(start, start + pageSize).map((row) => {
    const revocation = getPassportRevocation(params.workspace, row.passportId);
    const expiresTs = computePassportExpiresTs(row.generatedTs);
    const qr = passportQrForApi({
      passportId: row.passportId,
      baseUrl: params.baseUrl
    });
    return {
      passportId: row.passportId,
      generatedTs: row.generatedTs,
      expiresTs,
      expired: nowTs > expiresTs,
      revoked: revocation !== null,
      revocation,
      scopeType: row.scopeType,
      status: row.status,
      fileSha256: row.sha256,
      verificationUrl: qr.verificationUrl,
      publicUrl: passportPublicUrlForApi({
        passportId: row.passportId,
        baseUrl: params.baseUrl
      }),
      qrCodeUrl: qr.qrCodeUrl
    };
  });
  return {
    page,
    pageSize,
    total,
    totalPages,
    items
  };
}

/** Internal startup capture before another initializer can yield. Existing bodies need no fresh Sign authority. */
export function capturePassportInitialization(workspace: string, options: PassportPublicationOptions = {}) {
  const caller = { ...options }; caller.beforePublish?.(); caller.assertInputsCurrent?.();
  const path = join(workspace, ".amc", "passport", "policy.yaml"), before = captureOrgPairs([path]);
  const original = orgPairBytes(before, path) === null ? captureOrgPairsAuthority(workspace) : () => {};
  const beforePublish = () => { caller.beforePublish?.(); original(); };
  const assertInputsCurrent = () => { caller.assertInputsCurrent?.(); assertOrgPairsCurrent(before); };
  beforePublish(); assertInputsCurrent();
  return Object.freeze({ async initialize() {
    beforePublish(); assertInputsCurrent();
    const loaded = await loadPassportPolicyAttemptAsync(workspace, { beforePublish, assertInputsCurrent });
    loaded.assertCurrent(); witnessConfiguration(workspace, PASSPORT_POLICY_CONFIGURED, path); return { path, sigPath: `${path}.sig`, policy: loaded.policy };
  } });
}
/** The explicit init path (`amc passport init`): it witnesses the policy, unlike the lazy readers. */
export async function passportPolicyForApiAsync(workspace: string, options: PassportPublicationOptions = {}): Promise<ReturnType<typeof passportPolicyForApi>> {
  const loaded = await loadPassportPolicyAttemptAsync(workspace, options, "init");
  loaded.assertCurrent(); witnessConfiguration(workspace, PASSPORT_POLICY_CONFIGURED, passportPolicyPath(workspace));
  const signature = verifyPassportPolicySignature(workspace); loaded.assertCurrent();
  return { policy: loaded.policy, signature };
}
/** Internal actual maintained suffix retains the genuine pair; SDK result shape stays unchanged. */
export async function passportPolicyApplyAttemptForApiAsync(params: Parameters<typeof passportPolicyApplyForApi>[0], options: PassportPublicationOptions = {}) {
  const workspace = params.workspace, policy = passportPolicySchema.parse(structuredClone(params.policy)), caller = { ...options };
  caller.beforePublish?.(); caller.assertInputsCurrent?.();
  const logAuthority = captureWorkspaceLogAuthority(workspace), logBefore = captureTransparencyState(workspace, true);
  const beforePublish = () => { caller.beforePublish?.(); logAuthority.assertCurrent(); };
  const originalInputs = () => { caller.assertInputsCurrent?.(); assertTransparencyStateCurrent(logBefore); };
  originalInputs();
  const prepared = await preparePassportPolicyAsync(workspace, policy, { beforePublish, assertInputsCurrent: originalInputs });
  const saved = prepared.publish(), paths = Object.freeze([saved.path, saved.sigPath]);
  let transparencyHash: string | null = null;
  const assertCurrent = () => { prepared.assertCurrent(); logAuthority.assertCurrent(); };
  try {
    const appended = await appendTransparencyEntryAttemptAsync({ workspace, type: "PASSPORT_POLICY_APPLIED", agentId: "workspace",
      artifact: { kind: "policy", sha256: sha256Hex(canonicalize(policy)), id: "passport-policy" } }, {
      beforeCommit() { assertCurrent(); assertTransparencyStateCurrent(logBefore); }, beforeMember: assertCurrent
    });
    transparencyHash = appended.entry.hash;
    const assertPublishedCurrent = () => { assertCurrent(); appended.assertCurrent(); };
    assertPublishedCurrent();
    return Object.freeze({ result: { ...saved, transparencyHash }, assertCurrent: assertPublishedCurrent, publishedPaths: paths, createdDirectories: prepared.createdDirectories });
  } catch (cause) {
    if (cause instanceof TransparencyMerkleLagError) transparencyHash = cause.entryHash;
    throw passportPublicationFailure(workspace, "policy-log", paths, prepared.createdDirectories, null, cause, transparencyHash);
  }
}
export async function passportPolicyApplyForApiAsync(params: Parameters<typeof passportPolicyApplyForApi>[0], options: PassportPublicationOptions = {}) {
  const result = (await passportPolicyApplyAttemptForApiAsync(params, options)).result;
  witnessConfiguration(params.workspace, PASSPORT_POLICY_CONFIGURED, result.path); return result;
}
export async function passportCreateAttemptForApiAsync(params: Parameters<typeof passportCreateForApi>[0], options: PassportPublicationOptions = {}) {
  const input = structuredClone(params), scope = parseScope(input);
  const outFile = input.outFile?.trim() || defaultPassportExportPath({ workspace: input.workspace, scopeType: scope.scopeType, scopeId: scope.scopeId });
  return createPassportArtifactAttemptAsync({ workspace: input.workspace, scopeType: scope.scopeType, scopeId: scope.scopeId, outFile: resolve(input.workspace, outFile) }, { ...options });
}
export async function passportCreateForApiAsync(params: Parameters<typeof passportCreateForApi>[0], options: PassportPublicationOptions = {}) {
  return (await passportCreateAttemptForApiAsync(params, options)).result;
}

/** Fixed direct export: legacy refusal, explicit BUNDLE admission and the genuine ordinary constructor. */
export async function passportExportLatestAttemptForApiAsync(params: Parameters<typeof passportExportLatestForApi>[0], options: PassportPublicationOptions = {}) {
  const input = structuredClone(params), caller = { ...options }, workspace = resolve(input.workspace); input.workspace = workspace;
  const actor = caller.beforePublish, inputs = caller.assertInputsCurrent;
  const { intrinsic } = capturePassportPolicyReadAdmission(workspace);
  // Internal currentness exists even when neither external actor was supplied.
  const beforePublish = () => { intrinsic(); actor?.(); intrinsic(); };
  const assertInputsCurrent = inputs === undefined ? undefined : () => { intrinsic(); inputs(); intrinsic(); };
  intrinsic();
  const actual = await passportCreateAttemptForApiAsync(input, { beforePublish, assertInputsCurrent });
  const createdHash = actual.result.transparencyCreatedHash, exportedHash = actual.result.transparencyExportedHash;
  const assertCurrent = () => { try { intrinsic(); actual.assertCurrent(); intrinsic(); }
    catch (cause) { throw passportPublicationFailure(workspace, "export-currentness", actual.publishedPaths, actual.createdDirectories, null,
      cause, createdHash, exportedHash, true); } };
  assertCurrent(); return Object.freeze({ ...actual, assertCurrent });
}
