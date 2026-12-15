import { readFileSync } from "node:fs";
import { assuranceCertSchema, type AssuranceRun, type AssuranceWaiver } from "./assuranceSchema.js";
import {
  activeAssuranceWaiver,
  assuranceLatestCertificatePath,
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

function listAssuranceRuns(workspace: string): AssuranceRun[] {
  return listAssuranceRunIds(workspace)
    .map((runId) => loadAssuranceRun(workspace, runId))
    .filter((row): row is AssuranceRun => Boolean(row));
}

export function latestAssuranceRun(workspace: string, subject?: { scope: AssuranceRun["scope"]; through: number }): AssuranceRun | null {
  return listAssuranceRuns(workspace)
    .filter(run => !subject || (run.scope.type === subject.scope.type && run.scope.id === subject.scope.id && run.generatedTs <= subject.through))
    .sort((a, b) => b.generatedTs - a.generatedTs)[0] ?? null;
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
