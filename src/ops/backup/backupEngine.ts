import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import YAML from "yaml";
import { join, dirname, relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { getPublicKeyHistory } from "../../crypto/keys.js";
import { ensureDir, pathExists, readUtf8, writeFileAtomic } from "../../utils/fs.js";
import { sha256Hex } from "../../utils/hash.js";
import { verifyDecryptedFiles, verifyControlCheckpoints } from "./verifyBackupPayload.js";
import { recordRecoverySample } from "../metrics/recoveryMetrics.js";
import { readVerifiedOpsPolicy, opsPolicyPath, opsPolicySigPath, opsPolicySchema, verifyOpsPolicySignature, verifyOpsPolicyBytes } from "../policy.js";
import { currentTransparencyMerkleRoot, verifyTransparencyMerkle } from "../../transparency/merkleIndexStore.js";
import { transparencySealSigPath, verifyTransparencyLog, appendTransparencyEntry, appendTransparencyEntryAsync } from "../../transparency/logChain.js";
import { verifyLedgerForRestore, verifyLedgerIntegrity } from "../../ledger/ledgerVerification.js";
import { HEAD_ANCHOR_UNAVAILABLE, ledgerIssuanceVerdict } from "../../ledger/ledgerIssuanceVerdict.js";
import { writeContained } from "../../utils/containedFs.js";
import { openSessionsAt, verifyInstantFor } from "../../ledger/verifyAsOf.js";
import { captureManifestSources, checkBackupSources, collectFiles, copySelectedFiles, evidenceSnapshotSha, packageVersion } from "./backupInputs.js";
import { stageRestoreAuditHead } from "../../session/ledgerHeadAnchor.js";
import { checkOfflineDestination, commitRestore, restoreStage } from "./restoreCommit.js";
import { withRestoreLock, withWriterAdmission } from "../../lifecycle/restoreLock.js";
import { snapshotSqliteFiles, withoutSqliteSidecars } from "./sqliteSnapshot.js";
import { backupManifestSchema, backupManifestSigSchema, type BackupManifest, type BackupManifestSig } from "./backupSchema.js";
import { decryptBackupPayload, encryptBackupPayload, type BackupEncryptionEnvelope } from "./backupCrypto.js";
import { appendOpsAuditEvent } from "../audit.js";
import { assertPolicySignerCurrent, describePolicySigner, signDigestWithPolicy, signDigestWithPolicyAsync } from "../../crypto/signing/signer.js";
import { merkleCurrentRootPath, merkleCurrentRootSigPath } from "../../transparency/merklePaths.js";
import { assertOwnerMode } from "../../mode/mode.js";
import { withControlFileLock } from "../../lifecycle/controlFileLock.js";
import { captureWorkspaceLogAuthority } from "../../transparency/asyncWorkspaceAppend.js";
import { merkleRootRowSchema } from "../../transparency/merkleRows.js";
import type { SignedDigest } from "../../crypto/signing/signerTypes.js";
import { canonicalSigningKey, signingKeyId } from "../../keys/algorithmPolicy.js";
import { buildVerifierReport, checkDigestSignature, envelopePublicKey, untrustedReasons, verdictExitCode, type IssuerAdmission, type TrustContext, type VerifierReportV1 } from "../../trust/index.js";
import { boundedFile } from "../../standard/externalEvidenceFiles.js";
import { createTarGzipArchive, readTarGzipFiles, type TarArchiveLimits } from "../../security/safeTarArchive.js";

import { backupFileState, captureBackupOutput, sameBackupFile } from "./backupOutput.js";
import { capturePurposePublication, assertPurposePublicationCurrent } from "../../keys/purposePublication.js";
import { assertKeysetComplete, assertKeysetRestorable, boundProviderKey } from "../../keys/keyset.js";
import { keyPolicy, loadKeysConfig } from "../../keys/keysConfig.js";
import { assertSigningKeyUsable, getSigningKey, getSigningPublicKeyPem } from "../../keys/signingKeys.js";
import { publicKeyFromPrivate } from "../../crypto/keyHistoryEnvelope.js";
import { vaultStatus } from "../../vault/vault.js";
import { loadTrustConfig } from "../../trust/trustConfig.js";
import { canonicalize } from "../../utils/json.js";
import { assertStorageAdmission } from "../../residency/checkEgress.js";
import { hasProtectedLedgerMarker, pinProtectedLedger, protectedLedgerEnabled, PROTECTED_LEDGER_MARKER } from "../../ledger/encryption/protectedProfile.js";
import { withPins, workspaceSelfTrust } from "../../trust/trustContext.js";
import { assertProtectedBackupCopy } from "./protectedBackup.js";
import { withBackupDeletion } from "./backupDeletion.js";
import { physicalPathWithMissingSuffix, isWithin } from "../../utils/pathSafety.js";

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


function backupPassphraseFromEnv(): string | null {
  const file = process.env.AMC_BACKUP_PASSPHRASE_FILE;
  if (file && file.trim().length > 0) {
    return readUtf8(resolve(file.trim())).trim();
  }
  const direct = process.env.AMC_BACKUP_PASSPHRASE;
  return direct && direct.trim().length > 0 ? direct.trim() : null;
}

function replaceBackup(workspace: string, outFile: string, passphrase: string | null, existing: boolean, publish: () => void): void {
  assertStorageAdmission(workspace);
  if (!existing) return publish();
  const { verification: prior, files } = inspectBackup({ backupFile: outFile, passphrase: passphrase ?? "", trust: backupReplacementTrust(workspace) }, "replacement");
  const root = realpathSync(workspace);
  let source: string[] | null = null;
  if (prior.ok && prior.manifest?.sourceWorkspaces && prior.manifest.workspace.pathHint === root
    && files && ![...files].some(([path, { bytes }]) => isEmbeddedBackup(path, bytes))) {
    const declared = prior.manifest.sourceWorkspaces;
    try {
      const current = captureManifestSources(root, prior.manifest.files.map(file => file.path));
      if (canonicalize(declared) === canonicalize(current)) source = current.map(item => item.path);
    } catch { /* A missing, moved, or unauthenticated source must not release a hold. */ }
  }
  return withBackupDeletion(source, "backup.replace", publish);
}

function operatorWorkspace(workspace: string): string {
  if (!workspace?.trim()) throw new Error("backup requires an explicit operator workspace");
  const root = realpathSync(workspace);
  getSigningPublicKeyPem(root, "ledger-row");
  assertStorageAdmission(root);
  return root;
}

function makeScratch(workspace: string, executor: string): string {
  return withBackupDeletion([workspace], executor, () => mkdtempSync(join(workspace, ".amc-backup-scratch-")));
}

function removeScratch(workspace: string, path: string, executor: string): void {
  if (lstatSync(path, { throwIfNoEntry: false }) === undefined) return;
  withBackupDeletion([workspace], executor, () => rmSync(path, { recursive: true, force: true }));
}

function cleanupScratch(workspace: string, path: string, executor: string, failure?: { cause: unknown }): void {
  try { removeScratch(workspace, path, executor); }
  catch (cleanup) {
    if (failure) throw new AggregateError([failure.cause, cleanup], `operation and scratch cleanup failed: ${String(failure.cause)}; ${String(cleanup)}`, failure);
    throw cleanup;
  }
}

export function createBackup(params: { workspace: string; outFile: string; operatorWorkspace?: string }): {
  outFile: string;
  manifestPath: string;
  backupId: string;
} {
  assertStorageAdmission(params.workspace);
  params = { ...params, workspace: resolve(params.workspace) };
  const operator = operatorWorkspace(params.operatorWorkspace ?? params.workspace);
  const { policy, sha256: policySha } = readVerifiedOpsPolicy(params.workspace);
  const protectedLedger = pinProtectedLedger(params.workspace);
  if (policy.opsPolicy.backups.requireEncryptedBackups && policy.opsPolicy.backups.defaultBackupEncryption !== "PASSPHRASE_AES_256_GCM") {
    throw new Error("unsupported backup encryption policy");
  }
  const passphrase = backupPassphraseFromEnv();
  if ((protectedLedger || policy.opsPolicy.backups.requireEncryptedBackups) && !passphrase) {
    throw new Error("AMC_BACKUP_PASSPHRASE_FILE (or AMC_BACKUP_PASSPHRASE) is required for encrypted backups");
  }

  const policySigner = describePolicySigner(params.workspace, "BACKUP_MANIFEST");
  const files = withoutSqliteSidecars(collectFiles(params.workspace, policy.opsPolicy.backups.includePaths, policy.opsPolicy.backups.excludePaths));
  const sourceWorkspaces = captureManifestSources(params.workspace, files);
  const temp = makeScratch(operator, "backup.create-scratch-admit");
  let failure: { cause: unknown } | undefined;
  try {
  const snapshots = snapshotSqliteFiles(params.workspace, files, () => temp);
  const payloadSrc = join(temp, "payload-src");
  const payloadTar = join(temp, "workspace.tar.gz");
  const bundleRoot = join(temp, "amc-backup");
  const payloadDir = join(bundleRoot, "payload");
  const keysDir = join(bundleRoot, "keys");
  ensureDir(payloadSrc);
  ensureDir(payloadDir);
  ensureDir(keysDir);
  copySelectedFiles({
    sourceRoot: params.workspace,
    destinationRoot: payloadSrc,
    files,
    snapshots
  });
  if (protectedLedger) assertProtectedBackupCopy(payloadSrc, workspaceSelfTrust(params.workspace), { localSource: true });
  createTarGzipArchive(payloadSrc, payloadTar);
  const payloadPlain = readFileSync(payloadTar);
  const encrypted = encryptBackupPayload(payloadPlain, passphrase ?? "");
  const encryptedPath = join(payloadDir, "workspace.tar.gz.enc");
  writeFileAtomic(encryptedPath, encrypted.encrypted, 0o600);
  const payloadSha = sha256Hex(readFileSync(encryptedPath));
  writeFileAtomic(join(bundleRoot, "payload.sha256"), `${payloadSha}\n`, 0o644);

  const backupId = `bkp_${randomUUID()}`;
  if (readVerifiedOpsPolicy(params.workspace).sha256 !== policySha) throw new Error("ops policy changed during backup");
  const root = currentTransparencyMerkleRoot(params.workspace);
  const sealSigPath = transparencySealSigPath(params.workspace);
  const manifest = backupManifestSchema.parse({
    v: 1,
    backupId,
    createdTs: Date.now(),
    workspace: {
      pathHint: realpathSync(params.workspace),
      amcVersion: packageVersion(params.workspace),
      nodeVersion: process.version
    },
    sourceWorkspaces,
    policy: {
      opsPolicySha256: policySha
    },
    payload: {
      encryption: encrypted.envelope,
      payloadSha256: payloadSha
    },
    files: files.map((relPath) => {
      const bytes = readFileSync(join(payloadSrc, relPath));
      return {
        path: relPath,
        sha256: sha256Hex(bytes),
        bytes: bytes.byteLength
      };
    }),
    integrity: {
      transparencyRoot: root?.root ?? "",
      transparencySealSigSha256: pathExists(sealSigPath) ? sha256Hex(readFileSync(sealSigPath)) : sha256Hex(Buffer.alloc(0)),
      evidenceDbSha256: evidenceSnapshotSha(params.workspace, snapshots)
    },
    signing: {
      algorithm: policySigner.algorithm,
      auditorFingerprint: policySigner.fingerprint
    }
  });
  const manifestPath = join(bundleRoot, "manifest.json");
  writeFileAtomic(manifestPath, JSON.stringify(manifest, null, 2), 0o644);
  const digest = sha256Hex(readFileSync(manifestPath));
  checkBackupSources(params.workspace, files, snapshots, sourceWorkspaces);
  const signed = signDigestWithPolicy({
    workspace: params.workspace,
    kind: "BACKUP_MANIFEST",
    digestHex: digest,
    expectedSigner: policySigner
  });
  const sig = backupManifestSigSchema.parse({
    digestSha256: digest,
    signature: signed.signature,
    signedTs: signed.signedTs,
    signer: "auditor",
    envelope: signed.envelope
  });
  writeFileAtomic(join(bundleRoot, "manifest.sig"), JSON.stringify(sig, null, 2), 0o644);
  writeFileAtomic(join(keysDir, "auditor.pub"), Buffer.from(policySigner.publicKeyPem, "utf8"), 0o644);

  const outFile = resolve(params.workspace, params.outFile);
  const output = captureBackupOutput(params.workspace, outFile);
  output.assertNoAlias(files.map(path => join(params.workspace, path)));
  const archive = join(temp, "prepared.amcbackup");
  createTarGzipArchive(bundleRoot, archive);
  const archiveBytes = readFileSync(archive);
  removeScratch(operator, temp, "backup.create-scratch");
  replaceBackup(params.workspace, outFile, passphrase, output.before !== null, () => {
    checkBackupSources(params.workspace, files, snapshots, sourceWorkspaces);
    output.assertOriginal();
    writeFileAtomic(outFile, archiveBytes, output.before?.mode ?? 0o600);
  });
  appendOpsAuditEvent({
    workspace: params.workspace,
    auditType: "BACKUP_CREATED",
    payload: {
      backupId,
      outFile,
      payloadSha256: payloadSha,
      fileCount: manifest.files.length
    }
  });
  appendTransparencyEntry({
    workspace: params.workspace,
    type: "BACKUP_CREATED",
    agentId: "system",
    artifact: {
      kind: "policy",
      id: backupId,
      sha256: digest
    }
  });
  return {
    outFile,
    manifestPath: `${outFile}#manifest.json`,
    backupId
  };
  } catch (cause) {
    failure = { cause };
    throw cause;
  } finally {
    cleanupScratch(operator, temp, "backup.create-scratch", failure);
  }
}

/** Capture before the attempt's first await, with only the existing initial file warm/migration. */
function captureBackupAuthority(workspace: string) {
  assertOwnerMode(workspace, "backup create");
  const descriptor = Object.freeze({ ...describePolicySigner(workspace, "BACKUP_MANIFEST") }), policy = JSON.stringify(loadTrustConfig(workspace));
  const purpose = descriptor.mode === "VAULT" ? capturePurposePublication(workspace, "artifact-seal") : null;
  const holder = purpose === null ? null : boundProviderKey(workspace, "artifact-seal")?.binding.provider ?? "file";
  const keyset = canonicalize(assertKeysetComplete(workspace));
  const assertCurrent = (signed?: SignedDigest) => {
    assertOwnerMode(workspace, "backup create"); assertPolicySignerCurrent(workspace, descriptor);
    if (JSON.stringify(loadTrustConfig(workspace)) !== policy || canonicalize(assertKeysetComplete(workspace)) !== keyset)
      throw new Error("original backup keyset or signing policy changed while preparing");
    if (purpose !== null && holder !== null) {
      const current = assertKeysetComplete(workspace), keys = keyPolicy(loadKeysConfig(workspace));
      if (current === null || canonicalize(current) !== purpose.keyset || !keys.allowed.includes(descriptor.algorithm)
        || (holder === "file" && keys.requireNonExportable)) throw new Error("original backup purpose authority is refused");
      assertSigningKeyUsable(workspace, "artifact-seal", descriptor.publicKeyPem, holder);
      if (holder === "file") {
        if (!vaultStatus(workspace).unlocked) throw new Error("backup signing vault is locked; unlock before publication");
        if (publicKeyFromPrivate(getSigningKey(workspace, "artifact-seal")) !== descriptor.publicKeyPem)
          throw new Error("original backup vault purpose key changed while preparing");
      }
      if (signed !== undefined) {
        if (signed.envelope === undefined) throw new Error("prepared backup manifest signature has no envelope");
        assertPurposePublicationCurrent(workspace, purpose, { provider: holder, algorithm: signed.envelope.alg,
          keyId: descriptor.fingerprint, publicKeyPem: descriptor.publicKeyPem, signature: Buffer.from(signed.signature, "base64") });
      }
    }
  };
  assertCurrent(); return Object.freeze({ descriptor, assertCurrent });
}

type BackupAttemptProgress = {
  plannedPublication: ReturnType<typeof createBackup> | null; archiveSha256: string | null;
  archiveWriteAttempted: boolean; archiveWriteReturned: boolean; opsAuditAttempted: boolean;
  opsAudit: ReturnType<typeof appendOpsAuditEvent> | null; transparencyAttempted: boolean;
  transparency: Awaited<ReturnType<typeof appendTransparencyEntryAsync>> | null;
};
class BackupArchivePublicationError extends Error {
  readonly code = "BACKUP_ARCHIVE_PUBLICATION_INCOMPLETE";
  constructor(readonly plannedPublication: ReturnType<typeof createBackup>, readonly archiveSha256: string, readonly writeReturned: boolean, cause: unknown) {
    super(writeReturned ? "Backup archive write returned; exact publication acknowledgement failed" : "Backup archive write threw; inspect the attempted output for an uncertain effect", { cause });
    this.name = "BackupArchivePublicationError";
  }
}
class BackupPublicationIncompleteError extends Error {
  readonly code = "BACKUP_PUBLICATION_INCOMPLETE";
  constructor(readonly publication: ReturnType<typeof createBackup>, readonly archiveSha256: string,
    readonly phase: "ops-audit" | "transparency", readonly opsAudit: ReturnType<typeof appendOpsAuditEvent> | null,
    readonly phaseAttempted: boolean, readonly transparency: Awaited<ReturnType<typeof appendTransparencyEntryAsync>> | null, cause: unknown) {
    super(`Backup archive was published; ${phase} continuation did not complete; known and uncertain prior effects remain`, { cause });
    this.name = "BackupPublicationIncompleteError";
  }
}
class BackupCleanupIncompleteError extends AggregateError {
  readonly code = "BACKUP_CLEANUP_INCOMPLETE";
  constructor(readonly progress: Readonly<BackupAttemptProgress>, readonly tempPath: string, failed: boolean, primary: unknown, cleanup: unknown) {
    super(failed ? [primary, cleanup] : [cleanup], failed ? "Backup attempt and temporary cleanup failed" : "Backup completed; temporary cleanup failed", { cause: failed ? primary : cleanup });
    this.name = "BackupCleanupIncompleteError";
  }
}

// Studio's governed turn can advance these durable records. A retry must capture them again, never omit them.
const STUDIO_BACKUP_INPUT = /^\.amc\/(?:blobs\/(?:blob_[a-z2-7]{26}\.blob|index\.jsonl(?:\.sig)?)|studio-native-tasks\/[a-f0-9]{64}\.json|studio\/(?:audit\/human\.(?:log|seal\.json|seal\.sig)|pairing\.codes\.json))$/;

/** Selected workspace files moved before the archive write. Publication and cleanup errors are terminal. */
class BackupInputDriftError extends Error {
  constructor(readonly assertStableInputs: () => void) {
    super("backup inputs changed while preparing. Studio kept writing to the selected records. Wait for a pause and run the backup again.");
  }
}

/** Maintained awaitable producer. Archive → synchronous ops audit → awaited transparency; failures retain publication truth. */
export async function createBackupAsync(input: Parameters<typeof createBackup>[0],
  { retryInputDrift = false }: { retryInputDrift?: boolean } = {}): Promise<ReturnType<typeof createBackup>> {
  assertStorageAdmission(input.workspace);
  const params = { ...input }, workspace = resolve(params.workspace), outFile = resolve(workspace, params.outFile);
  const operator = operatorWorkspace(params.operatorWorkspace ?? workspace);
  assertOwnerMode(workspace, "backup create");
  const policyPath = opsPolicyPath(workspace), policySigPath = opsPolicySigPath(workspace);
  const policyBytes = backupFileState(policyPath), policySigBytes = backupFileState(policySigPath);
  if (policyBytes === null || policySigBytes === null) throw new Error("ops policy invalid: ops policy or signature missing");
  const policyDigest = sha256Hex(policyBytes.bytes), verifiedPolicy = verifyOpsPolicyBytes(workspace, policyBytes.bytes, policySigBytes.bytes);
  if (!verifiedPolicy.valid) throw new Error(`ops policy invalid: ${verifiedPolicy.reason ?? "signature verification failed"}`);
  const policy = opsPolicySchema.parse(YAML.parse(policyBytes.bytes.toString("utf8")));
  const protectedLedger = pinProtectedLedger(workspace);
  if (policy.opsPolicy.backups.requireEncryptedBackups && policy.opsPolicy.backups.defaultBackupEncryption !== "PASSPHRASE_AES_256_GCM") throw new Error("unsupported backup encryption policy");
  const passphraseFile = process.env.AMC_BACKUP_PASSPHRASE_FILE, passphrase = backupPassphraseFromEnv();
  if ((protectedLedger || policy.opsPolicy.backups.requireEncryptedBackups) && !passphrase)
    throw new Error("AMC_BACKUP_PASSPHRASE_FILE (or AMC_BACKUP_PASSPHRASE) is required for encrypted backups");
  const assertPolicyCurrent = () => {
    assertOwnerMode(workspace, "backup create");
    if (protectedLedgerEnabled(workspace) !== protectedLedger) throw new Error("backup protection changed while preparing");
    if (!sameBackupFile(policyBytes, backupFileState(policyPath)) || !sameBackupFile(policySigBytes, backupFileState(policySigPath)))
      throw new Error("backup ops policy changed while preparing or continuing publication");
    const checked = verifyOpsPolicyBytes(workspace, policyBytes.bytes, policySigBytes.bytes);
    if (!checked.valid) throw new Error(`ops policy invalid: ${checked.reason ?? "signature verification failed"}`);
  };
  // Capture all actual manifest/TR/Merkle authority before the attempt's first await; do not rebase after archive/audit progress.
  const authority = captureBackupAuthority(workspace), policySigner = authority.descriptor;
  const logAuthority = captureWorkspaceLogAuthority(workspace, assertPolicyCurrent);
  const name = `backup-create-${sha256Hex(outFile).slice(0, 24)}`, lockRoot = dirname(outFile);
  const exclude = [...policy.opsPolicy.backups.excludePaths];
  if (isWithin(workspace, lockRoot)) exclude.push(relative(workspace, join(lockRoot, `.${name}.lock`)), relative(workspace, join(lockRoot, `.${name}-locks`)));
  const output = captureBackupOutput(workspace, outFile);
  let assertRetryInputs: (() => void) | undefined;
  const attempt = async () => {
    assertRetryInputs?.();
    const files = withoutSqliteSidecars(collectFiles(workspace, policy.opsPolicy.backups.includePaths, exclude));
    const sourceWorkspaces = captureManifestSources(workspace, files);
    // P2-09: SQLite files are captured as consistent snapshots, so live appends neither tear nor invalidate the backup.
    let snapshotDir: string | undefined;
    let snapshotFailure: { cause: unknown } | undefined;
    let snapshots: ReturnType<typeof snapshotSqliteFiles>;
    try { snapshots = snapshotSqliteFiles(workspace, files, () => snapshotDir ??= makeScratch(operator, "backup.sqlite-scratch-admit")); }
    catch (cause) { snapshotFailure = { cause }; throw cause; }
    finally { if (snapshotDir) cleanupScratch(operator, snapshotDir, "backup.sqlite-scratch", snapshotFailure); }
    const temp = makeScratch(operator, "backup.create-async-scratch-admit");
    const progress: BackupAttemptProgress = { plannedPublication: null, archiveSha256: null, archiveWriteAttempted: false,
      archiveWriteReturned: false, opsAuditAttempted: false, opsAudit: null, transparencyAttempted: false, transparency: null };
    let failed = false, primary: unknown;
    try {
    const snapshotted = (path: string) => snapshots.has(relative(workspace, path).replaceAll("\\", "/"));
    const extras = [policyPath, policySigPath, join(workspace, "package.json"), merkleCurrentRootPath(workspace),
      merkleCurrentRootSigPath(workspace), transparencySealSigPath(workspace), join(workspace, ".amc", "evidence.sqlite")];
    const original = new Map([...new Set([...files.map(path => join(workspace, path)), ...extras])].filter(path => !snapshotted(path)).map(path => [path, backupFileState(path)] as const));
    if (!sameBackupFile(policyBytes, original.get(policyPath)!) || !sameBackupFile(policySigBytes, original.get(policySigPath)!)) throw new Error("backup inputs changed while preparing. Check the workspace configuration and backup policy.");
    const selectedSources = [...original.keys(), ...[...snapshots.keys()].map(path => join(workspace, path)), ...(passphraseFile?.trim() ? [resolve(passphraseFile.trim())] : [])];
    output.assertNoAlias(selectedSources);
    const selected = new Set(files);
    const assertStableInputs = (): void => {
      assertInputsCurrent(true);
      output.assertNoAlias(selectedSources);
    };
    const assertInputsCurrent = (allowStudioDrift = false): void => {
      const current = withoutSqliteSidecars(collectFiles(workspace, policy.opsPolicy.backups.includePaths, exclude));
      const currentPaths = new Set(current);
      if (files.some(path => !currentPaths.has(path))) throw new Error("backup inputs changed while preparing. A selected file disappeared.");
      checkBackupSources(workspace, files, snapshots, sourceWorkspaces);
      const changed = current.filter(path => !selected.has(path));
      const added = changed.some(path => !STUDIO_BACKUP_INPUT.test(path));
      for (const [path, before] of original) {
        if (!sameBackupFile(before, backupFileState(path))) changed.push(relative(workspace, path).replaceAll("\\", "/"));
      }
      if (changed.length === 0) return;
      if (!retryInputDrift || !changed.every(path => STUDIO_BACKUP_INPUT.test(path))) {
        const reason = changed.some(path => path === "package.json" || [policyPath, policySigPath].includes(join(workspace, path)))
          ? "Check the workspace configuration and backup policy."
          : added ? "A selected file was added." : "A selected record changed. Check for other writers.";
        throw new Error(`backup inputs changed while preparing. ${reason}`);
      }
      if (!allowStudioDrift) throw new BackupInputDriftError(assertStableInputs);
    };
    const assertPreparing = (signed?: SignedDigest) => {
      assertInputsCurrent(); assertRetryInputs?.(); output.assertNoAlias(selectedSources);
      assertPolicyCurrent(); authority.assertCurrent(signed); logAuthority.assertCurrent(); output.assertOriginal();
    };
    const rootBytes = original.get(merkleCurrentRootPath(workspace))?.bytes;
    const root = rootBytes === undefined ? null : merkleRootRowSchema.parse(JSON.parse(rootBytes.toString("utf8")));
    const packageBytes = original.get(join(workspace, "package.json"))?.bytes;
    let version = "unknown";
    try { const parsed = JSON.parse(packageBytes?.toString("utf8") ?? "null") as { version?: unknown } | null;
      if (typeof parsed?.version === "string") version = parsed.version; } catch { /* Preserve packageVersion's unknown fallback. */ }
      const payloadSrc = join(temp, "payload-src"), payloadTar = join(temp, "workspace.tar.gz"), bundleRoot = join(temp, "amc-backup");
      ensureDir(payloadSrc); ensureDir(join(bundleRoot, "payload")); ensureDir(join(bundleRoot, "keys"));
      for (const path of files) {
        const state = snapshots.get(path) ?? original.get(join(workspace, path));
        if (state === undefined || state === null) throw new Error("backup source disappeared while preparing");
        writeFileAtomic(join(payloadSrc, path), state.bytes, state.mode);
      }
      if (protectedLedger) assertProtectedBackupCopy(payloadSrc, workspaceSelfTrust(workspace), { localSource: true });
      createTarGzipArchive(payloadSrc, payloadTar);
      const encrypted = encryptBackupPayload(readFileSync(payloadTar), passphrase ?? ""), payloadSha = sha256Hex(encrypted.encrypted);
      writeFileAtomic(join(bundleRoot, "payload", "workspace.tar.gz.enc"), encrypted.encrypted, 0o600);
      writeFileAtomic(join(bundleRoot, "payload.sha256"), `${payloadSha}\n`, 0o644);
      const backupId = `bkp_${randomUUID()}`, seal = original.get(transparencySealSigPath(workspace)), db = snapshots.get(".amc/evidence.sqlite") ?? original.get(join(workspace, ".amc", "evidence.sqlite"));
      const manifest = backupManifestSchema.parse({
      v: 1, backupId, createdTs: Date.now(), workspace: { pathHint: realpathSync(workspace), amcVersion: version, nodeVersion: process.version },
      sourceWorkspaces,
        policy: { opsPolicySha256: policyDigest }, payload: { encryption: encrypted.envelope, payloadSha256: payloadSha },
        files: files.map(path => { const bytes = (snapshots.get(path) ?? original.get(join(workspace, path)))!.bytes; return { path, sha256: sha256Hex(bytes), bytes: bytes.byteLength }; }),
        integrity: { transparencyRoot: root?.root ?? "", transparencySealSigSha256: sha256Hex(seal?.bytes ?? Buffer.alloc(0)), evidenceDbSha256: db === null || db === undefined ? null : sha256Hex(db.bytes) },
        signing: { algorithm: policySigner.algorithm, auditorFingerprint: policySigner.fingerprint }
      });
      const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2)), digest = sha256Hex(manifestBytes);
      writeFileAtomic(join(bundleRoot, "manifest.json"), manifestBytes, 0o644);
      assertPreparing();
      const signed = await signDigestWithPolicyAsync({ workspace, kind: "BACKUP_MANIFEST", digestHex: digest, expectedSigner: policySigner, beforeSign: () => assertPreparing() });
      assertPreparing(signed);
      const sig = backupManifestSigSchema.parse({ digestSha256: digest, signature: signed.signature, signedTs: signed.signedTs, signer: "auditor", envelope: signed.envelope });
      writeFileAtomic(join(bundleRoot, "manifest.sig"), JSON.stringify(sig, null, 2), 0o644);
      writeFileAtomic(join(bundleRoot, "keys", "auditor.pub"), policySigner.publicKeyPem, 0o644);
      const archive = join(temp, "prepared.amcbackup"); createTarGzipArchive(bundleRoot, archive);
      const archiveBytes = readFileSync(archive), mode = output.before?.mode ?? (lstatSync(archive).mode & 0o777);
      const publication = { outFile, manifestPath: `${outFile}#manifest.json`, backupId }, archiveSha256 = sha256Hex(archiveBytes);
      progress.plannedPublication = publication; progress.archiveSha256 = archiveSha256;
      assertPreparing(signed);
      removeScratch(operator, temp, "backup.create-async-scratch");
      const operatorLedger = join(workspace, ".amc", "evidence.sqlite");
      if (operator === realpathSync(workspace) && original.has(operatorLedger) && !selected.has(".amc/evidence.sqlite")) {
        original.set(operatorLedger, backupFileState(operatorLedger));
      }
      const published = withControlFileLock({ root: lockRoot, name, operation: () => {
        assertPreparing(signed); // All consumed inputs/aliases first; original authority then the last original output CAS.
        try {
          replaceBackup(workspace, outFile, passphrase, output.before !== null, () => {
            checkBackupSources(workspace, files, snapshots, sourceWorkspaces);
            output.assertOriginal();
            progress.archiveWriteAttempted = true;
            writeFileAtomic(outFile, archiveBytes, mode); progress.archiveWriteReturned = true;
          });
          const acknowledged = backupFileState(outFile);
          if (acknowledged === null || acknowledged.mode !== mode || !acknowledged.bytes.equals(archiveBytes)) throw new Error("backup returned archive differs from the exact prepared bytes or mode");
          return acknowledged; // Retain own stable identity only after exact expected bytes/mode validation.
        } catch (cause) {
          if (!progress.archiveWriteAttempted) throw cause;
          throw new BackupArchivePublicationError(publication, archiveSha256, progress.archiveWriteReturned, cause);
        }
      } });
      // Own archive/audit/log progress must not be tested against the old whole-workspace input snapshot.
      const assertPublished = () => {
        assertPolicyCurrent(); authority.assertCurrent(signed); logAuthority.assertCurrent(); output.assertPathCurrent();
        if (!sameBackupFile(published, backupFileState(outFile))) throw new Error("backup acknowledged archive changed during publication continuation");
      };
      try {
        assertPublished(); progress.opsAuditAttempted = true;
        progress.opsAudit = appendOpsAuditEvent({ workspace, auditType: "BACKUP_CREATED", payload: { backupId, outFile, payloadSha256: payloadSha, fileCount: manifest.files.length } });
      } catch (cause) { throw new BackupPublicationIncompleteError(publication, archiveSha256, "ops-audit", progress.opsAudit, progress.opsAuditAttempted, null, cause); }
      try {
        progress.transparencyAttempted = true;
        progress.transparency = await appendTransparencyEntryAsync({ workspace, type: "BACKUP_CREATED", agentId: "system", artifact: { kind: "policy", id: backupId, sha256: digest } }, {
          beforeCommit: () => withControlFileLock({ root: lockRoot, name, operation: assertPublished })
        });
        assertPublished();
      } catch (cause) { throw new BackupPublicationIncompleteError(publication, archiveSha256, "transparency", progress.opsAudit, progress.transparencyAttempted, progress.transparency, cause); }
      return publication;
    } catch (cause) { failed = true; primary = cause; throw cause; }
    finally {
      try { removeScratch(operator, temp, "backup.create-async-scratch"); }
      // oxlint-disable-next-line no-unsafe-finally -- A cleanup failure must surface, with any primary failure, instead of reporting success.
      catch (cleanup) { throw new BackupCleanupIncompleteError(Object.freeze({ ...progress }), temp, failed, primary, cleanup); }
    }
  };
  const attempts = retryInputDrift ? 4 : 1;
  for (let attemptNumber = 1; ; attemptNumber++) {
    try { return await attempt(); }
    catch (error) {
      if (!(error instanceof BackupInputDriftError) || attemptNumber >= attempts) throw error;
      // A new snapshot may include later data, but cannot select a new signer, control state, or output predecessor.
      error.assertStableInputs(); assertPolicyCurrent(); authority.assertCurrent(); logAuthority.assertCurrent(); output.assertOriginal();
      assertRetryInputs ??= error.assertStableInputs;
      await delay(100 * attemptNumber);
    }
  }
}

