import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { physicalPathWithMissingSuffix } from "../utils/pathSafety.js";
import { ensureContainedDir } from "../utils/containedFs.js";
import { ensureDir } from "../utils/fs.js";
import { acquireControlFileLock, withControlFileLock } from "./controlFileLock.js";

// Both locks live outside .amc so neither can be moved by the folder swap.
const name = "amc-restore";
const lock = "." + name + ".lock", directory = "." + name + "-locks";
const opening = "amc-open";

export function assertNoRestore(workspace: string): void {
  if (lstatSync(join(workspace, lock), { throwIfNoEntry: false })) {
    throw new Error("A restore owns this folder. Wait for it to finish before opening another writer.");
  }
}

export function assertNoParentRestore(root: string): void {
  for (let parent = dirname(root); ; parent = dirname(parent)) {
    assertNoRestore(parent);
    if (dirname(parent) === parent) return;
  }
}

// An async setup may pause after its first write. A PostgreSQL writer also uses
// local blobs and signed heads. Hold one lease per writer until its work ends.
const pgPrefix = "amc-pg-writer-", setupPrefix = "amc-setup-writer-";
const leasePrefix = (file: string) => [pgPrefix, setupPrefix].find(prefix => file.startsWith("." + prefix));

function acquireWriterLease(workspace: string, prefix: typeof pgPrefix | typeof setupPrefix): () => void {
  return withWriterAdmission(workspace, () => acquireControlFileLock({
    root: realpathSync.native(workspace), name: prefix + randomUUID(), queueInRoot: true
  }));
}

export const acquirePostgresWriter = (workspace: string) => acquireWriterLease(workspace, pgPrefix);
export const acquireWorkspaceSetup = (workspace: string) => acquireWriterLease(workspace, setupPrefix);

function assertWritersOffline(workspace: string): void {
  for (const file of readdirSync(workspace)) {
    const prefix = leasePrefix(file);
    if (!prefix || !/^[a-f0-9-]{36}\.lock$/.test(file.slice(1 + prefix.length))) continue;
    // A stale owner is recoverable only through the same identity-checked lock machinery.
    try {
      withControlFileLock({ root: workspace, name: file.slice(1, -5), queueInRoot: true, timeoutMs: 0, operation: () => undefined });
    } catch (cause) {
      throw new Error(prefix === pgPrefix ? "A Postgres session is still open. Stop its writers before restoring."
        : "Workspace setup is still running. Wait for setup to finish before restoring.", { cause });
    }
  }
}

export function isWorkspaceControlFile(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === lock || lower === "." + opening + ".lock" || !!leasePrefix(lower);
}

function withOpeningLock<T>(root: string, operation: () => T): T {
  return withControlFileLock({ root, name: opening, operation, queueInRoot: true });
}

// The public session factory can open a Ledger or JSONL writer synchronously inside this gate.
const admitting = new Set<string>();

/** Hold only until the live database handle or single-writer lock is visible to a restore. */
export function withWriterAdmission<T>(workspace: string, operation: () => T): T {
  assertNoRestore(workspace);
  if (!lstatSync(workspace, { throwIfNoEntry: false })) assertNoParentRestore(physicalPathWithMissingSuffix(workspace));
  ensureDir(workspace);
  const root = realpathSync.native(workspace);
  if (admitting.has(root)) return operation();
  return withOpeningLock(root, () => {
    assertNoRestore(root);
    assertNoParentRestore(root);
    if (realpathSync.native(workspace) !== root) throw new Error("The workspace changed during writer startup.");
    admitting.add(root);
    try { return operation(); }
    finally { admitting.delete(root); }
  });
}

export function withRestoreLock<T>(workspace: string, stage: string, operation: () => T): T {
  for (const entry of [lock, directory, "." + opening + ".lock"]) {
    if (lstatSync(join(stage, entry), { throwIfNoEntry: false })) throw new Error("The backup includes reserved restore files.");
  }
  if (readdirSync(stage).some(entry => isWorkspaceControlFile(entry) || entry.toLowerCase().startsWith("." + opening + ".")))
    throw new Error("The backup includes reserved writer files.");
  ensureContainedDir(workspace, directory);
  return withControlFileLock({ root: workspace, name, operation: () => withOpeningLock(workspace, () => {
    assertNoParentRestore(realpathSync.native(workspace));
    assertWritersOffline(workspace);
    return operation();
  }) });
}
