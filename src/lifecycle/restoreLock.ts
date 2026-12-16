import { lstatSync } from "node:fs";
import { join } from "node:path";
import { ensureContainedDir } from "../utils/containedFs.js";
import { withControlFileLock } from "./controlFileLock.js";

// Outside .amc so the writer fence stays in place through the folder swap.
const name = "amc-restore";
const lock = "." + name + ".lock", directory = "." + name + "-locks";

export function assertNoRestore(workspace: string): void {
  if (lstatSync(join(workspace, lock), { throwIfNoEntry: false })) {
    throw new Error("A restore owns this folder. Wait for it to finish before opening another writer.");
  }
}

export function withRestoreLock<T>(workspace: string, stage: string, operation: () => T): T {
  for (const entry of [lock, directory]) {
    if (lstatSync(join(stage, entry), { throwIfNoEntry: false })) throw new Error("The backup includes reserved restore files.");
  }
  ensureContainedDir(workspace, directory);
  return withControlFileLock({ root: workspace, name, operation });
}
