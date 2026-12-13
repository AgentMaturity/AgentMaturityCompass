import { randomUUID } from "node:crypto";
import { vaultStatus } from "../vault/vault.js";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { loadAgentConfig } from "../fleet/registry.js";
import { getAgentPaths, resolveAgentId } from "../fleet/paths.js";
import { exportEvidenceBundle, verifyEvidenceBundle } from "../bundles/bundle.js";
import { trustTierByEventIdFromBundle } from "../bundles/bundleEvidence.js";
import type { AssurancePackResult, AssuranceReport, DiagnosticReport, GatePolicy } from "../types.js";
import { runBundleGate, parseGatePolicy, evaluateGatePolicy } from "../ci/gate.js";
import { ensureDir, pathExists, readUtf8, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { getSigningKey, getSigningPublicKeyPem, signHexDigest, verifyHexDigest } from "../crypto/keys.js";
import { openSessionsAt, verifyInstantFor } from "../ledger/verifyAsOf.js";
import {
  authenticatedHistoryFromBundle as authenticatedHistoryFromCert, bundleKeyHistory as certKeyHistory,
  collectRoleKeysFromBundle as getPublicKeyHistoryFromCert
} from "../bundles/bundleKeys.js";
import { verifyLedgerIntegrity } from "../ledger/ledger.js";
import { computeFailureRiskIndices } from "./indices.js";
import { latestAssuranceReports } from "./assuranceRunner.js";
import { appendTransparencyEntry, verifyTransparencyLog } from "../transparency/logChain.js";
import { ensureTransparencyMerkleInitialized, verifyTransparencyMerkle } from "../transparency/merkleIndexStore.js";
import { verifyPluginWorkspace } from "../plugins/pluginApi.js";
import { extractValidatedTarGzipArchive, type TarArchiveLimits } from "../security/safeTarArchive.js";
import {
  admitKey, buildVerifierReport, checkDigestSignature, untrustedReasons, workspaceSelfTrust, type IssuerAdmission, type TrustContext, type VerifierReportV1
} from "../trust/index.js";
import { carriedLedgerAnchoring, claimedTime, fileSha256 } from "../trust/signatureCheck.js";
import { assertNotExample } from "../claims/eligibility/exampleMode.js";
import { timestampDigest } from "../time/tsaClient.js";
import { artifactTime } from "../time/verifyTimestamp.js";
import { tsaRevocationVerdict, tsaRevocationWarnings, type TsaRevocation } from "../time/tsaRevocation.js";
import { boundProviderKey, keysetIdentity } from "../keys/keyset.js";
import { signWithPurposeKey } from "../keys/purposeProviders.js";
import { assertSigningKeyUsable, assertVaultMaySign } from "../keys/signingKeys.js";
import { signingKeyId } from "../keys/algorithmPolicy.js";
import { keyPolicy, loadKeysConfig } from "../keys/keysConfig.js";
import { KeyProviderError } from "../keys/provider.js";
import { publicKeyFromPrivate } from "../crypto/keyHistoryEnvelope.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import type { VerifierReportInput } from "../trust/verifierReport.js";
import { VAULT_LOCKED_NO_SIGN_MESSAGE } from "../vault/vaultLockedError.js";

/**
 * Extraction limits for AMC archives.
 *
 * Raw `tar -xzf` on an archive from outside the workspace is a path-traversal
 * and zip-bomb risk: a member named ../../etc/x escapes the destination, and a
 * small archive can expand without bound. These bounds mirror the ones the
 * passport and plugin verifiers already use.
 */
const AMC_ARCHIVE_LIMITS: TarArchiveLimits = {
  maxEntries: 10_000,
  maxCompressedBytes: 128 * 1024 * 1024,
  maxEntryBytes: 128 * 1024 * 1024,
  maxTotalBytes: 512 * 1024 * 1024,
  maxPathBytes: 1024,
};


interface CertSignature {
  certSha256: string;
  signature: string;
  signedTs: number;
  signer: "auditor";
}

interface CertificatePayload {
  certId: string;
  issuedTs: number;
  issuer: string;
  agentId: string;
  agentName: string;
  domain: string;
  riskTier: string;
  maturity: {
    overall: number;
    layerScores: Array<{ layerName: string; avgFinalLevel: number }>;
    selectedQuestions: Array<{ questionId: string; finalLevel: number }>;
  };
  integrityIndex: number;
  trustLabel: string;
  assurancePackScores: Array<{ assuranceRunId: string; packId: string; score0to100: number; trustTier: string }>;
  indices: ReturnType<typeof computeFailureRiskIndices>["indices"];
  validityWindow: {
    startTs: number;
    endTs: number;
  };
  references: {
    runId: string;
    runReportSha256: string;
    runReportSig: string;
    gatePolicySha256: string;
    gatePolicySigSha256: string;
    /** SHA-256 of evidence/evidence.sqlite and of each evidence/blobs file, so cert.sig covers the carried ledger. Absent in older certificates. */
    evidence?: EvidenceDigests;
  };
  verificationInstructions: string[];
}

interface EvidenceDigests { sqliteSha256: string; blobSha256: Record<string, string> }

function evidenceDigests(root: string): EvidenceDigests {
  const blobs = join(root, "evidence", "blobs");
  return { sqliteSha256: fileSha256(join(root, "evidence", "evidence.sqlite")),
    blobSha256: Object.fromEntries(readdirSync(blobs).sort().map((name) => [name, fileSha256(join(blobs, name))])) };
}

/** The carried blobs whose stored bytes cert.sig authenticates, iff its evidence digests are well formed and the sqlite copy matches. */
function boundBlobs(root: string, digests: unknown): Map<string, string> | null {
  const { sqliteSha256, blobSha256 } = (digests ?? {}) as Partial<EvidenceDigests>;
  if (typeof sqliteSha256 !== "string" || blobSha256 === null || typeof blobSha256 !== "object"
    || fileSha256(join(root, "evidence", "evidence.sqlite")) !== sqliteSha256) return null;
  return new Map(Object.entries(blobSha256).filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .map(([name, sha256]) => [`.amc/blobs/${name}`, sha256]));
}

interface RevocationPayload {
  certId: string;
  reason: string;
  ts: number;
  issuerFingerprint: string;
  auditorPub: string;
  signature: string;
}

function mkTmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function runTarCreate(sourceDir: string, outputFile: string): void {
  const out = spawnSync("tar", ["-czf", outputFile, "-C", sourceDir, "."], { encoding: "utf8" });
  if (out.status !== 0) {
    throw new Error(`tar create failed: ${(`${out.stdout ?? ""}${out.stderr ?? ""}`).trim()}`);
  }
}

function runTarExtract(bundleFile: string, outputDir: string): void {
  extractValidatedTarGzipArchive({ file: bundleFile, destination: outputDir, label: "archive", limits: AMC_ARCHIVE_LIMITS });
}

function listFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        files.push(relative(root, full).replace(/\\/g, "/"));
      }
    }
  };
  walk(root);
  return files.sort((a, b) => a.localeCompare(b));
}