function loadBundle(bytes: Buffer): (path: string) => Buffer | undefined {
  const files = readTarGzipFiles(bytes, "backup bundle", AMC_ARCHIVE_LIMITS);
  const root = files.has("manifest.json") ? "" :
    [...files.keys()].find(path => /^[^/]+\/manifest\.json$/.test(path))?.slice(0, -"manifest.json".length) ?? "";
  return path => files.get(root + path)?.bytes;
}

/** keys/auditor.pub, the envelope key and --pubkey only locate the signer; admitKey decides whether it counts (P0-09). */
function verifyManifestSignature(manifestBytes: Buffer, sigBytes: Buffer, candidates: Array<string | null>, trust: TrustContext,
  signatures: IssuerAdmission[], signing: BackupManifest["signing"]): string[] {
  const errors: string[] = [];
  const digest = sha256Hex(manifestBytes);
  try {
    const sig = backupManifestSigSchema.parse(JSON.parse(sigBytes.toString("utf8")) as unknown);
    const check = checkDigestSignature({ signature: "manifest.sig", purpose: "artifact-seal", digestHex: digest, signatureB64: sig.signature, envelope: sig.envelope,
      candidates: [...candidates, envelopePublicKey(sig.envelope)], context: trust, claimedSignedAt: sig.signedTs });
    signatures.push(check.admission);
    if (check.verified) {
      const pem = [...candidates, envelopePublicKey(sig.envelope)].find(pem => typeof pem === "string" && signingKeyId(pem) === check.admission.keyId);
      if (typeof pem !== "string" || canonicalSigningKey(pem)?.algorithm !== signing.algorithm || check.admission.keyId !== signing.auditorFingerprint) {
        errors.push("manifest signing metadata does not match verified signer");
      }
    }
    if (sig.digestSha256 !== digest) {
      errors.push("manifest digest mismatch");
    } else if (!check.verified || (sig.envelope !== undefined && sig.signature !== sig.envelope.sigB64)) {
      errors.push("manifest signature invalid");
    }
  } catch (error) {
    errors.push(`invalid manifest signature payload: ${String(error)}`);
  }
  return errors;
}

