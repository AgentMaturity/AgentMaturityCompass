import { isAbsolute } from "node:path";
import { realpathSync } from "node:fs";
import { assertStorageAdmission } from "../../residency/checkEgress.js";
import { withDeletionGate } from "../../residency/deletionGate.js";

export function withBackupDeletion<T>(sources: readonly string[] | null, executor: string, effect: () => T & (T extends PromiseLike<unknown> ? never : unknown)): T {
  if (!sources?.length || sources.some(workspace => !isAbsolute(workspace))) {
    throw new Error("backup deletion refused: unknown source workspace is treated as held");
  }
  const roots = [...new Set(sources.map(workspace => realpathSync(workspace)))].sort();
  const targets = roots.flatMap(workspace => (["evidence-payloads", "blobs", "guard-events"] as const).map(kind => ({ workspace, kind })));
  return targets.reduceRight<() => T>((next, { workspace, kind }) => () => {
    assertStorageAdmission(workspace);
    return withDeletionGate({ workspace, executor, target: { kind } }, next as () => T & (T extends PromiseLike<unknown> ? never : unknown));
  }, effect)();
}
