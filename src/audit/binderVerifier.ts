import { caseMatches } from "./caseMembers.js";
import {
  cleanupSignedArtifactVerification,
  resolveSignedArtifactRoot,
  readSignedArtifactInclusionProofs,
  verifySignedArtifactPiiScan
} from "../utils/signedArtifactVerification.js";
import { inventoryFiles, orderedCaseArchive } from "./binderInventoryCache.js";
import { readExportedBinderBytes } from "./binderExportReader.js";
import { BinderPrivateText } from "./binderRedaction.js";
import { dirname } from "node:path";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathExists, readUtf8 } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize, parseProviderFrame } from "../utils/json.js";
import { verifyProofsAgainstSignedRoot } from "../bench/benchProofs.js";
import { buildVerifierReport, checkDigestSignature, envelopePublicKey, untrustedReasons, workspaceSelfTrust, type IssuerAdmission, type TrustContext, type VerifierReportV1 } from "../trust/index.js";
import { disclosureMatchesArchive } from "./disclosureVerification.js";
import { parseAuditDocument, binderPiiScanSchema, binderSignatureSchema, type AuditBinderDocument } from "./binderSchema.js";
import { listBinderExports, verifyBinderCacheSignature } from "./binderStore.js";
import { verifyAuditMapActiveSignature, verifyAuditMapBuiltinSignature } from "./auditMapStore.js";
import { verifyAuditPolicySignature, verifyAuditSchedulerSignature } from "./auditPolicyStore.js";
import { extractValidatedTarGzipArchive, type TarArchiveLimits } from "../security/safeTarArchive.js";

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


interface AuditBinderVerifyError {
  code: string;
  message: string;
}

export interface AuditBinderVerifyResult {
  privateText?: ReturnType<BinderPrivateText["response"]>;
  ok: boolean;
  binder: AuditBinderDocument | null;
  errors: AuditBinderVerifyError[];
  fileSha256: string;
  report: VerifierReportV1;
}

function tarExtract(bundleFile: string, outDir: string): void {
  extractValidatedTarGzipArchive({ file: bundleFile, destination: outDir, label: "archive", limits: AMC_ARCHIVE_LIMITS });
}

function digestFile(path: string): string {
  return sha256Hex(readFileSync(path));
}

/**
 * Verifies a .amcaudit offline. signer.pub, the signature envelope and --pubkey only locate the signer: the binder
 * and its signed Merkle root need keys the trust context admits for artifact-seal, and inclusion proofs must resolve
 * to that signed root (P0-09). ok equals report.trusted. The archive is read once: its digest and the tree verified
 * come from the same bytes (`bytes` when the caller already read them, P0-55), extracted from a private copy.
 */
export function verifyAuditBinderFile(params: {
  file: string;
  bytes?: Buffer;
  workspace?: string;
  publicKeyPath?: string;
  trust: TrustContext;
}): AuditBinderVerifyResult {
  return verifySnapshot(params, false);
}