/**
 * Verifies a .amcbackup offline. keys/auditor.pub and --pubkey only locate the signer; manifest.sig needs a key the
 * trust context admits for artifact-seal (P0-09). ok equals report.trusted.
 */
type VerifyBackupInput = { backupFile: string; pubkeyPath?: string; passphrase?: string; trust: TrustContext; checkpointWorkspace?: string };

export function verifyBackup(params: VerifyBackupInput): {
  ok: boolean;
  errors: string[];
  manifest: BackupManifest | null;
  report: VerifierReportV1;
} {
  const checkpointWorkspace = params.checkpointWorkspace && physicalPathWithMissingSuffix(params.checkpointWorkspace);
  const result = inspectBackup(checkpointWorkspace ? { ...params, checkpointWorkspace } : params).verification;
  if (result.ok && result.manifest && checkpointWorkspace) {
    recordRecoverySample(checkpointWorkspace, "backup", true, result.manifest.createdTs);
  }
  return result;
}

function inspectBackup(params: VerifyBackupInput, purpose: "recovery" | "replacement" = "recovery") {
  const errors: string[] = [];
  const signatures: IssuerAdmission[] = [];
  const bytes = boundedFile(params.backupFile, AMC_ARCHIVE_LIMITS.maxCompressedBytes);
  let files: ReturnType<typeof readTarGzipFiles> | null = null;
  let manifest: BackupManifest | null = null;
  const finish = () => {
    const report = buildVerifierReport({ artifact: { kind: "backup", path: resolve(params.backupFile), sha256: sha256Hex(bytes) },
      context: params.trust, integrityErrors: errors, signatures, anchoring: { status: "not-applicable", detail: null } });
    return { verification: { ok: report.trusted, errors, manifest, report }, files };
  };
  let read: ReturnType<typeof loadBundle>;
  try {
    read = loadBundle(bytes);
  } catch (error) {
    errors.push(`backup bundle extract failed: ${String(error)}`);
    return finish();
  }
    const manifestBytes = read("manifest.json"), sigBytes = read("manifest.sig");
    const encrypted = read("payload/workspace.tar.gz.enc"), payloadDigest = read("payload.sha256");
    if (!manifestBytes || !sigBytes || !encrypted || !payloadDigest) {
      errors.push("backup bundle missing required files");
      return finish();
    }
    try {
      manifest = backupManifestSchema.parse(JSON.parse(manifestBytes.toString("utf8")) as unknown);
    } catch (error) {
      errors.push(`invalid manifest: ${String(error)}`);
      return finish();
    }
    const candidates = [params.pubkeyPath ? readUtf8(resolve(params.pubkeyPath)) : null, read("keys/auditor.pub")?.toString("utf8") ?? null];
    errors.push(...verifyManifestSignature(manifestBytes, sigBytes, candidates, params.trust, signatures, manifest.signing));
    const payloadSha = sha256Hex(encrypted);
    if (payloadSha !== manifest.payload.payloadSha256) {
      errors.push("payload sha mismatch");
    }
    const payloadShaFile = payloadDigest.toString("utf8").trim();
    if (payloadShaFile !== payloadSha) {
      errors.push("payload.sha256 file mismatch");
    }
    const passphrase = params.passphrase ?? backupPassphraseFromEnv();
    if (!passphrase || passphrase.length === 0) {
      errors.push("backup passphrase required for full verification");
      return finish();
    }
    try {
      const decrypted = decryptBackupPayload({
        encrypted,
        passphrase,
        envelope: manifest.payload.encryption as BackupEncryptionEnvelope
      });
      files = readTarGzipFiles(decrypted, "backup payload", AMC_ARCHIVE_LIMITS);
      errors.push(...verifyDecryptedFiles(files, manifest));
      // Comparing a prior output before replacement needs byte integrity only. Its checkpoint can have advanced.
      if (!errors.length && purpose === "recovery") errors.push(...verifyControlCheckpoints(files, params.checkpointWorkspace));
    } catch (error) {
      errors.push(`payload decrypt failed: ${String(error)}`);
    }
    return finish();
}