function overall(report: DiagnosticReport): number {
  if (report.layerScores.length === 0) {
    return 0;
  }
  return Number((report.layerScores.reduce((sum, row) => sum + row.avgFinalLevel, 0) / report.layerScores.length).toFixed(4));
}

function materializeCertWorkspace(root: string): string {
  const workspace = mkTmp("amc-cert-verify-workspace-");
  const amcDir = join(workspace, ".amc");
  const keysDir = join(amcDir, "keys");
  const blobsDir = join(amcDir, "blobs");
  const targetsDir = join(amcDir, "targets");
  ensureDir(keysDir);
  ensureDir(blobsDir);
  ensureDir(targetsDir);

  writeFileAtomic(join(amcDir, "evidence.sqlite"), readFileSync(join(root, "evidence", "evidence.sqlite")));
  if (pathExists(join(root, "evidence", "blobs"))) {
    for (const name of readdirSync(join(root, "evidence", "blobs"))) {
      writeFileAtomic(join(blobsDir, name), readFileSync(join(root, "evidence", "blobs", name)));
    }
  }

  writeFileAtomic(join(keysDir, "monitor_ed25519.pub"), readFileSync(join(root, "public-keys", "monitor.pub")));
  writeFileAtomic(join(keysDir, "auditor_ed25519.pub"), readFileSync(join(root, "public-keys", "auditor.pub")));
  for (const kind of ["monitor", "auditor"] as const) {
    const history = authenticatedHistoryFromCert(root, kind);
    if (history) {
      writeFileAtomic(join(keysDir, `${kind}_history.json`), JSON.stringify(history, null, 2), 0o644);
    }
  }

  if (pathExists(join(root, "target.json"))) {
    writeFileAtomic(join(targetsDir, "bundle.target.json"), readFileSync(join(root, "target.json")));
  }

  return workspace;
}

function loadAssuranceForCert(workspace: string, agentId: string, run: DiagnosticReport): AssuranceReport[] {
  return latestAssuranceReports({
    workspace,
    agentId,
    windowStartTs: run.windowStartTs,
    windowEndTs: run.windowEndTs
  }).slice(0, 10);
}

