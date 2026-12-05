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

export function withOnlineStateLock<T>(
  workspace: string, kind: keyof typeof directories, id: string, operation: () => Promise<T>
) {
  return withControlFileLockAsync({
    root: ensureContainedDir(workspace, directories[kind]),
    name: kind + "-" + onlineStateId.parse(id),
    operation,
  });
}