export function printBackup(bundleFile: string): BackupManifest {
  const manifest = loadBundle(boundedFile(bundleFile, AMC_ARCHIVE_LIMITS.maxCompressedBytes))("manifest.json");
  if (!manifest) throw new Error("manifest.json missing from backup bundle");
  return backupManifestSchema.parse(JSON.parse(manifest.toString("utf8")) as unknown);
}

export type RestoreDisposition = "recovered" | "offline-copy" | "inspection" | "unverified";

export async function restoreBackup(params: {
  workspace: string;
  inspectionSource?: string;
  backupFile: string;
  toDir: string;
  force?: boolean;
  passphrase?: string;
  pubkeyPath?: string;
  /** The operator's pins for the backup's auditor key (P0-09); --allow-unpinned restores an integrity-only backup. */
  trust: TrustContext;
}): Promise<{
  restoredTo: string;
  /** Over an existing workspace (--force): where the entries the restore replaced were kept; null for a new target. */
  replacedTo: string | null;
  /** Trust describes the archive and ledger as of the backup. A verified copy still stays offline. */
  trusted: boolean;
  disposition: RestoreDisposition;
  /** Signed outcome in the operator workspace, separate from the provisional assessment in the restored folder. */
  outcomeEventHash: string | null;
  warnings: string[];
  /** The restored copy's ledger as ledgerIssuanceVerdict reads it (as of the backup's time, operator's monitor pin); not ok makes `backup restore` exit 1. */
  ledger: { ok: boolean; status: string; errors: string[] };
  report: VerifierReportV1;
}> {
  const operator = operatorWorkspace(params.workspace);
  const target = physicalPathWithMissingSuffix(params.toDir);
  const inspection = params.inspectionSource !== undefined;
  if (inspection && (!params.inspectionSource?.trim() || params.force || pathExists(target)
    || physicalPathWithMissingSuffix(params.inspectionSource) === target)) {
    throw new Error("Offline inspection requires a separate new directory and the original workspace path. Do not use --force.");
  }
  const checkpointWorkspace = inspection ? physicalPathWithMissingSuffix(params.inspectionSource!) : target;
  const { verification: verify, files } = inspectBackup({
    backupFile: params.backupFile,
    checkpointWorkspace,
    passphrase: params.passphrase,
    pubkeyPath: params.pubkeyPath,
    trust: params.trust
  });
  if (verdictExitCode(verify.report) === 1 || !verify.manifest || !files) {
    throw new Error(`backup verify failed: ${untrustedReasons(verify.report).join("; ")}`);
  }
  if (isWithin(target, operator)) throw new Error("restore operator workspace must not be inside the restore target");
  const existed = pathExists(target);
  if (existed && !params.force) {
    throw new Error(`restore target already exists: ${target} (use --force)`);
  }
  assertStorageAdmission(target);
  const scratch = makeScratch(operator, "backup.restore-scratch-admit");
  const stage = restoreStage(scratch, checkpointWorkspace);
  let published = false;
  let failure: { cause: unknown } | undefined;
  try {
    for (const [path, file] of files) writeFileAtomic(join(stage, path), file.bytes, file.mode);
    assertKeysetRestorable(target, stage);
    const protectedLedger = protectedLedgerEnabled(target) || protectedLedgerEnabled(stage)
      || files.has(PROTECTED_LEDGER_MARKER);
    if (protectedLedger) {
      if (!(params.passphrase ?? backupPassphraseFromEnv())?.trim()) throw new Error("protected restore requires a nonempty backup passphrase");
      if (!hasProtectedLedgerMarker(stage)) throw new Error("protected restore refuses an unprotected backup");
      assertProtectedBackupCopy(stage, params.trust, { now: verify.manifest.createdTs });
    }
    const { warnings, ledger, publishHead, copy, stagedEventHash } = sealRestore(stage, target, verify.report, verify.manifest, params.backupFile, params.trust, inspection);
    if (protectedLedger && (!ledger.ok || warnings.some(warning => !isInfo(warning)))) {
      throw new Error(`protected restore verification failed: ${warnings.join("; ")}`);
    }
    if (existed && !ledger.ok) {
      throw new Error(`Restore stopped before replacing the destination. Its evidence history could not be verified. ${ledger.errors.join(" ")}`);
    }
    const warnAfterCommit = (issue: string) => {
      warnings.push(issue);
      try { writeContained(target, ".amc/RESTORE_WARNING.txt", issue + "\n", 0o600, "create"); }
      catch { warnings.push("AMC could not save the warning file. Keep this report with the backup."); }
    };
    const publish = () => {
      assertStorageAdmission(target);
      if (physicalPathWithMissingSuffix(params.toDir) !== target || pathExists(target) !== existed) throw new Error("restore target changed while staging");
      assertKeysetRestorable(target, stage);
      if (existed) checkOfflineDestination(target, stage);
      // On a fresh restore the parent opening lock covers the final rename.
      const result = commitRestore(stage, target, existed);
      published = true;
      if (!inspection && !copy && verify.report.trusted && ledger.ok && warnings.every(isInfo) && !publishHead()) {
        // The rename has committed. Preserve every copy and surface the location even if warning storage also failed.
        const issue = "Keep this copy offline. AMC could not confirm the signed restore position on this machine. Check storage and verify the evidence before use.";
        warnAfterCommit(issue);
        ledger.ok = false;
        ledger.status = HEAD_ANCHOR_UNAVAILABLE;
        ledger.errors.push(issue);
      }
      return result;
    };
    const replacedTo = withBackupDeletion([operator], "backup.restore-scratch", () => {
      const result = existed ? withRestoreLock(target, stage, publish) : withWriterAdmission(dirname(target), publish);
      try {
        if (existed || stage !== scratch) rmSync(scratch, { recursive: true, force: true });
      } catch {
        warnAfterCommit("Keep this copy offline. The restore finished but private staging files may remain at " + scratch + ". Protect this folder and keep the report.");
      }
      return result;
    });
    let disposition: RestoreDisposition = inspection ? "inspection" : !warnings.every(isInfo) ? "unverified" : copy ? "offline-copy" : "recovered";
    let outcomeEventHash: string | null = null;
    try {
      outcomeEventHash = appendOpsAuditEvent({
        workspace: operator, auditType: "BACKUP_RESTORE_RESULT",
        payload: { backupId: verify.manifest.backupId, target, stagedEventHash, disposition, ledger: ledger.status },
        severity: disposition === "unverified" ? "HIGH" : "LOW"
      }).eventHash;
    } catch {
      disposition = "unverified";
      warnAfterCommit("Keep this copy offline. AMC could not record the final restore result in the operator workspace.");
    }
    return { restoredTo: target, replacedTo, trusted: warnings.every(isInfo), disposition, outcomeEventHash, warnings, ledger, report: verify.report };
  } catch (cause) {
    failure = { cause };
    throw cause;
  } finally {
    if (!published) cleanupScratch(operator, scratch, "backup.restore-scratch", failure);
  }
}

