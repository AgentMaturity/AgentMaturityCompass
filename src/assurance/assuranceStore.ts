import type { AuditWindow } from "../audit/binderCollector.js";
import { openLedger } from "../ledger/ledger.js";
import { readdirSync, readFileSync } from "node:fs";
import { assuranceCertSchema, assuranceRunSchema, type AssuranceRun, type AssuranceWaiver } from "./assuranceSchema.js";
import {
  activeAssuranceWaiver,
  assuranceLatestCertificatePath,
  assuranceCertificatesDir,
  assuranceTimestampedCertificatePath,
  assuranceRunJsonPath,
  listAssuranceRunIds,
  listAssuranceWaivers,
  loadAssuranceFindings,
  loadAssuranceRun,
  verifyAssurancePolicySignature
} from "./assurancePolicyStore.js";
import { pathExists } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { verifyAssuranceCertificateFile } from "./assuranceVerifier.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import { readVerified } from "../crypto/signing/verifiedArtifacts.js";

import type { TransparencyEntry } from "../transparency/logSchema.js";
import { captureAssuranceSource, scopeIdHash } from "./assuranceCertificates.js";
import { assertOrgPairsCurrent, captureOrgFiles, orgPairBytes } from "../org/preparedOrgPairs.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";

function listAssuranceRuns(workspace: string): AssuranceRun[] {
  return listAssuranceRunIds(workspace)
    .map((runId) => loadAssuranceRun(workspace, runId))
    .filter((row): row is AssuranceRun => Boolean(row));
}

export function latestAssuranceRun(workspace: string): AssuranceRun | null {
  return listAssuranceRuns(workspace)
    .sort((a, b) => b.generatedTs - a.generatedTs)[0] ?? null;
}

/**
 * Pick from authenticated metadata only. If the catalog cannot establish the newest
 * matching run, withholding the score is safer than silently reusing an older pass.
 * Only that run needs the more expensive report and ledger checks.
 */
export function auditAssuranceSource({ workspace, scope, start, through }: AuditWindow) {
  try {
    let latest: { run: AssuranceRun; sha256: string } | null = null;
    for (const runId of listAssuranceRunIds(workspace)) {
      const path = assuranceRunJsonPath(workspace, runId), signature = path + ".sig";
      const pair = captureOrgFiles([path, signature], workspace), body = orgPairBytes(pair, path), sig = orgPairBytes(pair, signature);
      if (!body || !sig || !verifyAuditorSignatureBytes(workspace, "BUNDLE", body, sig).valid) return null;
      const run = assuranceRunSchema.parse(JSON.parse(body.toString("utf8")));
      if (run.runId !== runId) return null;
      if (run.scope.type !== scope.type || run.scope.id !== scope.id || run.generatedTs < start || run.generatedTs > through) continue;
      if (!latest || latest.run.generatedTs < run.generatedTs) latest = { run, sha256: sha256Hex(body) };
    }
    if (!latest) return null;
    const source = captureAssuranceSource({ workspace, runId: latest.run.runId });
    if (sha256Hex(source.runBytes) !== latest.sha256 || source.reportSha256 !== source.recordedReportSha256) return null;
    // The runner records the result before publishing its signed run directory.
    // A missing or interrupted latest publication must never reveal a previous pass.
    if (scope.type !== "AGENT" || !scope.id) return null;
    const ledger = openLedger(workspace, { readonly: true });
    try {
      const [current, previous] = ledger.listAssuranceRuns(scope.id).filter(row => row.ts <= through && row.ts >= start);
      if (!current || previous?.ts === current.ts || current.assurance_run_id !== source.run.runId ||
          current.report_json_sha256 !== source.reportSha256 || current.run_seal_sig !== source.runSealSig) return null;
    } finally { ledger.close(); }
    source.assertSourceCurrent();
    return { run: source.run, findings: source.findings.findings, threshold: source.policy.assurancePolicy.thresholds.minRiskAssuranceScore,
      runDigest: latest.sha256, findingsDigest: sha256Hex(source.findingsBytes) };
  } catch { return null; }
}