function verifySnapshot(params: Parameters<typeof verifyAuditBinderFile>[0], inventory:boolean): AuditBinderVerifyResult {
  let privateText: AuditBinderVerifyResult["privateText"];
  const file = resolve(params.file);
  const errors: AuditBinderVerifyError[] = [];
  const signatures: IssuerAdmission[] = [];
  let anchoring: VerifierReportV1["anchoring"] = { status: "not-applicable", detail: null };
  const bytes = params.bytes ?? readFileSync(file);
  const fileSha256 = sha256Hex(bytes);
  const tmp = mkdtempSync(join(tmpdir(), "amc-audit-verify-"));
  const tree = join(tmp, "tree");
  let binder: AuditBinderDocument | null = null;
  const finish = (): AuditBinderVerifyResult => {
    const report = buildVerifierReport({ artifact: { kind: "audit-binder", path: file, sha256: fileSha256 }, context: params.trust,
      integrityErrors: errors.map((error) => `${error.code}: ${error.message}`), signatures, anchoring });
    return { ok: report.trusted, binder, errors, fileSha256, report, ...(privateText ? { privateText } : {}) };
  };
  try {
    // A local revocation can refuse an operator pin. Workspace keys never grant trust here.
    if (params.workspace && params.trust.mode !== "workspace-self" && pathExists(join(params.workspace, ".amc", "keys"))) {
      const revoked = workspaceSelfTrust(params.workspace).distrust.filter(row => row.source === "workspace-key-revocations");
      params = { ...params, trust: { ...params.trust, distrust: [...params.trust.distrust, ...revoked] } };
    }
    const archive = join(tmp, "binder.amcaudit");
    mkdirSync(tree);
    if (inventory && params.workspace) {
      for (const [name,row] of inventoryFiles(params.workspace, bytes, AMC_ARCHIVE_LIMITS)) {
        const path = join(tree,name);
        mkdirSync(dirname(path), {recursive:true});
        writeFileSync(path,row.bytes,{flag:"wx",mode:0o600});
      }
    } else {
      writeFileSync(archive, bytes, { mode: 0o600 });
      tarExtract(archive, tree);
    }
    const root = resolveSignedArtifactRoot(tree, "amc-audit", "binder.json", "binder.sig");
    const binderPath = join(root, "binder.json");
    const sigPath = join(root, "binder.sig");
    const pubPath = join(root, "signer.pub");
    if (!pathExists(binderPath)) {
      errors.push({ code: "MISSING_BINDER_JSON", message: "binder.json missing" });
      return finish();
    }
    if (!pathExists(sigPath)) {
      errors.push({ code: "MISSING_BINDER_SIG", message: "binder.sig missing" });
      return finish();
    }

    const readJson = (path: string): unknown => {
      try {
        return parseProviderFrame(new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path)), true);
      } catch {
        throw new Error("The report contains invalid or repeated JSON fields.");
      }
    };
    const document = readJson(binderPath);
    binder = parseAuditDocument(document);
    if (canonicalize(document) !== canonicalize(binder)) throw new Error("The report contains fields outside the seal.");
    const signature = binderSignatureSchema.parse(readJson(sigPath));
    const digest = sha256Hex(Buffer.from(canonicalize(binder), "utf8"));
    if (digest !== signature.digestSha256) {
      errors.push({ code: "DIGEST_MISMATCH", message: "binder.json digest mismatch with binder.sig" });
    }

    const embedded = pathExists(pubPath) ? readUtf8(pubPath) : null;
    const envelopeKey = envelopePublicKey(signature.envelope);
    const candidates = [params.publicKeyPath ? readUtf8(resolve(params.publicKeyPath)) : null, embedded, envelopeKey];
    const check = checkDigestSignature({ signature: "binder.sig", purpose: "artifact-seal", digestHex: digest,
      signatureB64: signature.signature, envelope: signature.envelope, candidates, context: params.trust, claimedSignedAt: signature.signedTs });
    signatures.push(check.admission);
    if (!check.verified || (signature.envelope !== undefined &&
      (signature.signedTs !== signature.envelope.signedTs || embedded?.trim() !== envelopeKey?.trim()))) {
      errors.push({ code: "SIGNATURE_INVALID", message: "binder signature verification failed" });
    }

    verifySignedArtifactPiiScan({
      root,
      artifact: "binder",
      readScan: (path) => {
        const scan = binderPiiScanSchema.parse(JSON.parse(readUtf8(path)) as unknown);
        if (scan.status === "FAIL") privateText = new BinderPrivateText(scan).response();
        return scan;
      },
      requireChecksum: true,
      errors
    });

    if (binder.v === 1 && binder.caseFile && (
      !orderedCaseArchive(bytes, fileSha256, inventory ? params.workspace : undefined) ||
      !caseMatches(tree, root, binder, signature)
    ))
      errors.push({code:"CASE_MEMBER_MISMATCH",message:"The papers or other files differ from the sealed list."});
    const inclusion = readSignedArtifactInclusionProofs(root);
    if (binder.v === 2 && !disclosureMatchesArchive(tree, root, binder, signature, inclusion))
      errors.push({ code: "DISCLOSURE_MISMATCH", message: "Archive members differ from the signed evidence selection." });
    const proofs = verifyProofsAgainstSignedRoot({ root, proofs: inclusion, trust: params.trust, candidates, claimedSignedAt: signature.signedTs });
    errors.push(...proofs.errors.map((message) => ({ code: "PROOF_INVALID", message })));
    if (proofs.admission) signatures.push(proofs.admission);
    anchoring = proofs.anchoring;
    const proofIds = inclusion.map((row) => row.proofId).sort((a, b) => a.localeCompare(b));
    const expectedProofIds = [...binder.proofBindings.includedEventProofIds].sort((a, b) => a.localeCompare(b));
    if (JSON.stringify(proofIds) !== JSON.stringify(expectedProofIds)) {
      errors.push({ code: "PROOF_IDS_MISMATCH", message: "included proof ids do not match binder proofBindings" });
    }

    const transparencyRootPath = join(root, "proofs", "transparency.root.json");
    const merkleRootPath = join(root, "proofs", "merkle.root.json");
    const transparencySha = pathExists(transparencyRootPath) ? digestFile(transparencyRootPath) : "0".repeat(64);
    const merkleSha = pathExists(merkleRootPath) ? digestFile(merkleRootPath) : "0".repeat(64);
    if (transparencySha !== binder.proofBindings.transparencyRootSha256) {
      errors.push({ code: "TRANSPARENCY_ROOT_SHA_MISMATCH", message: "proofBindings.transparencyRootSha256 mismatch" });
    }
    if (merkleSha !== binder.proofBindings.merkleRootSha256) {
      errors.push({ code: "MERKLE_ROOT_SHA_MISMATCH", message: "proofBindings.merkleRootSha256 mismatch" });
    }

    const calcManifestPath = join(root, "meta", "calculation-manifest.json");
    if (!pathExists(calcManifestPath)) {
      errors.push({ code: "MISSING_CALCULATION_MANIFEST", message: "meta/calculation-manifest.json missing" });
    } else {
      const calcRaw = readJson(calcManifestPath);
      const calcSha = sha256Hex(Buffer.from(canonicalize(calcRaw), "utf8"));
      if (calcSha !== binder.proofBindings.calculationManifestSha256) {
        errors.push({
          code: "CALCULATION_MANIFEST_SHA_MISMATCH",
          message: "proofBindings.calculationManifestSha256 mismatch"
        });
      }
    }

    return finish();
  } catch (error) {
    errors.push({
      code: "VERIFY_EXCEPTION",
      message: String(error)
    });
    return finish();
  } finally {
    cleanupSignedArtifactVerification(tmp);
  }
}