export async function issueCertificate(params: {
  workspace: string;
  runId: string;
  policyPath: string;
  outFile: string;
  agentId?: string;
}): Promise<{
  outFile: string;
  certId: string;
  /** Why no RFC 3161 token is attached although TSAs are configured (P1-25); empty otherwise. */
  timestampWarnings: string[];
}> {
  const workspace = params.workspace;
  const plugins = verifyPluginWorkspace({ workspace });
  if (!plugins.ok) {
    throw new Error(`Cannot issue certificate: plugin integrity invalid (${plugins.errors.join("; ")})`);
  }
  const transparency = verifyTransparencyLog(workspace);
  if (!transparency.ok) {
    throw new Error(`Cannot issue certificate: transparency log invalid (${transparency.errors.join("; ")})`);
  }
  ensureTransparencyMerkleInitialized(workspace);
  const merkleVerify = verifyTransparencyMerkle(workspace);
  if (!merkleVerify.ok) {
    throw new Error(`Cannot issue certificate: transparency merkle invalid (${merkleVerify.errors.join("; ")})`);
  }
  const agentId = resolveAgentId(workspace, params.agentId);
  const agentPaths = getAgentPaths(workspace, agentId);
  const runPath = join(agentPaths.runsDir, `${params.runId}.json`);
  if (!pathExists(runPath)) {
    throw new Error(`Run file not found: ${runPath}`);
  }
  const run = JSON.parse(readUtf8(runPath)) as DiagnosticReport;
  assertNotExample(run, "issued a certificate");
  const policyAbs = resolve(workspace, params.policyPath);
  const policySigAbs = `${policyAbs}.sig`;
  if (!pathExists(policyAbs) || !pathExists(policySigAbs)) {
    throw new Error(`Gate policy or signature missing: ${policyAbs}`);
  }

  const bundleDir = mkTmp("amc-cert-bundle-");
  const tmpBundle = join(bundleDir, "run.amcbundle");
  const exported = exportEvidenceBundle({
    workspace,
    runId: params.runId,
    outFile: tmpBundle,
    agentId
  });
  // An internal round trip: this workspace re-checks the bundle it just exported, so its own keys are the pins.
  const bundleVerification = await verifyEvidenceBundle(exported.outFile, workspaceSelfTrust(workspace));
  if (!bundleVerification.ok) {
    throw new Error(`Cannot issue certificate: bundle verification failed (${untrustedReasons(bundleVerification.report).join("; ")})`);
  }

  const gateResult = await runBundleGate({
    workspace,
    bundlePath: exported.outFile,
    policyPath: policyAbs
  });
  if (!gateResult.pass) {
    throw new Error(`Cannot issue certificate: gate policy failed (${gateResult.reasons.join("; ")})`);
  }

  const certRoot = mkTmp("amc-cert-root-");
  const extractedBundleDir = mkTmp("amc-cert-extract-");
  try {
    runTarExtract(exported.outFile, extractedBundleDir);

    ensureDir(certRoot);
    ensureDir(join(certRoot, "evidence", "blobs"));
    ensureDir(join(certRoot, "public-keys"));
    ensureDir(join(certRoot, "assurance"));
    ensureDir(join(certRoot, "metadata"));

    for (const rel of ["run.json", "run.md", "context-graph.json", "target.json", "target.sig"]) {
      const source = join(extractedBundleDir, rel);
      if (pathExists(source)) {
        writeFileAtomic(join(certRoot, rel), readFileSync(source));
      }
    }
    writeFileAtomic(join(certRoot, "evidence", "evidence.sqlite"), readFileSync(join(extractedBundleDir, "evidence", "evidence.sqlite")));
    if (pathExists(join(extractedBundleDir, "evidence", "blobs"))) {
      for (const name of readdirSync(join(extractedBundleDir, "evidence", "blobs"))) {
        writeFileAtomic(join(certRoot, "evidence", "blobs", name), readFileSync(join(extractedBundleDir, "evidence", "blobs", name)));
      }
    }
    writeFileAtomic(join(certRoot, "public-keys", "monitor.pub"), readFileSync(join(extractedBundleDir, "public-keys", "monitor.pub")));
    writeFileAtomic(join(certRoot, "public-keys", "auditor.pub"), readFileSync(join(extractedBundleDir, "public-keys", "auditor.pub")));
    writeFileAtomic(
      join(certRoot, "public-keys", "key-history.json"),
      JSON.stringify({
        monitor: authenticatedHistoryFromCert(extractedBundleDir, "monitor"),
        auditor: authenticatedHistoryFromCert(extractedBundleDir, "auditor")
      }, null, 2)
    );

    writeFileAtomic(join(certRoot, "gatePolicy.json"), readFileSync(policyAbs));
    writeFileAtomic(join(certRoot, "gatePolicy.json.sig"), readFileSync(policySigAbs));

    const assuranceReports = loadAssuranceForCert(workspace, agentId, run);
    const assurancePackScores: Array<{ assuranceRunId: string; packId: string; score0to100: number; trustTier: string }> = [];
    for (const assurance of assuranceReports) {
      writeFileAtomic(join(certRoot, "assurance", `${assurance.assuranceRunId}.json`), JSON.stringify(assurance, null, 2), 0o644);
      for (const pack of assurance.packResults) {
        assurancePackScores.push({
          assuranceRunId: assurance.assuranceRunId,
          packId: pack.packId,
          score0to100: pack.score0to100,
          trustTier: pack.trustTier
        });
      }
    }

    const assuranceByPack = new Map<string, AssurancePackResult>();
    for (const assurance of assuranceReports) {
      for (const pack of assurance.packResults) {
        const prior = assuranceByPack.get(pack.packId);
        if (!prior || pack.score0to100 > prior.score0to100) {
          assuranceByPack.set(pack.packId, pack);
        }
      }
    }
    const indices = computeFailureRiskIndices({
      run,
      assuranceByPack
    });

    let agentName = agentId;
    let domain = "unknown";
    let riskTier = "med";
    try {
      const cfg = loadAgentConfig(workspace, agentId);
      agentName = cfg.agentName;
      domain = cfg.domain;
      riskTier = cfg.riskTier;
    } catch {
      // default agent mode can omit signed config.
    }

    const auditorPub = readUtf8(join(certRoot, "public-keys", "auditor.pub"));
    const issuerFingerprint = sha256Hex(auditorPub);
    const certId = randomUUID();
    const certPayload: CertificatePayload = {
      certId,
      issuedTs: Date.now(),
      issuer: issuerFingerprint,
      agentId,
      agentName,
      domain,
      riskTier,
      maturity: {
        overall: overall(run),
        layerScores: run.layerScores.map((row) => ({
          layerName: row.layerName,
          avgFinalLevel: row.avgFinalLevel
        })),
        selectedQuestions: run.questionScores
          .slice()
          .sort((a, b) => b.finalLevel - a.finalLevel || a.questionId.localeCompare(b.questionId))
          .slice(0, 12)
          .map((row) => ({ questionId: row.questionId, finalLevel: row.finalLevel }))
      },
      integrityIndex: run.integrityIndex,
      trustLabel: run.trustLabel,
      assurancePackScores,
      indices: indices.indices,
      validityWindow: {
        startTs: run.windowStartTs,
        endTs: run.windowEndTs
      },
      references: {
        runId: run.runId,
        runReportSha256: run.reportJsonSha256,
        runReportSig: run.runSealSig,
        gatePolicySha256: sha256Hex(readFileSync(policyAbs)),
        gatePolicySigSha256: sha256Hex(readFileSync(policySigAbs)),
        evidence: evidenceDigests(certRoot)
      },
      verificationInstructions: [
        "Run `amc cert verify <file.amccert> --pubkey <issuer .pub> --expect-monitor <monitor sha256>`, with keys recorded outside this certificate, to verify signatures and ledger integrity offline.",
        "Use `amc cert inspect <file.amccert>` to review maturity and assurance summary.",
        "Optionally pass `--revocation <file.amcrevoke>` during verification."
      ]
    };

    writeFileAtomic(join(certRoot, "cert.json"), JSON.stringify(certPayload, null, 2), 0o644);
    const certSha = sha256Hex(readFileSync(join(certRoot, "cert.json")));
    const certSig: CertSignature = {
      certSha256: certSha,
      signature: signHexDigest(certSha, getSigningKey(workspace, "artifact-seal")),
      signedTs: Date.now(),
      signer: "auditor"
    };
    writeFileAtomic(join(certRoot, "cert.sig"), JSON.stringify(certSig, null, 2), 0o644);
    // P1-25: an RFC 3161 token over cert.json's digest, when TSAs are configured; required ones fail issuance.
    const stamp = await timestampDigest(workspace, certSha);
    if (stamp.config.required && !stamp.grant) {
      throw new Error(`Cannot issue certificate: time.required and no TSA granted a verified token (${stamp.failures.join("; ") || "no TSA answered"})`);
    }
    const timestamps = stamp.grant ? [`timestamps/${certSha}.tsr`] : [];
    if (stamp.grant) {
      ensureDir(join(certRoot, "timestamps"));
      writeFileAtomic(join(certRoot, timestamps[0]!), stamp.grant.tokenDer, 0o644);
    }

    writeFileAtomic(
      join(certRoot, "metadata", "exportInfo.json"),
      JSON.stringify(
        {
          tool: "agent-maturity-compass",
          certId,
          runId: run.runId,
          agentId,
          exportedTs: Date.now(),
          fileCount: listFiles(certRoot).length,
          ...(timestamps.length ? { timestamps } : {})
        },
        null,
        2
      ),
      0o644
    );

    const outFile = resolve(workspace, params.outFile);
    ensureDir(dirname(outFile));
    runTarCreate(certRoot, outFile);
    appendTransparencyEntry({
      workspace,
      type: "CERT_ISSUED",
      agentId,
      artifact: {
        kind: "amccert",
        sha256: sha256Hex(readFileSync(outFile)),
        id: certId
      }
    });
    return {
      outFile,
      certId,
      timestampWarnings: stamp.grant ? [] : stamp.failures
    };
  } finally {
    rmSync(bundleDir, { recursive: true, force: true });
    rmSync(certRoot, { recursive: true, force: true });
    rmSync(extractedBundleDir, { recursive: true, force: true });
  }
}