export function assuranceRunSummary(workspace: string, runId: string): {
  run: AssuranceRun | null;
  findings: ReturnType<typeof loadAssuranceFindings>;
} {
  return {
    run: loadAssuranceRun(workspace, runId),
    findings: loadAssuranceFindings(workspace, runId)
  };
}

/** The latest certificate as found, verified or not: for readiness gates and inspection that must see an invalid one. */
export function inspectLatestAssuranceCertificate(workspace: string):
  | {
      file: string;
      sha256: string;
      cert: ReturnType<typeof assuranceCertSchema.parse>;
      verify: ReturnType<typeof verifyAssuranceCertificateFile>;
    }
  | null {
  const file = assuranceLatestCertificatePath(workspace);
  if (!pathExists(file)) {
    return null;
  }
  const verify = verifyAssuranceCertificateFile({ file, trust: workspaceSelfTrust(workspace) });
  if (!verify.cert) {
    return null;
  }
  return {
    file,
    sha256: sha256Hex(readFileSync(file)),
    cert: assuranceCertSchema.parse(verify.cert),
    verify
  };
}

/**
 * The latest certificate only when it verifies (WP37), read through the verified-artifact registry (AXE-35): binders
 * and passports must not embed an unverified status.
 */
export function latestAssuranceCertificateSummary(workspace: string): ReturnType<typeof inspectLatestAssuranceCertificate> {
  const file = assuranceLatestCertificatePath(workspace);
  if (!pathExists(file)) return null;
  const read = readVerified("assurance-certificate", { file, trust: workspaceSelfTrust(workspace) });
  return read.status === "verified" ? { file, sha256: read.fileSha256, cert: assuranceCertSchema.parse(read.artifact), verify: read.verification } : null;
}

/**
 * Only a successful, recorded issuance for this subject is eligible. A newer
 * issuance for a different agent can replace latest.amccert. The per-issuance
 * copy must match the signed log, and a missing newest copy cannot revive an
 * earlier pass. The receipt is a lookup hint, never the trust decision.
 */
export function auditAssuranceCertificate({ workspace, scope, start, through }: AuditWindow,
  entries: readonly TransparencyEntry[]): ReturnType<typeof inspectLatestAssuranceCertificate> {
  const subject = scope.type === "AGENT" ? scope.id : "workspace";
  const event = entries.filter(row => row.type === "ASSURANCE_CERT_ISSUED" && row.agentId === subject && row.artifact.kind === "amccert").at(-1);
  if (!event?.artifact.id) return null;
  try {
    const folder = assuranceCertificatesDir(workspace);
    const files = readdirSync(folder, { withFileTypes: true })
      .filter(row => row.isFile() && /^[0-9]+\.amccert$/.test(row.name))
      .map(row => Number.parseInt(row.name, 10))
      .filter(ts => ts >= start && ts <= through).sort((a, b) => b - a);
    for (const ts of files) {
      const file = assuranceTimestampedCertificatePath(workspace, ts);
      const receipt = file + ".sha256";
      const hint = orgPairBytes(captureOrgFiles([receipt], workspace), receipt);
      if (hint?.toString("utf8").trim() !== event.artifact.sha256) continue;
      const source = captureOrgFiles([file], workspace);
      const read = readVerified("assurance-certificate", { file, trust: workspaceSelfTrust(workspace) });
      assertOrgPairsCurrent(source);
      if (read.status !== "verified" || read.fileSha256 !== event.artifact.sha256) return null;
      const cert = assuranceCertSchema.parse(read.artifact);
      if (cert.certId !== event.artifact.id || cert.issuedTs !== ts ||
          cert.scope.type !== scope.type || cert.scope.idHash !== scopeIdHash(scope.type, scope.id)) return null;
      return { file, sha256: read.fileSha256, cert, verify: read.verification };
    }
  } catch { return null; }
  return null;
}

export function assuranceWaiverStatus(workspace: string, nowTs = Date.now()): {
  active: AssuranceWaiver | null;
  waivers: AssuranceWaiver[];
} {
  return {
    active: activeAssuranceWaiver(workspace, nowTs),
    waivers: listAssuranceWaivers(workspace)
  };
}

export function assurancePolicyTrusted(workspace: string): boolean {
  return verifyAssurancePolicySignature(workspace).valid;
}
