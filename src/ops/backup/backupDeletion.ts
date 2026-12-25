import { isAbsolute } from "node:path";
import { realpathSync } from "node:fs";
import { assertStorageAdmission } from "../../residency/checkEgress.js";
import { withDeletionGate } from "../../residency/deletionGate.js";
import { holdVerdict } from "../../residency/legalHoldRegistry.js";
import { workspacePathForKeys } from "../../keys/keyRevocations.js";
import { workspaceIdFromDirectory } from "../../workspaces/workspaceId.js";

/** The real place, unless the keys were made for the name that a link gives: then the link stays the path in use. */
export function realWorkspace(workspace: string): string {
  const given = workspacePathForKeys(workspace), real = realpathSync(given);
  return workspaceIdFromDirectory(real) === workspaceIdFromDirectory(given) ? real : given;
}

export function withBackupDeletion<T>(sources: readonly string[] | null, executor: string, effect: () => T & (T extends PromiseLike<unknown> ? never : unknown)): T {
  if (!sources?.length || sources.some(workspace => !isAbsolute(workspace))) {
    throw new Error("backup deletion refused: unknown source workspace is treated as held");
  }
  const roots = [...new Set(sources.map(realWorkspace))].sort();
  const targets = roots.flatMap(workspace => [ { workspace, kind: "evidence-payloads" as const }, { workspace, kind: "blobs" as const } ]);
  return targets.reduceRight<() => T>((next, { workspace, kind }) => () => {
    assertStorageAdmission(workspace);
    return withDeletionGate({ workspace, executor, target: { kind } }, next as () => T & (T extends PromiseLike<unknown> ? never : unknown));
  }, effect)();
}

/**
 * For the working files that AMC writes and clears away itself while it makes a copy, or takes files out of one to read them.
 * A legal hold keeps records from being deleted, and neither of the two deletes any, so a hold that AMC can read does not stop
 * them. A list of holds that AMC cannot read does. Restoring, and replacing an older copy, go through withBackupDeletion.
 */
export const withOwnScratch: typeof withBackupDeletion = (sources, executor, effect) => {
  if (sources?.length && sources.every(workspace => holdVerdict({ workspace }).verdict === "held")) {
    for (const workspace of sources) assertStorageAdmission(workspace);
    return effect();
  }
  return withBackupDeletion(sources, executor, effect);
};