/** An informational restore note (an open session in the copy): kept in the warnings, never a reason to distrust the restore. */
const isInfo = (warning: string): boolean => warning.startsWith("INFO: ");

/** Verifies the staged workspace and writes its restore warning, audit row and transparency entry, all inside `stage`. */
function sealRestore(stage: string, target: string, report: VerifierReportV1, manifest: BackupManifest, source: string,
  trust: TrustContext, inspection: boolean) {
  const warnings = report.trusted ? [] : untrustedReasons(report).map((reason) => `UNTRUSTED (--allow-unpinned): ${reason}`);
  const opsSig = verifyOpsPolicySignature(stage);
  if (!opsSig.valid) {
    warnings.push(`ops policy invalid after restore: ${opsSig.reason ?? "unknown"}`);
  }
  const tlog = verifyTransparencyLog(stage);
  if (!tlog.ok) warnings.push(...tlog.errors.map((row) => `transparency: ${row}`));
  const merkle = verifyTransparencyMerkle(stage);
  if (!merkle.ok) warnings.push(...merkle.errors.map((row) => `merkle: ${row}`));
  // D-INT-7: the restored ledger is verified as of the backup's createdTs, iff the backup verified as trusted.
  const now = verifyInstantFor({ signedTs: manifest.createdTs, admitted: report.trusted });
  // M2-5: the structured verdict every issuer uses (operator's pin, payloads, quarantine), never inferred from warning text.
  const checked = inspection ? verifyLedgerIntegrity(stage, { now, trust }) : verifyLedgerForRestore(stage, target, { now, trust });
  const verdict = ledgerIssuanceVerdict(checked, { requireHeadAnchor: checked.headAnchor?.status === "mark-unreadable" });
  const ledger = { ...verdict, status: verdict.ok ? "verified" : verdict.notClean ?? "failed" };
  if (checked.headAnchor?.status === "copy") {
    warnings.push("INFO: This machine has the original at another path. Keep this copy offline and verify its history before use.");
  }
  if (!ledger.ok) warnings.push(...ledger.errors.map((row) => `ledger: ${row}`));
  const open = openSessionsAt(verdict, now);
  if (open) warnings.push(`INFO: ${open}`);
  if (inspection) warnings.push("Offline inspection only. Checkpoints remain bound to the source. Do not operate this copy.");
  const problems = warnings.filter((warning) => !isInfo(warning));
  if (problems.length > 0) {
    writeFileAtomic(
      join(stage, ".amc", "RESTORE_WARNING.txt"),
      ["Workspace restored but verification warnings were found:", ...warnings].join("\n"),
      0o644
    );
  }
  let stagedEventHash = "";
  const publishHead = stageRestoreAuditHead(stage, target, () => {
    const event = appendOpsAuditEvent({
      workspace: stage, auditType: "BACKUP_RESTORED",
      payload: { phase: "staged", backupId: manifest.backupId, source, target, inspection, warnings: problems.length,
        verification: { backupSignatureTrusted: report.trusted, ledger: ledger.status, transparencyLog: tlog.ok, merkle: merkle.ok } },
      severity: problems.length > 0 ? "HIGH" : "LOW"
    });
    stagedEventHash = event.eventHash;
    return event;
  });
  appendTransparencyEntry({
    workspace: stage,
    type: "BACKUP_RESTORED",
    agentId: "system",
    artifact: { kind: "policy", id: manifest.backupId, sha256: manifest.payload.payloadSha256 }
  });
  return { publishHead, copy: checked.headAnchor?.status === "copy", stagedEventHash, warnings,
    ledger: { ok: ledger.ok, status: ledger.status, errors: ledger.errors } };
}

function backupReplacementTrust(workspace: string): TrustContext {
  const trust = workspaceSelfTrust(workspace);
  const signer = describePolicySigner(workspace, "BACKUP_MANIFEST");
  return signer.mode === "NOTARY"
    ? withPins(trust, [{ keyId: signer.fingerprint, purposes: ["artifact-seal"], origin: "workspace backup notary" }])
    : trust;
}

function isEmbeddedBackup(path: string, bytes: Buffer): boolean {
  if (path.toLowerCase().endsWith(".amcbackup")) return true;
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return false;
  try {
    const read = loadBundle(bytes);
    return read("payload/workspace.tar.gz.enc") !== undefined;
  } catch (error) {
    // Gzipped retention records can be ordinary data. A failed tool did not decide that question.
    if (error instanceof Error && error.cause !== undefined) throw error;
    return false;
  }
}