export function verifyAuditWorkspace(params: {
  workspace: string;
}): {
  ok: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  const policy = verifyAuditPolicySignature(params.workspace);
  if (!policy.valid) {
    errors.push(`policy: ${policy.reason ?? "invalid signature"}`);
  }
  const mapBuiltin = verifyAuditMapBuiltinSignature(params.workspace);
  if (!mapBuiltin.valid) {
    errors.push(`builtin map: ${mapBuiltin.reason ?? "invalid signature"}`);
  }
  const mapActive = verifyAuditMapActiveSignature(params.workspace);
  if (!mapActive.valid) {
    errors.push(`active map: ${mapActive.reason ?? "invalid signature"}`);
  }
  const scheduler = verifyAuditSchedulerSignature(params.workspace);
  if (!(scheduler.valid || !scheduler.signatureExists)) {
    errors.push(`scheduler: ${scheduler.reason ?? "invalid signature"}`);
  }

  for (const row of listBinderExports(params.workspace)) {
    // A workspace self-check of its own exports: its own keys are the pins, labelled workspace-self.
    const bytes = readExportedBinderBytes(params.workspace, row.file);
    if (!bytes) { errors.push(`export ${row.file}: unreadable`); continue; }
    const verify = verifySnapshot({
      file: row.file, bytes,
      workspace: params.workspace,
      trust: workspaceSelfTrust(params.workspace)
    }, true);
    if (!verify.ok) {
      // Integrity messages as before, then each refused signer with its key id (untrustedReasons lists integrity first).
      const refusals = untrustedReasons(verify.report).slice(verify.report.integrity.errors.length);
      errors.push(`export ${row.file}: ${[...verify.errors.map((error) => error.message), ...refusals].join("; ")}`);
    }
  }

  const cacheRoot = join(params.workspace, ".amc", "audit", "binders", "cache");
  if (pathExists(cacheRoot)) {
    for (const file of readdirSync(cacheRoot)) {
      if (!file.endsWith(".json")) {
        continue;
      }
      const base = file.replace(/^latest_/, "").replace(/\.json$/, "");
      const parts = base.split("_");
      const scopeRaw = (parts.shift() ?? "").toUpperCase();
      const scopeType = scopeRaw === "NODE" || scopeRaw === "AGENT" ? scopeRaw : "WORKSPACE";
      const scopeId = parts.join("_") || "workspace";
      const sig = verifyBinderCacheSignature({
        workspace: params.workspace,
        scopeType,
        scopeId
      });
      if (!sig.valid) {
        errors.push(`cache ${scopeType}:${scopeId}: ${sig.reason ?? "invalid signature"}`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors
  };
}