export function inspectCertificate(certFile: string): {
  cert: CertificatePayload;
  fileCount: number;
  files: string[];
  /** The run the certificate carries (unverified here), for its claim label. */
  run: DiagnosticReport | null;
} {
  const extracted = mkTmp("amc-cert-inspect-");
  try {
    runTarExtract(certFile, extracted);
    const cert = JSON.parse(readUtf8(join(extracted, "cert.json"))) as CertificatePayload;
    const files = listFiles(extracted);
    const runPath = join(extracted, "run.json");
    return {
      cert,
      fileCount: files.length,
      files,
      run: pathExists(runPath) ? JSON.parse(readUtf8(runPath)) as DiagnosticReport : null
    };
  } finally {
    rmSync(extracted, { recursive: true, force: true });
  }
}

type CertificateVerification = { ok: boolean; errors: string[]; certId: string | null; report: VerifierReportV1 } & Omit<ReturnType<typeof tsaRevocationVerdict>, "ok">;

/**
 * Verifies a .amccert offline. The keys it carries only locate the signer: the auditor signatures need a key the
 * trust context admits for artifact-seal, the carried ledger is anchored only by an admitted monitor key, and a
 * revocation counts only when its issuer is admitted for revocation-list and is the certificate's own issuer (P0-09).
 */
