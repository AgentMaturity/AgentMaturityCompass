import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import YAML from "yaml";
import { join, dirname, relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { setImmediate, setTimeout as delay } from "node:timers/promises";
import { AsyncLocalStorage } from "node:async_hooks";
import { ensureDir, pathExists, readUtf8, writeFileAtomic } from "../../utils/fs.js";
import { sha256Hex } from "../../utils/hash.js";
import { copyLacks, verifyDecryptedFiles, verifyControlCheckpoints, type CheckedCopy } from "./verifyBackupPayload.js";
import { recordRecoverySample } from "../metrics/recoveryMetrics.js";
import { readVerifiedOpsPolicy, opsPolicyPath, opsPolicySigPath, opsPolicySchema, verifyOpsPolicyBytes } from "../policy.js";
import { currentTransparencyMerkleRoot } from "../../transparency/merkleIndexStore.js";
import { transparencySealSigPath, appendTransparencyEntry, appendTransparencyEntryAsync } from "../../transparency/logChain.js";
import { HEAD_ANCHOR_UNAVAILABLE } from "../../ledger/ledgerIssuanceVerdict.js";
import { readContained, writeContained } from "../../utils/containedFs.js";
import { captureManifestSources, checkBackupSources, collectFiles, copySelectedFiles, evidenceSnapshotSha, packageVersion } from "./backupInputs.js";
import { isInfo, sealRestore, withCopiedKeys } from "./sealRestore.js";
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
import { withEphemeralHighWater } from "../../keys/highWater.js";
import { buildVerifierReport, checkDigestSignature, envelopePublicKey, untrustedReasons, verdictExitCode, type IssuerAdmission, type TrustContext, type VerifierReportV1 } from "../../trust/index.js";
import { boundedFile } from "../../standard/externalEvidenceFiles.js";
import { createTarGzipArchive, readSmallArchive, readTarGzipFiles } from "../../security/safeTarArchive.js";
import { backupFileState, captureBackupOutput, sameBackupFile } from "./backupOutput.js";
import { capturePurposePublication, assertPurposePublicationCurrent } from "../../keys/purposePublication.js";
import { assertKeysetComplete, assertKeysetRestorable, boundProviderKey } from "../../keys/keyset.js";
import { keyPolicy, loadKeysConfig } from "../../keys/keysConfig.js";
import { workspacePathForKeys } from "../../keys/keyRevocations.js";
import { assertSigningKeyUsable, getSigningKey, getSigningPublicKeyPem } from "../../keys/signingKeys.js";
import { publicKeyFromPrivate } from "../../crypto/keyHistoryEnvelope.js";
import { vaultStatus } from "../../vault/vault.js";
import { loadTrustConfig } from "../../trust/trustConfig.js";
import { canonicalize } from "../../utils/json.js";
import { admitBackupSource, closeEarlierCopy, prepareEarlierCopy, privateCopyRoot, type EarlierCopy } from "./beforeUpdate.js";
import { assertStorageAdmission, checkStorageForCopy } from "../../residency/checkEgress.js";
import { hasProtectedLedgerMarker, pinProtectedLedger, protectedLedgerEnabled, PROTECTED_LEDGER_MARKER } from "../../ledger/encryption/protectedProfile.js";
import { withPins, workspaceSelfTrust } from "../../trust/trustContext.js";
import { assertProtectedBackupCopy } from "./protectedBackup.js";
import { realWorkspace, withBackupDeletion, withOwnScratch } from "./backupDeletion.js";
import { physicalPathWithMissingSuffix, isWithin } from "../../utils/pathSafety.js";
import { backupLimits, BackupReadError, checkBackupBytes, checkSelection, couldNotLook } from "./backupLimits.js";
import { captureChatFiles, captureFiles, holdsRecords } from "./chatSnapshot.js";
import { checkBundle, packPayload, recordsBeside } from "./copyWorker.js";
import { recordKeys } from "./recordCheck.js";

/** A named file comes first, even if the environment also holds a password. */
function backupPassphraseFromEnv(): string | null {
  const file = process.env.AMC_BACKUP_PASSPHRASE_FILE?.trim();
  if (file) return readUtf8(resolve(file)).trim();
  const direct = process.env.AMC_BACKUP_PASSPHRASE;
  return direct && direct.trim().length > 0 ? direct.trim() : null;
}

function replaceBackup(workspace: string, outFile: string, passphrase: string | null, existing: boolean, publish: () => void, beforeUpdate = false): void {
  if (beforeUpdate) checkStorageForCopy(workspace); else assertStorageAdmission(workspace);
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

function operatorWorkspace(workspace: string, beforeUpdate = false): string {
  if (!workspace?.trim()) throw new Error("backup requires an explicit operator workspace");
  const root = realWorkspace(workspace);
  getSigningPublicKeyPem(root, "ledger-row");
  if (beforeUpdate) checkStorageForCopy(root); else assertStorageAdmission(root);
  return root;
}

/** Use the same file list for the manifest and the payload, including any rows committed during selection. */
function selectedSnapshot(
  workspace: string, files: string[], snapshots: ReturnType<typeof snapshotSqliteFiles>, include: string[], exclude: string[], live = true
) {
  const refs = snapshots.get(".amc/evidence.sqlite")?.references ?? (files.some(holdsRecords) ? [] : undefined);
  const chat = refs && captureChatFiles(workspace, files, include, exclude, refs, live);
  checkSelection(workspace, chat?.files ?? files, snapshots);
  return chat;
}

function makeScratch(workspace: string, executor: string, admit = withBackupDeletion): string {
  return admit([workspace], executor, () => mkdtempSync(join(workspace, ".amc-backup-scratch-")));
}

function removeScratch(workspace: string, path: string, executor: string, admit = withBackupDeletion): void {
  if (lstatSync(path, { throwIfNoEntry: false }) === undefined) return;
  admit([workspace], executor, () => rmSync(path, { recursive: true, force: true }));
}

function cleanupScratch(workspace: string, path: string, executor: string, failure?: { cause: unknown }, admit = withBackupDeletion): void {
  try { removeScratch(workspace, path, executor, admit); }
  catch (cleanup) {
    if (failure) throw new AggregateError([failure.cause, cleanup], `operation and scratch cleanup failed: ${String(failure.cause)}; ${String(cleanup)}`, failure);
    throw cleanup;
  }
}

/** `passphrase`: what a person typed for this copy. Without it AMC takes the one that the environment names. */
export function createBackup(params: { workspace: string; outFile: string; operatorWorkspace?: string; passphrase?: string }): {
  outFile: string; manifestPath: string; backupId: string; beforeUpdate?: boolean;
  readBack?: CheckedCopy;
} {
  assertStorageAdmission(params.workspace);
  params = { ...params, workspace: workspacePathForKeys(params.workspace) };
  const operator = operatorWorkspace(params.operatorWorkspace ?? params.workspace);
  const { policy, sha256: policySha } = readVerifiedOpsPolicy(params.workspace);
  const protectedLedger = pinProtectedLedger(params.workspace);
  if (policy.opsPolicy.backups.requireEncryptedBackups && policy.opsPolicy.backups.defaultBackupEncryption !== "PASSPHRASE_AES_256_GCM") {
    throw new Error("unsupported backup encryption policy");
  }
  const passphrase = params.passphrase?.trim() || backupPassphraseFromEnv();
  if ((protectedLedger || policy.opsPolicy.backups.requireEncryptedBackups) && !passphrase) {
    throw new Error("AMC_BACKUP_PASSPHRASE_FILE (or AMC_BACKUP_PASSPHRASE) is required for encrypted backups");
  }
  const policySigner = describePolicySigner(params.workspace, "BACKUP_MANIFEST");
  const { includePaths, excludePaths } = policy.opsPolicy.backups;
  let files = withoutSqliteSidecars(collectFiles(params.workspace, includePaths, excludePaths));
  checkSelection(params.workspace, files);
  const sourceWorkspaces = captureManifestSources(params.workspace, files);
  const temp = makeScratch(operator, "backup.create-scratch-admit");
  let failure: { cause: unknown } | undefined;
  try {
  const snapshots = snapshotSqliteFiles(params.workspace, files, () => temp);
  const chat = selectedSnapshot(params.workspace, files, snapshots, includePaths, excludePaths);
  files = chat?.files ?? files;
  const payloadSrc = join(temp, "payload-src");
  const payloadTar = join(temp, "workspace.tar.gz");
  const bundleRoot = join(temp, "amc-backup");
  const payloadDir = join(bundleRoot, "payload");
  const keysDir = join(bundleRoot, "keys");
  ensureDir(payloadSrc);
  ensureDir(payloadDir);
  ensureDir(keysDir);
  copySelectedFiles({ sourceRoot: params.workspace, destinationRoot: payloadSrc, files, snapshots, captured: chat?.captured });
  if (protectedLedger) assertProtectedBackupCopy(payloadSrc, workspaceSelfTrust(params.workspace), { localSource: true });
  createTarGzipArchive(payloadSrc, payloadTar);
  checkBackupBytes(lstatSync(payloadTar).size);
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
    policy: { opsPolicySha256: policySha },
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
      algorithm: policySigner.algorithm, auditorFingerprint: policySigner.fingerprint
    },
    ...(chat?.omittedRecordFiles && { omittedRecordFiles: chat.omittedRecordFiles })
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
  checkBackupBytes(lstatSync(archive).size);
  const { verification } = inspectBackup({ backupFile: archive, passphrase: passphrase ?? "", trust: backupReplacementTrust(params.workspace) }, "replacement");
  const archiveBytes = boundedFile(archive, backupLimits.maxCompressedBytes);
  if (!verification.ok || verification.manifest?.backupId !== backupId || verification.report.artifact.sha256 !== sha256Hex(archiveBytes)) throw new BackupReadError();
  removeScratch(operator, temp, "backup.create-scratch");
  replaceBackup(params.workspace, outFile, passphrase, output.before !== null, () => {
    chat?.assertIndex();
    checkBackupSources(params.workspace, files, snapshots, sourceWorkspaces);
    output.assertOriginal();
    writeFileAtomic(outFile, archiveBytes, output.before?.mode ?? 0o600);
  });
  appendOpsAuditEvent({
    workspace: params.workspace,
    auditType: "BACKUP_CREATED",
    payload: { backupId, outFile, payloadSha256: payloadSha,
      fileCount: manifest.files.length }
  });
  appendTransparencyEntry({
    workspace: params.workspace,
    type: "BACKUP_CREATED",
    agentId: "system",
    artifact: { kind: "policy", id: backupId, sha256: digest }
  });
  return { outFile, manifestPath: `${outFile}#manifest.json`, backupId };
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
    const code = (cause as NodeJS.ErrnoException | null)?.code;
    super(writeReturned ? "AMC wrote the copy but could not check it. Try a new file."
      : code === "ENOSPC" ? "There is not enough space for this copy. Try a folder on another disk."
      : code === "EROFS" || code === "EACCES" || code === "EPERM" ? "AMC cannot write the copy here. Choose a folder where you can save files."
      : "AMC could not finish saving the copy. Check the file and try a new name.", { cause });
    this.name = "BackupArchivePublicationError";
  }
}
export class BackupPublicationIncompleteError extends Error {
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
  { retryInputDrift = false, vaultPhrase, background }: { retryInputDrift?: boolean; vaultPhrase?: string; background?: boolean } = {}): Promise<ReturnType<typeof createBackup>> {
  admitBackupSource(input.workspace);
  const params = { ...input }, workspace = workspacePathForKeys(params.workspace), outFile = resolve(workspace, params.outFile);
  assertOwnerMode(workspace, "backup create");
  const policyPath = opsPolicyPath(workspace), policySigPath = opsPolicySigPath(workspace);
  const policyBytes = backupFileState(policyPath), policySigBytes = backupFileState(policySigPath);
  if (policyBytes === null || policySigBytes === null) throw new Error("ops policy invalid: ops policy or signature missing");
  const policyDigest = sha256Hex(policyBytes.bytes), verifiedPolicy = verifyOpsPolicyBytes(workspace, policyBytes.bytes, policySigBytes.bytes);
  if (!verifiedPolicy.valid) throw new Error(`ops policy invalid: ${verifiedPolicy.reason ?? "signature verification failed"}`);
  const policy = opsPolicySchema.parse(YAML.parse(policyBytes.bytes.toString("utf8")));
  let scratch: string | undefined;
  const privateFolder = () => scratch ??= mkdtempSync(join(privateCopyRoot(workspace), ".amc-backup-scratch-"));
  let earlier: EarlierCopy | null = null;
  try {
  earlier = prepareEarlierCopy(workspace, outFile, privateFolder, vaultPhrase);
  const operator = operatorWorkspace(params.operatorWorkspace ?? workspace, earlier !== null);
  const signing = earlier?.signer ?? workspace, withSigner = earlier?.withSigner ?? (<T>(work: () => T) => work());
  const protectedLedger = earlier ? protectedLedgerEnabled(workspace) : pinProtectedLedger(workspace);
  if (policy.opsPolicy.backups.requireEncryptedBackups && policy.opsPolicy.backups.defaultBackupEncryption !== "PASSPHRASE_AES_256_GCM") throw new Error("unsupported backup encryption policy");
  const typed = input.passphrase?.trim(), passphraseFile = typed ? undefined : process.env.AMC_BACKUP_PASSPHRASE_FILE, passphrase = typed || backupPassphraseFromEnv();
  if ((protectedLedger || policy.opsPolicy.backups.requireEncryptedBackups) && !passphrase)
    throw new Error("AMC_BACKUP_PASSPHRASE_FILE (or AMC_BACKUP_PASSPHRASE) is required for encrypted backups");
  const assertPolicyCurrent = () => {
    earlier?.assertCurrent();
    assertOwnerMode(workspace, "backup create");
    if (protectedLedgerEnabled(workspace) !== protectedLedger) throw new Error("backup protection changed while preparing");
    if (!sameBackupFile(policyBytes, backupFileState(policyPath)) || !sameBackupFile(policySigBytes, backupFileState(policySigPath)))
      throw new Error("backup ops policy changed while preparing or continuing publication");
    const checked = verifyOpsPolicyBytes(workspace, policyBytes.bytes, policySigBytes.bytes);
    if (!checked.valid) throw new Error(`ops policy invalid: ${checked.reason ?? "signature verification failed"}`);
  };
  // Capture all actual manifest/TR/Merkle authority before the attempt's first await; do not rebase after archive/audit progress.
  const authority = withSigner(() => captureBackupAuthority(signing)), policySigner = authority.descriptor;
  const logAuthority = earlier ?? captureWorkspaceLogAuthority(workspace, assertPolicyCurrent);
  const name = `backup-create-${sha256Hex(outFile).slice(0, 24)}`, lockRoot = dirname(outFile);
  const exclude = [...policy.opsPolicy.backups.excludePaths];
  if (isWithin(workspace, lockRoot)) exclude.push(relative(workspace, join(lockRoot, `.${name}.lock`)), relative(workspace, join(lockRoot, `.${name}-locks`)));
  const output = captureBackupOutput(workspace, outFile);
  if (earlier && output.before) throw new Error("Choose a new file outside this folder with --out.");
  let assertRetryInputs: (() => void) | undefined;
  const attempt = async (stop: AbortSignal) => {
    assertRetryInputs?.();
    const live = earlier ? null : recordsBeside(workspace, stop);
    let files = withoutSqliteSidecars(collectFiles(workspace, policy.opsPolicy.backups.includePaths, exclude));
    checkSelection(workspace, files);
    const sourceWorkspaces = captureManifestSources(workspace, files, earlier !== null);
    if (earlier?.needsLedger && !files.includes(".amc/evidence.sqlite")) throw new Error("The signed copy rules leave out the records. Ask the owner to include .amc/evidence.sqlite.");
    let snapshotDir: string | undefined, snapshotFailure: { cause: unknown } | undefined, snapshots: ReturnType<typeof snapshotSqliteFiles>;
    try { snapshots = snapshotSqliteFiles(workspace, files, () => earlier ? privateFolder() : snapshotDir ??= makeScratch(operator, "backup.sqlite-scratch-admit", withOwnScratch), earlier?.sqlite); }
    catch (cause) { snapshotFailure = { cause }; throw cause; }
    finally { if (snapshotDir) cleanupScratch(operator, snapshotDir, "backup.sqlite-scratch", snapshotFailure, withOwnScratch); }
    const chat = selectedSnapshot(workspace, files, snapshots, policy.opsPolicy.backups.includePaths, exclude, !earlier);
    files = chat?.files ?? files;
    const temp = earlier ? privateFolder() : makeScratch(operator, "backup.create-async-scratch-admit", withOwnScratch);
    const progress: BackupAttemptProgress = { plannedPublication: null, archiveSha256: null, archiveWriteAttempted: false,
      archiveWriteReturned: false, opsAuditAttempted: false, opsAudit: null, transparencyAttempted: false, transparency: null };
    let failed = false, primary: unknown;
    try {
    const snapshotted = (path: string) => snapshots.has(relative(workspace, path).replaceAll("\\", "/"));
    const extras = [policyPath, policySigPath, join(workspace, "package.json"), merkleCurrentRootPath(workspace),
      merkleCurrentRootSigPath(workspace), transparencySealSigPath(workspace), join(workspace, ".amc", "evidence.sqlite")];
    const inputs = [...new Set([...files.map(path => join(workspace, path)), ...extras])].filter(path => !snapshotted(path));
    const question = (folder: string) => ({ folder, workspace, files, trust: backupReplacementTrust(workspace), ...withSigner(() => recordKeys(workspace, signing)) });
    const found = live?.(question(workspace)); // Beside the reading below. An earlier folder stays closed: AMC looks at its private files.
    const original = await captureFiles(inputs, chat?.captured ?? new Map(), !!background);
    if (!sameBackupFile(policyBytes, original.get(policyPath)!) || !sameBackupFile(policySigBytes, original.get(policySigPath)!)) throw new Error("backup inputs changed while preparing. Check the workspace configuration and backup policy.");
    const selectedSources = [...original.keys(), ...[...snapshots.keys()].map(path => join(workspace, path)), ...(passphraseFile?.trim() ? [resolve(passphraseFile.trim())] : [])];
    output.assertNoAlias(selectedSources);
    const selected = new Set(files);
    const assertStableInputs = (): void => { assertInputsCurrent(true); output.assertNoAlias(selectedSources); };
    const assertInputsCurrent = (allowStudioDrift = false): void => {
      const current = withoutSqliteSidecars(collectFiles(workspace, policy.opsPolicy.backups.includePaths, exclude));
      const currentPaths = new Set(current);
      if (files.some(path => !currentPaths.has(path))) throw new Error("backup inputs changed while preparing. A selected file disappeared.");
      checkBackupSources(workspace, files, snapshots, sourceWorkspaces, earlier !== null);
      chat?.assertIndex();
      const changed = current.filter(path => !selected.has(path) && !chat?.later(path));
      const added = changed.some(path => !STUDIO_BACKUP_INPUT.test(path));
      for (const [path, before] of original) {
        const rel = relative(workspace, path).replaceAll("\\", "/");
        if (!chat?.checkedTogether(path) && !sameBackupFile(before, backupFileState(path)) && !chat?.later(rel)) changed.push(rel);
      }
      if (changed.length === 0) return;
      if (!retryInputDrift || changed.some(path => (chat && path.startsWith(".amc/blobs/")) || !STUDIO_BACKUP_INPUT.test(path))) {
        const reason = changed.some(path => path === "package.json" || [policyPath, policySigPath].includes(join(workspace, path)))
          ? "Check the workspace configuration and backup policy."
          : added ? "A selected file was added." : "A selected record changed. Check for other writers.";
        throw new Error(`backup inputs changed while preparing. ${reason}`);
      }
      if (!allowStudioDrift) throw new BackupInputDriftError(assertStableInputs);
    };
    const assertPreparing = (signed?: SignedDigest) => {
      assertInputsCurrent(); assertRetryInputs?.(); output.assertNoAlias(selectedSources);
      assertPolicyCurrent(); withSigner(() => authority.assertCurrent(signed)); logAuthority.assertCurrent(); output.assertOriginal();
    };
    const rootBytes = original.get(merkleCurrentRootPath(workspace))?.bytes;
    const root = rootBytes === undefined ? null : merkleRootRowSchema.parse(JSON.parse(rootBytes.toString("utf8")));
    const packageBytes = original.get(join(workspace, "package.json"))?.bytes;
    let version = "unknown";
    try { const named: unknown = JSON.parse(packageBytes?.toString("utf8") ?? "null").version; if (typeof named === "string") version = named; } catch { /* Preserve packageVersion's unknown fallback. */ }
      const payloadSrc = join(temp, "payload-src"), bundleRoot = join(temp, "amc-backup");
      ensureDir(payloadSrc); ensureDir(join(bundleRoot, "payload")); ensureDir(join(bundleRoot, "keys"));
      for (const [i, path] of files.entries()) {
        if (background && i > 0 && i % 128 === 0) await setImmediate();
        const state = snapshots.get(path) ?? original.get(join(workspace, path));
        if (state === undefined || state === null) throw new Error("backup source disappeared while preparing");
        writeFileAtomic(join(payloadSrc, path), state.bytes, state.mode);
      }
      if (protectedLedger) assertProtectedBackupCopy(payloadSrc, workspaceSelfTrust(workspace), { localSource: true });
      const records = found ?? recordsBeside(payloadSrc, stop)(question(payloadSrc)), { envelope, payloadSha } = await packPayload(temp, passphrase ?? "", background);
      const backupId = `bkp_${randomUUID()}`, seal = original.get(transparencySealSigPath(workspace)), db = snapshots.get(".amc/evidence.sqlite") ?? original.get(join(workspace, ".amc", "evidence.sqlite"));
      const manifest = backupManifestSchema.parse({
      v: 1, backupId, createdTs: Date.now(), workspace: { pathHint: realpathSync(workspace), amcVersion: version, nodeVersion: process.version },
      sourceWorkspaces,
        policy: { opsPolicySha256: policyDigest }, payload: { encryption: envelope, payloadSha256: payloadSha },
        files: files.map(path => { const bytes = (snapshots.get(path) ?? original.get(join(workspace, path)))!.bytes; return { path, sha256: sha256Hex(bytes), bytes: bytes.byteLength }; }),
        integrity: { transparencyRoot: root?.root ?? "", transparencySealSigSha256: sha256Hex(seal?.bytes ?? Buffer.alloc(0)), evidenceDbSha256: db === null || db === undefined ? null : sha256Hex(db.bytes) },
        signing: { algorithm: policySigner.algorithm, auditorFingerprint: policySigner.fingerprint }, ...(chat?.omittedRecordFiles && { omittedRecordFiles: chat.omittedRecordFiles }), recordCheck: { ...await records, unreadable: chat?.unreadable ?? 0 }
      });
      const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2)), digest = sha256Hex(manifestBytes);
      writeFileAtomic(join(bundleRoot, "manifest.json"), manifestBytes, 0o644);
      assertPreparing();
      const beforeSign = AsyncLocalStorage.bind(() => assertPreparing());
      const signed = await withSigner(() => signDigestWithPolicyAsync({ workspace: signing, kind: "BACKUP_MANIFEST", digestHex: digest, expectedSigner: policySigner, beforeSign }));
      assertPreparing(signed);
      const sig = backupManifestSigSchema.parse({ digestSha256: digest, signature: signed.signature, signedTs: signed.signedTs, signer: "auditor", envelope: signed.envelope });
      writeFileAtomic(join(bundleRoot, "manifest.sig"), JSON.stringify(sig, null, 2), 0o644);
      writeFileAtomic(join(bundleRoot, "keys", "auditor.pub"), policySigner.publicKeyPem, 0o644);
      const archive = join(temp, "prepared.amcbackup");
      const checked = await checkBundle(temp, passphrase ?? "", workspace, backupReplacementTrust(workspace), background);
      const archiveBytes = boundedFile(archive, backupLimits.maxCompressedBytes), mode = output.before?.mode ?? (lstatSync(archive).mode & 0o777);
      const publication = { outFile, manifestPath: `${outFile}#manifest.json`, backupId }, archiveSha256 = sha256Hex(archiveBytes);
      if (checked.archiveSha256 !== archiveSha256 || checked.backupId !== backupId) throw new BackupReadError();
      progress.plannedPublication = publication; progress.archiveSha256 = archiveSha256;
      assertPreparing(signed);
      if (!earlier) removeScratch(operator, temp, "backup.create-async-scratch", withOwnScratch);
      const operatorLedger = join(workspace, ".amc", "evidence.sqlite");
      if (realpathSync(operator) === realpathSync(workspace) && original.has(operatorLedger) && !selected.has(".amc/evidence.sqlite")) {
        original.set(operatorLedger, backupFileState(operatorLedger));
      }
      const published = withControlFileLock({ root: lockRoot, name, operation: () => {
        assertPreparing(signed); // All consumed inputs/aliases first; original authority then the last original output CAS.
        try {
          replaceBackup(workspace, outFile, passphrase, output.before !== null, () => {
            checkBackupSources(workspace, files, snapshots, sourceWorkspaces, earlier !== null);
            output.assertOriginal();
            progress.archiveWriteAttempted = true;
            writeFileAtomic(outFile, archiveBytes, mode); progress.archiveWriteReturned = true;
          }, earlier !== null);
          const acknowledged = backupFileState(outFile);
          if (acknowledged === null || acknowledged.mode !== mode || !acknowledged.bytes.equals(archiveBytes)) throw new Error("backup returned archive differs from the exact prepared bytes or mode");
          return acknowledged; // Retain own stable identity only after exact expected bytes/mode validation.
        } catch (cause) {
          if (!progress.archiveWriteAttempted) throw cause;
          throw new BackupArchivePublicationError(publication, archiveSha256, progress.archiveWriteReturned, cause);
        }
      } });
      if (earlier) return { ...publication, beforeUpdate: true, readBack: checked.readBack };
      recordRecoverySample(workspace, "backup", true, checked.readBack.madeTs);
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
      return { ...publication, readBack: checked.readBack };
    } catch (cause) { failed = true; primary = cause; throw cause; }
    finally {
      try { if (!earlier) removeScratch(operator, temp, "backup.create-async-scratch", withOwnScratch); }
      // oxlint-disable-next-line no-unsafe-finally -- A cleanup failure must surface, with any primary failure, instead of reporting success.
      catch (cleanup) { throw new BackupCleanupIncompleteError(Object.freeze({ ...progress }), temp, failed, primary, cleanup); }
    }
  };
  const attempts = retryInputDrift && !earlier ? 4 : 1;
  for (let attemptNumber = 1, stop = new AbortController(); ; attemptNumber++, stop = new AbortController()) {
    try { return await attempt(stop.signal).finally(() => stop.abort()); }
    catch (error) {
      if (!(error instanceof BackupInputDriftError) || attemptNumber >= attempts) throw error;
      // A new snapshot may include later data, but cannot select a new signer, control state, or output predecessor.
      error.assertStableInputs(); assertPolicyCurrent(); authority.assertCurrent(); logAuthority.assertCurrent(); output.assertOriginal();
      assertRetryInputs ??= error.assertStableInputs;
      await delay(100 * attemptNumber);
    }
  }
  } finally {
    closeEarlierCopy(workspace, earlier);
    if (scratch) removeScratch(workspace, scratch, "backup.private-scratch", (_sources, _executor, effect) => effect());
  }
}

