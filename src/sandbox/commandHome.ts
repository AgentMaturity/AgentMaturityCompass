/**
 * The home folder of the commands of one workspace. What a build downloads stays there, so the next one is quick. It lies
 * among the caches of the person, not under `~/.amc` and not in the workspace, and nobody else can open it. No program of
 * the person reads it, and AMC's own Git calls do not get it: a `.gitconfig` that a command left there would steer them.
 *
 * Beside the folder lies one small file for each command that runs, with the number of the process of AMC. So a second AMC
 * on this computer sees that a command still runs, and does not empty the folder under it (commandDownloads.ts).
 */
import { randomUUID } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { sha256Hex } from "../utils/hash.js";
import { shellSecretPaths } from "./shellSecretPaths.js";
import { toolHomes, type ToolHomes } from "./toolHomes.js";
import { within } from "./writeGrant.js";

/** Where it lies, also when nothing is there yet. */
export function commandHomePath(workspace: string): string {
  const own = process.env["XDG_CACHE_HOME"], caches = process.platform === "darwin" ? join(homedir(), "Library", "Caches")
    : own !== undefined && isAbsolute(own) ? own : join(homedir(), ".cache");
  return join(realOr(caches), "amc", "commands", sha256Hex(realOr(workspace)).slice(0, 32));
}

const realOr = (path: string): string => { try { return realpathSync(path); } catch { return path; } };

/** A folder of this person, and no link. */
export const isOwnFolder = (path: string): boolean => {
  const found = lstatSync(path, { throwIfNoEntry: false });
  return found !== undefined && found.isDirectory() && (process.getuid === undefined || found.uid === process.getuid());
};

/** What Git leaves out for commands. They may not open `.amc`, and `git add -A` would stop there. Git reads this file by itself. */
export const gitLeavesOut = (home: string): string => join(home, ".config", "git", "ignore");

/** The folder, made when it is not there. Null: a command then gets a new, empty home, as AMC's own calls do. */
function madeHome(workspace: string, closed: readonly string[]): string | null {
  const home = commandHomePath(workspace), folders = [dirname(dirname(home)), dirname(home), home];
  if ([realOr(workspace), ...closed].some(place => within(place, home) || within(home, place))) return null;
  try {
    const isNew = mkdirSync(home, { recursive: true, mode: 0o700 }) !== undefined;
    if (!folders.every(isOwnFolder)) return null;
    chmodSync(home, 0o700); chmodSync(dirname(home), 0o700);
    // Only while no command was here yet: one could leave a link, and AMC would write behind it.
    if (isNew) {
      mkdirSync(dirname(gitLeavesOut(home)), { recursive: true, mode: 0o700 });
      writeFileSync(gitLeavesOut(home), "/.amc/\n", { mode: 0o600, flag: "wx" });
    }
    return home;
  } catch { return null; } // a full or closed drive never stops a command
}

/** Runs one command of the AI, of the person or of the checks with the home that stays and with the tools of the person. */
export async function withCommandHome<T>(workspace: string, readDeny: readonly string[], run: (extra: { readonly home?: string } & ToolHomes) => Promise<T>): Promise<T> {
  const closed = [...shellSecretPaths(), ...readDeny].map(realOr), home = madeHome(workspace, closed), tools = toolHomes(realOr(workspace), closed);
  if (home === null) return run(tools);
  const running = `${home}.${process.pid}.${randomUUID().slice(0, 8)}.running`;
  try { writeFileSync(running, "", { mode: 0o600, flag: "wx" }); } catch { return run(tools); }
  try { return await run({ home, ...tools }); }
  finally { rmSync(running, { force: true }); }
}