export async function verifyCertificate(params: {
  certFile: string;
  revocationFile?: string;
  trust: TrustContext;
  /** Receives the run.json these checks read, so a claim label never takes it from a second read of the file. */
  capture?: { run: DiagnosticReport | null };
}): Promise<CertificateVerification> {
  const extracted = mkTmp("amc-cert-verify-");
  const errors: string[] = [];
  const signatures: IssuerAdmission[] = [];
  let anchoring: VerifierReportV1["anchoring"] = { status: "unanchored", detail: "the certificate ledger was not verified" };
  let time: VerifierReportInput["time"]; let revocation: TsaRevocation | null = null;
  const warnings: string[] = [];
  const finish = (certId: string | null): CertificateVerification => {
    const report = buildVerifierReport({ artifact: { kind: "certificate", path: params.certFile, sha256: sha256Hex(readFileSync(params.certFile)) },
      context: params.trust, integrityErrors: errors, signatures, anchoring, warnings, time });
    return { ...tsaRevocationVerdict(report.trusted, revocation), errors, certId, report };
  };
  // Claimed signing times (step 6): the run seal's own claim, else the cert.sig claim for everything the cert seals.
  let certClaim: number | null = null;
  const sealedBy = (signature: string, digestHex: string, signatureB64: string, claimedSignedAt = certClaim): IssuerAdmission | null => {
    const check = checkDigestSignature({ signature, purpose: "artifact-seal", digestHex, signatureB64, context: params.trust, claimedSignedAt,
      candidates: getPublicKeyHistoryFromCert(extracted, "auditor"), keyHistory: certKeyHistory(extracted, "auditor") });
    signatures.push(check.admission);
    return check.verified ? check.admission : null;
  };
  try {
    runTarExtract(params.certFile, extracted);
    if (!pathExists(join(extracted, "cert.json")) || !pathExists(join(extracted, "cert.sig"))) {
      errors.push("certificate missing cert.json or cert.sig");
      return finish(null);
    }
    let cert: CertificatePayload | null = null;
    let certSig: CertSignature | null = null;
    try {
      cert = JSON.parse(readUtf8(join(extracted, "cert.json"))) as CertificatePayload;
    } catch (error) {
      errors.push(`invalid cert.json: ${String(error)}`);
    }
    try {
      certSig = JSON.parse(readUtf8(join(extracted, "cert.sig"))) as CertSignature;
    } catch (error) {
      errors.push(`invalid cert.sig: ${String(error)}`);
    }
    if (!cert || !certSig) {
      return finish(cert?.certId ?? null);
    }

    const certBytes = readFileSync(join(extracted, "cert.json"));
    const certSha = sha256Hex(certBytes);
    certClaim = certSig.signedTs;
    if (certSha !== certSig.certSha256) {
      errors.push("cert digest mismatch");
    }
    const issuer = sealedBy("cert.sig", certSha, certSig.signature);
    if (!issuer) {
      errors.push("cert signature invalid");
    }
    const tokenFile = join(extracted, "timestamps", `${certSha}.tsr`);
    const stamped = artifactTime({ token: pathExists(tokenFile) ? readFileSync(tokenFile) : null, digestHex: certSha, claimedAt: cert.issuedTs, trust: params.trust });
    time = stamped.time;
    if (stamped.integrityError) errors.push(stamped.integrityError);
    revocation = stamped.revocation;
    warnings.push(...(stamped.warning ? [stamped.warning] : []), ...tsaRevocationWarnings(revocation));

    let run: DiagnosticReport | null = null;
    try {
      run = JSON.parse(readUtf8(join(extracted, "run.json"))) as DiagnosticReport;
      if (params.capture) params.capture.run = run;
    } catch (error) {
      errors.push(`invalid run.json: ${String(error)}`);
    }
    if (!run) {
      return finish(cert.certId);
    }
    const runBase = {
      ...run,
      runSealSig: "",
      reportJsonSha256: ""
    };
    const runHash = sha256Hex(canonicalize(runBase));
    if (runHash !== run.reportJsonSha256) {
      errors.push("run report hash mismatch");
    }
    if (!sealedBy("run.json runSealSig", run.reportJsonSha256, run.runSealSig, run.ts)) {
      errors.push("run seal signature invalid");
    }

    let policy: GatePolicy | null = null;
    let policySig: { digestSha256: string; signature: string } | null = null;
    try {
      policy = parseGatePolicy(JSON.parse(readUtf8(join(extracted, "gatePolicy.json"))) as GatePolicy);
    } catch (error) {
      errors.push(`invalid gatePolicy.json: ${String(error)}`);
    }
    try {
      policySig = JSON.parse(readUtf8(join(extracted, "gatePolicy.json.sig"))) as {
        digestSha256: string;
        signature: string;
      };
    } catch (error) {
      errors.push(`invalid gatePolicy.json.sig: ${String(error)}`);
    }
    if (!policy || !policySig) {
      return finish(cert.certId);
    }
    const policyBytes = readFileSync(join(extracted, "gatePolicy.json"));
    const policySha = sha256Hex(policyBytes);
    if (policySha !== policySig.digestSha256) {
      errors.push("gate policy digest mismatch");
    }
    if (!sealedBy("gatePolicy.json.sig", policySha, policySig.signature)) {
      errors.push("gate policy signature invalid");
    }

    const trustMap = trustTierByEventIdFromBundle(extracted);
    const gate = evaluateGatePolicy({
      report: run,
      policy,
      eventTrustTier: trustMap
    });
    if (!gate.pass) {
      errors.push(...gate.reasons.map((reason) => `gate policy failed: ${reason}`));
    }

    // cert.sig covers the carried ledger only through these digests; a certificate without them (older) is unbound.
    const blobs = cert.references?.evidence === undefined ? null : boundBlobs(extracted, cert.references.evidence);
    if (cert.references?.evidence !== undefined && !blobs) errors.push("certificate evidence digest mismatch: evidence/evidence.sqlite");
    const signedLedger = issuer !== null && certSha === certSig.certSha256 && blobs !== null;
    const verifyWorkspace = materializeCertWorkspace(extracted);
    try {
      const monitor = admitKey({ publicKeyPem: readUtf8(join(extracted, "public-keys", "monitor.pub")), purpose: "ledger-row",
        signature: "public-keys/monitor.pub", context: params.trust, keyHistory: certKeyHistory(extracted, "monitor") });
      // D-INT-7: the carried ledger is verified as of the signed issuedTs, iff cert.sig covers it and its signer is admitted.
      const now = verifyInstantFor({ signedTs: cert.issuedTs, admitted: signedLedger && issuer?.status === "admitted" });
      // An exported copy carries no checkpoint files, so the ledger is not compared with them here.
      const ledgerResult = await verifyLedgerIntegrity(verifyWorkspace, { now, checkpointComparison: false, ...(signedLedger ? { externallyAuthenticatedPayloads: blobs } : {}),
        ...(monitor.status === "admitted" && monitor.keyId ? { expectedMonitorFingerprint: monitor.keyId } : {}) });
      if (!ledgerResult.ok) {
        errors.push(...ledgerResult.errors.map((error) => `ledger verify failed: ${error}`));
      }
      const open = openSessionsAt(ledgerResult, now);
      if (open) warnings.push(open);
      anchoring = carriedLedgerAnchoring(monitor, ledgerResult.trustRoot.anchored, signatures);
    } finally {
      rmSync(verifyWorkspace, { recursive: true, force: true });
    }

    for (const assuranceFile of readdirSync(join(extracted, "assurance"))) {
      if (!assuranceFile.endsWith(".json")) {
        continue;
      }
      const assurancePath = join(extracted, "assurance", assuranceFile);
      const assurance = JSON.parse(readUtf8(assurancePath)) as AssuranceReport;
      if (!assurance.reportJsonSha256 || !assurance.runSealSig) {
        errors.push(`assurance report missing signature fields: ${assuranceFile}`);
      } else if (sha256Hex(canonicalize({ ...assurance, reportJsonSha256: "", runSealSig: "" })) !== assurance.reportJsonSha256) {
        errors.push(`assurance report hash mismatch: ${assuranceFile}`);
      } else if (!sealedBy(`assurance/${assuranceFile} runSealSig`, assurance.reportJsonSha256, assurance.runSealSig, assurance.ts)) {
        errors.push(`assurance report seal signature invalid: ${assuranceFile}`);
      }
    }

    if (params.revocationFile) {
      const revocation = verifyRevocationFile(params.revocationFile, params.trust);
      if (revocation.errors.length > 0) {
        errors.push(...revocation.errors.map((error) => `revocation invalid: ${error}`));
      } else if (revocation.admission.status !== "admitted" || !issuer || revocation.admission.keyId !== issuer.keyId) {
        errors.push(`revocation issuer does not match certificate issuer (${revocation.admission.status}: ${revocation.admission.detail ?? `key ${revocation.admission.keyId}`})`);
      } else if (revocation.payload && revocation.payload.certId === cert.certId) {
        errors.push(`certificate revoked: ${revocation.payload.reason}`);
      }
    }

    return finish(cert.certId);
  } finally {
    rmSync(extracted, { recursive: true, force: true });
  }
}

