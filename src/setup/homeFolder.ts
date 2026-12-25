import { lstatSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { checkpointRootInWorkspace } from "../catalog/compiler/activate.js";

/** Resolve before the CLI looks for a vault or an agent in the home directory. */
export function homeFolder(command: string, cwd = process.cwd()): string | null {
  if (!["chat","menu","up","account","status","down"].includes(command) ||
      realpathSync(cwd) !== realpathSync(homedir()) || !checkpointRootInWorkspace(cwd)) return null;
  const create = ["chat","menu","up"].includes(command);
  let available: string | undefined, example: string | undefined;
  for (const name of ["AMC", "AMC-workspace"]) {
    const path = join(cwd, name);
    try {
      const folder = lstatSync(path, {throwIfNoEntry:false});
      if (!folder) { if (create) available ??= path; continue; }
      if (!folder.isDirectory() || (process.getuid && folder.uid !== process.getuid())) continue;
      if (!readdirSync(path).length) { available ??= path; continue; }
      const amc = lstatSync(join(path, ".amc"));
      if (!amc.isDirectory() || amc.uid !== folder.uid) continue;
      const kept = (name: string) => lstatSync(join(path, ".amc", name), {throwIfNoEntry:false});
      if (kept("amc.config.yaml")?.isFile()) return path;
      // The example keeps no settings here, only its own host. Without this, every start of it would look for a new folder.
      if (kept("studio-demo-host")?.isDirectory()) example ??= path;
    } catch { /* Unreadable, linked and unrelated folders stay untouched. */ }
  }
  if (example) return example;
  if (available) {
    if (!lstatSync(available, {throwIfNoEntry:false})) mkdirSync(available, {mode:0o700});
    return available;
  }
  throw new Error(create ? "AMC needs a folder of its own. ~/AMC and ~/AMC-workspace hold other things. Make an empty folder, go there and type: amc"
    : "AMC found no folder here. Type amc first, or go to your project folder.");
}
