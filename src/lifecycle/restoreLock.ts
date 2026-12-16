import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { ensureContainedDir } from "../utils/containedFs.js";
import { ensureDir } from "../utils/fs.js";
import { withControlFileLock } from "./controlFileLock.js";

// Both locks live outside .amc so neither can be moved by the folder swap.
const name = "amc-restore";
const lock = "." + name + ".lock", directory = "." + name + "-locks";
const opening = "amc-open";

export function assertNoRestore(workspace: string): void {
  if (lstatSync(join(workspace, lock), { throwIfNoEntry: false })) {
    throw new Error("A restore owns this folder. Wait for it to finish before opening another writer.");
  }
}

function withOpeningLock<T>(root: string, operation: () => T): T {
  return withControlFileLock({ root, name: opening, operation, queueInRoot: true });
}

// The public session factory can open a Ledger or JSONL writer synchronously inside this gate.
const admitting = new Set<string>();

/** Hold only until the live database handle or single-writer lock is visible to a restore. */
export function withWriterAdmission<T>(workspace: string, operation: () => T): T {
  assertNoRestore(workspace);
  ensureDir(workspace);
  const root = realpathSync.native(workspace);
  if (admitting.has(root)) return operation();
  return withOpeningLock(root, () => {
    assertNoRestore(root);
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
  if (readdirSync(stage).some(entry => entry.toLowerCase().startsWith("." + opening + ".")))
    throw new Error("The backup includes reserved writer files.");
  ensureContainedDir(workspace, directory);
  return withControlFileLock({ root: workspace, name, operation: () => withOpeningLock(workspace, operation) });
}