export function revokeCertificate(params: {
  workspace: string;
  certFile: string;
  reason: string;
  outFile: string;
}): { outFile: string; certId: string } {
  const inspect = inspectCertificate(params.certFile);
  const certId = inspect.cert.certId;
  // P1-08: the field keeps its name; it carries the revocation-list key that signs the revocation.
  const auditorPub = getSigningPublicKeyPem(params.workspace, "revocation-list");
  const payloadBase = {
    certId,
    reason: params.reason,
    ts: Date.now(),
    issuerFingerprint: sha256Hex(auditorPub),
    auditorPub
  };
  const digest = sha256Hex(canonicalize(payloadBase));
  const signature = signHexDigest(digest, getSigningKey(params.workspace, "revocation-list"));
  const payload: RevocationPayload = {
    ...payloadBase,
    signature
  };
  return withControlFileLock({ root: join(params.workspace, ".amc"), name: "certificate-revocations",
    operation: () => publishCertificateRevocation(params, payload, inspect.cert.agentId) });
}

/** The existing signed-file/log order, shared by sync vault callers and the async provider runtime. */
function publishCertificateRevocation(params: { workspace: string; outFile: string }, payload: RevocationPayload, agentId: string): { outFile: string; certId: string } {
  const certId = payload.certId;
  const outFile = resolve(params.workspace, params.outFile);
  ensureDir(dirname(outFile));
  writeFileAtomic(outFile, JSON.stringify(payload, null, 2), 0o644);
  appendTransparencyEntry({
    workspace: params.workspace,
    type: "CERT_REVOKED",
    agentId,
    artifact: {
      kind: "amccert",
      sha256: sha256Hex(readFileSync(outFile)),
      id: certId
    }
  });
  return {
    outFile,
    certId
  };
}