function loadBundle(bytes: Buffer): (path: string) => Buffer | undefined {
  const files = readSmallArchive(bytes, "backup bundle", backupLimits);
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

export function verifyBackup(params: VerifyBackupInput): { ok: boolean; errors: string[]; manifest: BackupManifest | null; report: VerifierReportV1 } {
  const checkpointWorkspace = params.checkpointWorkspace && physicalPathWithMissingSuffix(params.checkpointWorkspace);
  const result = inspectBackup(checkpointWorkspace ? { ...params, checkpointWorkspace } : params).verification;
  if (result.ok && result.manifest && checkpointWorkspace) recordRecoverySample(checkpointWorkspace, "backup", true, result.manifest.createdTs);
  return result;
}

export function inspectBackup(params: VerifyBackupInput, purpose: "recovery" | "replacement" = "recovery"): ReturnType<typeof inspectBundle> {
  return inspectBundle(params, purpose, boundedFile(params.backupFile, backupLimits.maxCompressedBytes));
}

/** The signed counts of an earlier copy, read without its password. Null: there is no such copy. When AMC may not read it now, that is an error. */
export function plannedCopyLacks(workspace: string, folder: string, file: string, trust: TrustContext): number | "unknown" | null {
  let bytes: Buffer;
  try { bytes = readContained(folder, file, backupLimits.maxCompressedBytes); } catch (error) {
    if (!(error instanceof Error && "code" in error)) return "unknown"; // Such as a linked file: AMC reads none of those.
    if (error.code === "ENOENT") return null; else throw error;
  }
  const { verification: { ok, manifest } } = inspectBundle({ backupFile: join(folder, file), trust }, "plan", bytes);
  return ok && manifest?.workspace.pathHint === workspace ? copyLacks(manifest) ?? "unknown" : null;
}

function inspectBundle(params: VerifyBackupInput, purpose: "recovery" | "replacement" | "plan", bytes: Buffer) {
  const errors: string[] = [], signatures: IssuerAdmission[] = [], sha256 = sha256Hex(bytes);
  let files: ReturnType<typeof readTarGzipFiles> | null = null, manifest: BackupManifest | null = null;
  const finish = () => {
    const report = buildVerifierReport({ artifact: { kind: "backup", path: resolve(params.backupFile), sha256 },
      context: params.trust, integrityErrors: errors, signatures, anchoring: { status: "not-applicable", detail: null } });
    return { verification: { ok: report.trusted, errors, manifest, report }, files };
  };
  let read: ReturnType<typeof loadBundle>;
  try { read = loadBundle(bytes); } catch (error) {
    if (purpose !== "recovery" && couldNotLook(error)) throw error;
    const damaged = error instanceof Error && /^failed to unpack backup bundle: Z_(?:DATA|BUF)_ERROR$/.test(error.message);
    errors.push(damaged ? "The copy is damaged or incomplete. Try another copy." : `backup bundle extract failed: ${String(error)}`);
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
    if (payloadSha !== manifest.payload.payloadSha256) errors.push("payload sha mismatch");
    if (payloadDigest.toString("utf8").trim() !== payloadSha) errors.push("payload.sha256 file mismatch");
    if (purpose === "plan" || (purpose === "replacement" && verdictExitCode(finish().verification.report) === 1)) return finish();
    const passphrase = params.passphrase ?? backupPassphraseFromEnv();
    if (!passphrase || passphrase.length === 0) {
      errors.push("backup passphrase required for full verification");
      return finish();
    }
    try {
      const decrypted = decryptBackupPayload({ encrypted, passphrase, envelope: manifest.payload.encryption as BackupEncryptionEnvelope });
      files = readTarGzipFiles(decrypted, "backup payload", backupLimits, errors.length === 0);
      errors.push(...verifyDecryptedFiles(files, manifest));
      // Comparing a prior output before replacement needs byte integrity only. Its checkpoint can have advanced.
      if (!errors.length && purpose === "recovery") errors.push(...verifyControlCheckpoints(files, params.checkpointWorkspace));
    } catch (error) {
      if (purpose === "replacement" && error instanceof Error && error.cause !== undefined) throw error; // A wrong password has a code of its own.
      errors.push(`payload decrypt failed: ${String(error)}`);
    }
    return finish();
}

export function printBackup(bundleFile: string): BackupManifest {
  const manifest = loadBundle(boundedFile(bundleFile, backupLimits.maxCompressedBytes))("manifest.json");
  if (!manifest) throw new Error("manifest.json missing from backup bundle");
  return backupManifestSchema.parse(JSON.parse(manifest.toString("utf8")) as unknown);
}

export type RestoreDisposition = "recovered" | "offline-copy" | "inspection" | "unverified";

export async function restoreBackup(params: {
  workspace: string;
  inspectionSource?: string;
  /** Takes the files out into a new folder to read them, also when the copy is older than the rules and holds that count now. */
  readingOnly?: boolean;
  backupFile: string;
  toDir: string;
  force?: boolean;
  passphrase?: string;
  /** Finds the passphrase of the copied folder (withCopiedKeys). Without it only AMC_VAULT_PASSPHRASE opens the keys in the copy. */
  phraseFor?: (stage: string) => Promise<string>;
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
  /** The restored copy's ledger as ledgerIssuanceVerdict reads it (as of the backup's time, operator's monitor pin); not ok makes `backup restore` exit 1. For reading only it also counts the texts that stayed locked. */
  ledger: ReturnType<typeof sealRestore>["ledger"];
  report: VerifierReportV1;
}> {
  const operator = operatorWorkspace(params.workspace);
  assertOwnerMode(operator, "backup restore");
  const target = physicalPathWithMissingSuffix(params.toDir);
  // Its old folder in the signed list only names the copy: in the new folder none of its controls pass their checks.
  const source = params.readingOnly ? printBackup(params.backupFile).workspace.pathHint : params.inspectionSource;
  const inspection = source !== undefined;
  if (inspection && (!source.trim() || params.force || pathExists(target)
    || physicalPathWithMissingSuffix(source) === target)) {
    throw new Error("Offline inspection requires a separate new directory and the original workspace path. Do not use --force.");
  }
  const checkpointWorkspace = inspection ? physicalPathWithMissingSuffix(source) : target;
  const { verification: verify, files } = inspectBackup({
    backupFile: params.backupFile, checkpointWorkspace, passphrase: params.passphrase, pubkeyPath: params.pubkeyPath, trust: params.trust
  }, params.readingOnly ? "replacement" : "recovery");
  const manifest = verify.manifest;
  if (verdictExitCode(verify.report) === 1 || !manifest || !files) throw new Error(`backup verify failed: ${untrustedReasons(verify.report).join("; ")}`);
  if (isWithin(target, realpathSync(operator))) throw new Error("restore operator workspace must not be inside the restore target");
  const existed = pathExists(target);
  if (existed && !params.force) throw new Error(`restore target already exists: ${target}. Give that folder another name first, or replace its records with --force`);

  assertStorageAdmission(target);
  const admit = params.readingOnly ? withOwnScratch : withBackupDeletion; // Files to read only go into a new folder and replace nothing.
  const scratch = makeScratch(operator, "backup.restore-scratch-admit", admit);
  const stage = restoreStage(params.readingOnly ? join(scratch, "copy") : scratch, checkpointWorkspace);
  let published = false, failure: { cause: unknown } | undefined;
  try {
    if (params.readingOnly) mkdirSync(stage, { recursive: true, mode: 0o700 });
    for (const [path, file] of files) writeFileAtomic(join(stage, path), file.bytes, file.mode);
    assertKeysetRestorable(target, stage);
    const check = () => {
      const protectedLedger = protectedLedgerEnabled(target) || protectedLedgerEnabled(stage) || files.has(PROTECTED_LEDGER_MARKER);
      if (protectedLedger) {
        if (!(params.passphrase ?? backupPassphraseFromEnv())?.trim()) throw new Error("protected restore requires a nonempty backup passphrase");
        if (!hasProtectedLedgerMarker(stage)) throw new Error("protected restore refuses an unprotected backup");
        assertProtectedBackupCopy(stage, params.trust, { now: manifest.createdTs });
      }
      const result = sealRestore(stage, target, verify.report, manifest, params.backupFile, params.trust, inspection, params.readingOnly);
      if (protectedLedger && (!result.ledger.ok || result.warnings.some(warning => !isInfo(warning)))) throw new Error(`protected restore verification failed: ${result.warnings.join("; ")}`);
      return result;
    };
    const { warnings, ledger, publishHead, copy, stagedEventHash } = params.readingOnly ? withEphemeralHighWater(scratch, check) : await withCopiedKeys(stage, params.phraseFor, check);
    if (existed && !ledger.ok) throw new Error(ledger.older ? `AMC put nothing back. ${target} is still there, and this computer saw newer records in it than the copy holds. Give that folder another name first, then type the command again. Its evidence history stays in it.` : `Restore stopped before replacing the destination. Its evidence history could not be verified. ${ledger.errors.join(" ")}`);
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
    const replacedTo = admit([operator], "backup.restore-scratch", () => {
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
        payload: { backupId: manifest.backupId, target, stagedEventHash, disposition, ledger: ledger.status, ...(ledger.locked && !ledger.checkedBefore && { notChecked: ledger.locked }) },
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
    if (!published) cleanupScratch(operator, scratch, "backup.restore-scratch", failure, admit);
  }
}

export function backupReplacementTrust(workspace: string): TrustContext {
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
