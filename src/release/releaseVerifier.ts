import { copyFileSync, existsSync as pathExists, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { releaseManifestSchema } from "./releaseSchema.js";
import { verifyReleaseManifest } from "./releaseSigner.js";
import { cleanupDir, fileSha256, mkTmp, runTarExtract } from "./releaseUtils.js";
import { scanExtractedReleaseForSecrets, secretScanSchema } from "./releaseSecretScan.js";
import { buildVerifierReport, checkSignature, type IssuerAdmission, type TrustContext, type VerifierReportV1 } from "../trust/index.js";
import { fileSha256 as artifactSha256 } from "../trust/signatureCheck.js";

export interface ReleaseVerifyResult {
  ok: boolean;
  manifest?: ReturnType<typeof releaseManifestSchema.parse>;
  errors: string[];
  summary: {
    packageName: string;
    version: string;
    commit: string;
    tag: string | null;
  } | null;
  report: VerifierReportV1;
}

function readSig(path: string): string {
  return readFileSync(path, "utf8").trim();
}

function resolveBundleRoot(extractDir: string): string {
  return join(extractDir, "amc-release");
}

export function printReleaseBundleSummary(bundleFile: string): {
  manifest: ReturnType<typeof releaseManifestSchema.parse>;
  files: string[];
} {
  const tmp = mkTmp("amc-release-print-");
  try {
    runTarExtract(resolve(bundleFile), tmp);
    const root = resolveBundleRoot(tmp);
    const manifest = releaseManifestSchema.parse(JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")));
    const files = [
      "manifest.json",
      "manifest.sig",
      "keys/release-signing.pub",
      "artifacts/npm",
      "artifacts/sbom",
      "artifacts/licenses",
      "artifacts/provenance",
      "artifacts/docker",
      "checks/secret-scan.json"
    ];
    return { manifest, files };
  } finally {
    cleanupDir(tmp);
  }
}

/**
 * Verifies a .amcrelease offline. keys/release-signing.pub and --pubkey only locate the signer; the manifest
 * signature needs a key the trust context admits for the release purpose (P0-09). ok equals report.trusted.
 * `inspect` sees the extracted bundle after its artifact digests were checked (HP-41 installed-release binding);
 * it must not throw, and it vouches for nothing: the caller still requires ok.
 */
export function verifyReleaseBundle(bundleFile: string, trust: TrustContext, pubkeyPath?: string,
  inspect?: (root: string, manifest: ReturnType<typeof releaseManifestSchema.parse>) => void): ReleaseVerifyResult {
  const tmp = mkTmp("amc-release-verify-");
  const errors: string[] = [];
  const signatures: IssuerAdmission[] = [];
  // The digest the report names is of the very bytes extracted and checked: a private copy, so a bundle file replaced
  // while it is verified cannot lend its name to a result it did not earn (HP-41 binds an installation to this digest).
  const local = join(tmp, "bundle.amcrelease");
  let sha256: string | null = null;
  const report = () => buildVerifierReport({ artifact: { kind: "release", path: bundleFile, sha256: sha256 ?? artifactSha256(resolve(bundleFile)) },
    context: trust, integrityErrors: errors, signatures, anchoring: { status: "not-applicable", detail: null } });
  try {
    copyFileSync(resolve(bundleFile), local);
    sha256 = artifactSha256(local);
    const extracted = join(tmp, "extracted");
    mkdirSync(extracted);
    runTarExtract(local, extracted);
    const root = resolveBundleRoot(extracted);
    const manifestPath = join(root, "manifest.json");
    const sigPath = join(root, "manifest.sig");
    const embeddedPath = join(root, "keys", "release-signing.pub");
    const manifest = releaseManifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")));
    const sig = readSig(sigPath);
    const check = checkSignature({ signature: "manifest.sig", purpose: "release", context: trust,
      verify: pem => verifyReleaseManifest(manifest, sig, pem),
      candidates: [pubkeyPath ? readFileSync(resolve(pubkeyPath), "utf8") : null, pathExists(embeddedPath) ? readFileSync(embeddedPath, "utf8") : null] });
    signatures.push(check.admission);
    if (!check.verified) {
      errors.push("manifest signature verification failed");
    }

    const checks: Array<{ path: string; expected: string; label: string }> = [
      { path: "artifacts/npm/agent-maturity-compass-" + manifest.package.version + ".tgz", expected: manifest.artifacts.npmTgzSha256, label: "npm tgz" },
      { path: "artifacts/sbom/sbom.cdx.json", expected: manifest.artifacts.sbomSha256, label: "sbom" },
      { path: "artifacts/licenses/licenses.json", expected: manifest.artifacts.licensesSha256, label: "licenses" },
      { path: "artifacts/provenance/provenance.json", expected: manifest.artifacts.provenanceSha256, label: "provenance" },
      { path: "checks/secret-scan.json", expected: manifest.artifacts.secretScanSha256, label: "secret scan" },
      { path: "artifacts/docker/image.json", expected: manifest.artifacts.dockerImageSha256, label: "docker metadata" }
    ];
    for (const check of checks) {
      // A signed artifact the bundle lacks is an integrity failure, never an unreadable bundle (HP-41 reads the two apart).
      let actual: string;
      try { actual = fileSha256(join(root, check.path)); } catch { actual = "missing or unreadable"; }
      if (actual !== check.expected) {
        errors.push(`${check.label} sha mismatch: expected ${check.expected}, got ${actual}`);
      }
    }
    inspect?.(root, manifest);

    const secretScan = secretScanSchema.safeParse(JSON.parse(readFileSync(join(root, "checks", "secret-scan.json"), "utf8")));
    if (!secretScan.success) {
      errors.push("secret scan report is invalid");
    } else if (secretScan.data.status !== "PASS" || secretScan.data.findings.some(finding => finding.severity === "HIGH")) {
      errors.push("secret scan report does not establish a passing scan");
    }

    // Inspect the same extracted bytes whose hashes were verified, including
    // members of the compressed npm artifact; compressed text is not coverage.
    const rescan = scanExtractedReleaseForSecrets(root);
    if (rescan.status !== "PASS") {
      errors.push("bundle content secret scan failed");
    }

    const verdict = report();
    return {
      ok: verdict.trusted,
      errors,
      report: verdict,
      manifest,
      summary: {
        packageName: manifest.package.name,
        version: manifest.package.version,
        commit: manifest.package.git.commit,
        tag: manifest.package.git.tag
      }
    };
  } catch (error) {
    errors.push(String(error));
    return {
      ok: false,
      errors,
      summary: null,
      report: report()
    };
  } finally {
    cleanupDir(tmp);
  }
}