/** Provider-capable certificate revocation; the synchronous private-key API stays unchanged. */
export async function revokeCertificateAsync(params: Parameters<typeof revokeCertificate>[0]): Promise<ReturnType<typeof revokeCertificate>> {
  params = { ...params };
  const certificateSha256 = sha256Hex(readFileSync(params.certFile));
  const inspect = inspectCertificate(params.certFile);
  if (sha256Hex(readFileSync(params.certFile)) !== certificateSha256) throw new Error("certificate input changed while it was inspected; retry");
  const generation = canonicalize(keysetIdentity(params.workspace));
  // Authenticated committed public state selects metadata; editable refs never choose the signer.
  const auditorPub = boundProviderKey(params.workspace, "revocation-list")?.publicKeyPem ?? getSigningPublicKeyPem(params.workspace, "revocation-list");
  const payloadBase = { certId: inspect.cert.certId, reason: params.reason, ts: Date.now(), issuerFingerprint: sha256Hex(auditorPub), auditorPub };
  const outFile = resolve(params.workspace, params.outFile);
  const before = pathExists(outFile) ? sha256Hex(readFileSync(outFile)) : null;
  const signed = await signWithPurposeKey(params.workspace, "revocation-list", Buffer.from(sha256Hex(canonicalize(payloadBase)), "hex"));
  if (signed.publicKeyPem !== auditorPub || signed.keyId !== signingKeyId(auditorPub)) {
    throw new KeyProviderError("KEY_PROVIDER_KEY_REFUSED", signed.provider, "the revocation signer differs from its signed issuer metadata");
  }
  return withControlFileLock({ root: join(params.workspace, ".amc"), name: "certificate-revocations", operation: () => {
    const now = pathExists(outFile) ? sha256Hex(readFileSync(outFile)) : null;
    if (canonicalize(keysetIdentity(params.workspace)) !== generation || now !== before
      || sha256Hex(readFileSync(params.certFile)) !== certificateSha256) throw new Error("certificate revocation inputs changed while signing; retry");
    const policy = keyPolicy(loadKeysConfig(params.workspace));
    if (!policy.allowed.includes(signed.algorithm) || (signed.provider === "file" && policy.requireNonExportable)) {
      throw new KeyProviderError("KEY_PROVIDER_KEY_REFUSED", signed.provider, "the current key policy refuses the certificate revocation signer");
    }
    assertSigningKeyUsable(params.workspace, "revocation-list", signed.publicKeyPem, signed.provider);
    if (signed.provider === "file") {
      if (!vaultStatus(params.workspace).unlocked) throw new Error(VAULT_LOCKED_NO_SIGN_MESSAGE);
      assertVaultMaySign(params.workspace, "revocation-list");
      if (publicKeyFromPrivate(getSigningKey(params.workspace, "revocation-list")) !== auditorPub) {
        throw new KeyProviderError("KEY_PROVIDER_KEY_REFUSED", "file", "the vault revocation key changed while signing");
      }
    }
    return publishCertificateRevocation(params, { ...payloadBase, signature: signed.signature.toString("base64") }, inspect.cert.agentId);
  } });
}

