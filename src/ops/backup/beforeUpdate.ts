import { AsyncLocalStorage } from "node:async_hooks";
import { closeSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { assertPolicySignerCurrent, describePolicySigner } from "../../crypto/signing/signer.js";
import { withEphemeralHighWater } from "../../keys/highWater.js";
import { assertKeysetComplete, keysetDeclared } from "../../keys/keyset.js";
import { assertNoParentRestore, assertNoRestore } from "../../lifecycle/restoreLock.js";
import { assertOwnerMode } from "../../mode/mode.js";
import { holdVerdict } from "../../residency/legalHoldRegistry.js";
import { assertStorageAdmission, checkStorageForCopy } from "../../residency/checkEgress.js";
import { probeUpdate } from "../../setup/updateProbe.js";
import { trustConfigPath, trustConfigSigPath } from "../../trust/trustConfig.js";
import { containedExists, readContainedOrNull, readContainedStream, writeContained } from "../../utils/containedFs.js";
import { isWithin, physicalPathWithMissingSuffix } from "../../utils/pathSafety.js";
import { vaultPassphraseFromEnv } from "../../vault/passphraseFile.js";
import { lockVault, unlockVault } from "../../vault/vault.js";
import { readVerifiedOpsPolicy } from "../policy.js";
import { collectFiles } from "./backupInputs.js";
import { restoreStage } from "./restoreCommit.js";
import { withoutSqliteSidecars } from "./sqliteSnapshot.js";

const store = ".amc/evidence.sqlite";
const busy = "AMC is updating or using this folder. Wait for setup and other work to finish, then try again.";

function available(workspace: string): void {
  assertNoRestore(workspace);
  assertNoParentRestore(realpathSync.native(workspace));
  if (readdirSync(workspace).some(name => /^\.amc-(?:open|setup-writer-[\da-f-]+)\.lock$/.test(name))) throw new Error(busy);
}

/** Keep the normal denial record when the source is known to be current without opening a writable store. */
export function admitBackupSource(workspace: string): void {
  try { checkStorageForCopy(workspace); }
  catch (failure) {
    const state = probeUpdate(workspace, true, undefined, () => { throw new Error(busy); });
    if (state.store === "current" && !state.notice && keysetDeclared(workspace)) assertStorageAdmission(workspace);
    throw failure;
  }
}

export function previewBackup(workspace: string): string[] {
  assertOwnerMode(workspace, "backup create");
  checkStorageForCopy(workspace);
  available(workspace);
  const { includePaths, excludePaths } = readVerifiedOpsPolicy(workspace).policy.opsPolicy.backups;
  return withoutSqliteSidecars(collectFiles(workspace, includePaths, excludePaths));
}

/** The source of a copy made before an update stays closed, including SQLite's shared memory. */
function stamp(workspace: string, name: string): string {
  const stat = lstatSync(join(workspace, name), { bigint: true, throwIfNoEntry: false });
  return stat ? [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":") : "";
}

export interface EarlierCopy {
  readonly signer: string;
  readonly withSigner?: <T>(work: () => T) => T;
  readonly sqlite: (name: string) => string;
  readonly needsLedger: boolean;
  readonly assertCurrent: () => void;
}

/** Stream from a checked descriptor. Do not open the source by name again. */
function duplicate(workspace: string, name: string, destination: string): void {
  readContainedStream(workspace, name, (fd, file) => {
    const buffer = Buffer.allocUnsafe(256 * 1024);
    const target = openSync(destination, "wx", 0o600);
    try {
      for (let left = file.size; left > 0;) {
        const count = readSync(fd, buffer, 0, Math.min(left, buffer.length), null);
        if (!count) throw new Error(busy);
        writeFileSync(target, buffer.subarray(0, count));
        left -= count;
      }
    } finally { closeSync(target); }
  });
}

/** SQLite can create sidecars even on a read-only connection. Inspect the file and committed WAL in private. */
export function prepareEarlierCopy(workspace: string, outFile: string, privateFolder: () => string, phrase?: string): EarlierCopy | null {
  available(workspace);
  const watched = new Map<string, string>();
  const remember = (name: string) => {
    if (!watched.has(name)) watched.set(name, stamp(workspace, name));
  };
  const check = () => {
    available(workspace);
    for (const [name, value] of watched) if (stamp(workspace, name) !== value) throw new Error(busy);
  };
  const databases = new Map<string, string>();
  const sqlite = (name: string): string => {
    const existing = databases.get(name);
    if (existing) return existing;
    const file = join(privateFolder(), "database-" + databases.size);
    for (const suffix of ["", "-wal", "-journal"]) remember(name + suffix);
    containedExists(workspace, name + "-shm");
    if (readContainedStream(workspace, name + "-journal", (_, info) => info.size)) throw new Error(busy);
    duplicate(workspace, name, file);
    duplicate(workspace, name + "-wal", file + "-wal");
    databases.set(name, file);
    return file;
  };
  containedExists(workspace, store);
  for (const suffix of ["", "-wal", "-journal"]) remember(store + suffix);
  const { store: state, notice } = probeUpdate(workspace, true, undefined, () => sqlite(store));
  if (state === "unknown") throw new Error("AMC cannot read the records. Stop work in this folder and check the records before copying.");
  const legacy = !keysetDeclared(workspace);
  if (!notice && state !== "earlier" && !legacy) return null;
  const needsLedger = state !== "missing";
  check();
  if (isWithin(realpathSync.native(workspace), physicalPathWithMissingSuffix(outFile)) || lstatSync(outFile, { throwIfNoEntry: false })) {
    throw new Error("Choose a new file outside this folder with --out, for example --out ../before-update.amcbackup.");
  }
  if (holdVerdict({ workspace }).verdict === "unknown") throw new Error("AMC cannot read the list of holds. Check Do not delete before copying.");
  const source = describePolicySigner(workspace, "BACKUP_MANIFEST");
  const assertCurrent = () => {
    check();
    assertPolicySignerCurrent(workspace, source);
    if (legacy && assertKeysetComplete(workspace) !== null) throw new Error(busy);
  };
  assertCurrent();
  if (!legacy || source.mode !== "VAULT") return { signer: workspace, sqlite, needsLedger, assertCurrent };

  // Opening a version 1 vault publishes purpose keys. Open only a private duplicate and keep the original signer pinned.
  const scratch = privateFolder();
  const signer = restoreStage(join(scratch, "signer"), workspace);
  mkdirSync(signer, { recursive: true, mode: 0o700 });
  for (const name of [".amc/vault.amcvault", ".amc/amc.config.yaml", ".amc/mode.json", ".amc/keys/revocations.signed.json",
    relative(workspace, trustConfigPath(workspace)), relative(workspace, trustConfigSigPath(workspace)),
    ...["monitor", "auditor", "lease", "session"].flatMap(role => [`.amc/keys/${role}_ed25519.pub`, `.amc/keys/${role}_history.json`])]) {
    const path = name.replaceAll("\\", "/");
    remember(path);
    const bytes = readContainedOrNull(workspace, path, 16 * 1024 * 1024);
    if (bytes !== null) writeContained(signer, path, bytes, 0o600);
  }
  check();
  // Keep the duplicate's generation marks private across asynchronous signing. Source checks use the real marks.
  const withSigner = withEphemeralHighWater(scratch, () => {
    unlockVault(signer, phrase ?? vaultPassphraseFromEnv() ?? undefined);
    try {
      assertPolicySignerCurrent(signer, source);
      return AsyncLocalStorage.snapshot();
    } catch (error) {
      lockVault(signer);
      throw error;
    }
  });
  return { signer, withSigner, sqlite, needsLedger, assertCurrent };
}

export function privateCopyRoot(workspace: string): string {
  const root = realpathSync.native(tmpdir());
  if (isWithin(realpathSync.native(workspace), root)) throw new Error("Choose a temporary folder outside this workspace, then try again.");
  return root;
}

export function closeEarlierCopy(workspace: string, earlier: EarlierCopy | null): void {
  if (earlier && earlier.signer !== workspace) lockVault(earlier.signer);
}
