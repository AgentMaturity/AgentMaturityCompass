import { readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import { ensureContainedDir } from "../utils/containedFs.js";

export const onlineStateId = z.string().regex(/^[0-9a-f]{64}$/);
const directories = {
  job: ".amc/eval/online",
  schedule: ".amc/eval/online-schedules",
};

export function onlineStatePath(kind: keyof typeof directories, id: string): string {
  return directories[kind] + "/" + onlineStateId.parse(id) + ".json";
}

/** The ids of all saved states of one kind. None when nothing was saved yet. */
export function onlineStateIds(workspace: string, kind: keyof typeof directories): string[] {
  try {
    return readdirSync(join(workspace, directories[kind])).map(name => name.replace(/\.json$/, "")).filter(id => onlineStateId.safeParse(id).success).sort();
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
}

export function withOnlineStateLock<T>(
  workspace: string, kind: keyof typeof directories, id: string, operation: () => Promise<T>
) {
  return withControlFileLockAsync({
    root: ensureContainedDir(workspace, directories[kind]),
    name: kind + "-" + onlineStateId.parse(id),
    operation,
  });
}