/** Integrity of a revocation file, plus the admission of its issuer for revocation-list. Its auditorPub never vouches. */
function verifyRevocationFile(revocationFile: string, trust: TrustContext): {
  errors: string[];
  payload: RevocationPayload | null;
  admission: IssuerAdmission;
} {
  const errors: string[] = [];
  let payload: RevocationPayload | null = null;
  let admission = admitKey({ publicKeyPem: null, purpose: "revocation-list", signature: "revocation signature", context: trust });
  try {
    payload = JSON.parse(readUtf8(revocationFile)) as RevocationPayload;
    const base = {
      certId: payload.certId,
      reason: payload.reason,
      ts: payload.ts,
      issuerFingerprint: payload.issuerFingerprint,
      auditorPub: payload.auditorPub
    };
    const digest = sha256Hex(canonicalize(base));
    const pubKey = payload.auditorPub;
    admission = admitKey({ publicKeyPem: pubKey, purpose: "revocation-list", signature: "revocation signature", context: trust,
      claimedSignedAt: claimedTime(payload.ts) });
    if (!verifyHexDigest(digest, payload.signature, pubKey)) {
      errors.push("revocation signature invalid");
    }
    if (sha256Hex(pubKey) !== payload.issuerFingerprint) {
      errors.push("issuer fingerprint mismatch");
    }
  } catch (error) {
    errors.push(`failed to parse revocation file: ${String(error)}`);
  }
  return { errors, payload, admission };
}

export function verifyRevocation(revocationFile: string, trust: TrustContext): {
  ok: boolean; errors: string[]; certId: string | null; report: VerifierReportV1;
} {
  const result = verifyRevocationFile(revocationFile, trust);
  const report = buildVerifierReport({ artifact: { kind: "revocation", path: revocationFile, sha256: fileSha256(revocationFile) },
    context: trust, integrityErrors: result.errors, signatures: [result.admission], anchoring: { status: "not-applicable", detail: null } });
  return { ok: report.trusted, errors: result.errors, certId: result.payload?.certId ?? null, report };
}
