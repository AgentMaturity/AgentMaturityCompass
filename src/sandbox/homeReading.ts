/**
 * "Commands do not read the rest of my home folder" on a Mac (`bash.nativeSandbox.homeReading: closed`). On Linux a command
 * never sees it. The profile closes the home folders of this Mac for reading, then opens what a build needs: the folder
 * itself, the home of commands, the person's tools, and the Git folder of a linked copy.
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { refusedByFence, within } from "./writeGrant.js";

const real = (path: string): string | null => { try { return realpathSync(path); } catch { return null; } };
const first = (path: string): string | null => { try { return statSync(path).size > 4_096 ? null : readFileSync(path, "utf8").split("\n")[0]!.trim() || null; } catch { return null; } };
const homeHere = (): string => real(homedir()) ?? homedir();

/** What is closed: every home folder of this Mac, and the person's own when it lies elsewhere. */
export const closedHomes = (): string[] => [...new Set(["/Users", homeHere()])].filter((path, _, all) => !all.some(one => one !== path && within(one, path)));

/**
 * The Git folder that the file `.git` names. A command could write such a file and name a folder of its choice, so the
 * folder has to name this copy too: a linked copy in `gitdir`, a module in `core.worktree`. A command cannot write there.
 * `folder` is a real path, so a `.git` that is a link never equals what `gitdir` names.
 */
function gitOutside(folder: string): string[] {
  const file = join(folder, ".git"), named = /^gitdir: (.+)$/.exec(first(file) ?? "")?.[1], git = named === undefined ? null : real(resolve(folder, named));
  if (git === null || within(folder, git)) return [];
  const back = first(join(git, "gitdir"));
  if (back !== null && real(resolve(git, back)) === file) {
    const shared = first(join(git, "commondir")), whole = shared === null ? null : real(resolve(git, shared));
    // Git keeps linked copies below `worktrees` of the shared folder, and nowhere else.
    return whole !== null && dirname(dirname(git)) === whole ? [whole] : [git];
  }
  let settings = "";
  try { if (statSync(join(git, "config")).size <= 65_536) settings = readFileSync(join(git, "config"), "utf8"); } catch { return []; }
  const work = /^\s*worktree\s*=\s*"?([^"\n]+?)"?\s*$/m.exec(settings)?.[1];
  return work !== undefined && real(resolve(git, work)) === folder ? [git] : [];
}

/** Each entry of PATH itself, never the folder above it: `~/Library/pnpm` would open all letters and messages. */
function toolFolders(path: string): string[] {
  const node = dirname(dirname(process.execPath)), entries = path.split(delimiter).filter(isAbsolute);
  return [...entries, ...(real(join(node, "lib", "node_modules")) === null ? [] : [node])].map(real).filter(one => one !== null);
}

/** What a command may still read below the closed homes. Real paths, never one that holds a home folder. */
export function openInHome({ workspace, writable = [], also = [], path = process.env["PATH"] ?? "" }: {
  readonly workspace: string; readonly writable?: readonly string[]; readonly also?: readonly string[]; readonly path?: string }): string[] {
  const homes = closedHomes();
  return [workspace, ...new Set([...[workspace, ...writable].flatMap(gitOutside), ...also, ...toolFolders(path)])]
    .filter(one => homes.some(home => within(home, one)) && !within(one, homeHere()));
}

/** One line under a command that failed, when a closed home folder may be the reason: the error names it or a folder above. */
export function homeNote(failed: boolean, stderr: string): string {
  if (!failed || !refusedByFence(stderr) || !(closedHomes().some(home => stderr.includes(`${home}/`)) || /(^|[\s'"])\.\.(\/|\b|:)/m.test(stderr))) return stderr;
  return `${stderr}${stderr.endsWith("\n") ? "" : "\n"}amc: commands here read this folder and your tools, and nothing else of your home folder. That may be the reason. An owner can open it: take homeReading out of .amc/tools.yaml, then sign the file: amc tools sign\n`;
}
