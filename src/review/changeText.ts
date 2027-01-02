/**
 * Where the change comes from that `amc review` looks at: Git, a file, or a pipe. Git runs inside AMC's fence
 * (src/toolhub/fencedGit.ts), because the settings of a folder can start programs of their own.
 */
import { readFileSync, statSync } from "node:fs";
import { gitIn, GitRefused, NO_FENCE, type Git, type GitAnswer } from "../toolhub/fencedGit.js";
import type { SandboxBackend } from "../sandbox/sandboxTypes.js";
import { BRANCH_UNKNOWN, FILE_MISSING, GIT_FAILED, NO_COMMON_START, NO_FENCE_HERE, NOT_GIT, ReviewRefusal, TOO_LARGE_FILE } from "./reviewWords.js";

export const MAX_CHANGE_BYTES = 4 * 1024 * 1024;
const NAMES = 500;
/** The fence hides the person's own list of ignored files, and these stand on it almost everywhere. */
const OF_THE_COMPUTER = /(?:^|\/)(?:\.DS_Store|Thumbs\.db|desktop\.ini)$/;
/** AMC's own folder is closed inside the fence. When Git keeps it, Git says there that every file is gone, which is not so. */
export const ofAmc = (name: string): boolean => name.startsWith(".amc/");
/** Every word that a setting of the folder or of the person could change is said here again. */
const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--submodule=short", "--relative", "--unified=3", "--src-prefix=a/", "--dst-prefix=b/", "-M"];

export interface ChangeText {
  readonly text: string;
  /** New files that Git does not know yet, so they are not in the text. */
  readonly unknown: readonly string[];
  /** One of these alone is longer than the fence lets through. It is not in the text. */
  readonly tooLarge: readonly string[];
  /** The change goes on after `text`: it was longer than asked for. */
  readonly more: boolean;
}

export function changeFromFile(name: string): ChangeText {
  let text: string;
  try {
    const { size } = statSync(name);
    if (size > MAX_CHANGE_BYTES) throw new ReviewRefusal(TOO_LARGE_FILE);
    text = readFileSync(name, "utf8");
  } catch (error) {
    if (error instanceof ReviewRefusal) throw error;
    throw new ReviewRefusal(FILE_MISSING(name));
  }
  return changeFromPipe(text);
}

export function changeFromPipe(text: string): ChangeText {
  if (Buffer.byteLength(text) > MAX_CHANGE_BYTES) throw new ReviewRefusal(TOO_LARGE_FILE);
  return { text, unknown: [], tooLarge: [], more: false };
}

/** `M path` or `R100 old new`, each word closed by a zero. A list that was cut loses its last entry. */
function names(text: string): string[][] {
  const words = text.split("\0").slice(0, -1), files: string[][] = [];
  for (let at = 0; at < words.length;) {
    const count = /^[RC]/.test(words[at]!) ? 2 : 1;
    files.push(words.slice(at + 1, at + 1 + count));
    at += 1 + count;
  }
  return files;
}

export interface GitChange {
  /** Compare with the place where this branch left the named one, and not with the last commit. */
  readonly against?: string | undefined;
  readonly paths?: readonly string[];
  /** Enough characters: nobody needs more of the text than this. */
  readonly enough: number;
  /** AMC's own folder above this one: it stays closed as the one in this folder does. */
  readonly readDeny?: readonly string[];
  /** For tests. */
  readonly backend?: SandboxBackend;
}

/** The open changes of the folder, or everything since `against`. Read only. */
export async function changeFromGit(folder: string, wanted: GitChange): Promise<ChangeText> {
  let started: Git | undefined;
  const ask = async (...args: readonly string[]): Promise<GitAnswer> => {
    try { return await (started ??= await gitIn(folder, { ...(wanted.readDeny && { readDeny: wanted.readDeny }), ...(wanted.backend && { backend: wanted.backend }) }))(...args); } catch (error) {
      if (error instanceof GitRefused) throw new ReviewRefusal(error.message === NO_FENCE ? NO_FENCE_HERE : error.message);
      throw error;
    }
  };
  const git = async (...args: readonly string[]): Promise<GitAnswer> => {
    const answer = await ask(...args);
    if (answer.code !== 0) throw new ReviewRefusal(GIT_FAILED);
    return answer;
  };
  const inside = await ask("rev-parse", "--is-inside-work-tree");
  if (inside.code !== 0 || inside.text.trim() !== "true") throw new ReviewRefusal(NOT_GIT);
  const commit = async (name: string): Promise<string | null> => {
    const found = await ask("rev-parse", "--verify", "-q", "--end-of-options", `${name}^{commit}`);
    return found.code === 0 ? found.text.trim() : null;
  };
  const head = await commit("HEAD");
  // Before the first commit everything is compared with a tree that holds nothing.
  let base = head ?? (await git("hash-object", "-t", "tree", "/dev/null")).text.trim();
  if (wanted.against !== undefined) {
    const other = await commit(wanted.against);
    if (other === null) throw new ReviewRefusal(BRANCH_UNKNOWN(wanted.against));
    const common = head === null ? null : await ask("merge-base", other, head);
    if (common === null || common.code !== 0) throw new ReviewRefusal(NO_COMMON_START(wanted.against));
    base = common.text.trim();
  }
  const only = wanted.paths?.length ? ["--", ...wanted.paths] : [];
  const unknown = (await git("ls-files", "-z", "--others", "--exclude-standard", ...only)).text.split("\0").slice(0, -1).filter(name => !ofAmc(name) && !OF_THE_COMPUTER.test(name));
  const whole = await git(...DIFF, base, ...only);
  if (!whole.cut) return { text: whole.text, unknown, tooLarge: [], more: false };
  const list = await git(...DIFF, "--name-status", "-z", base, ...only), files = names(list.text).filter(file => !ofAmc(file.at(-1)!)), tooLarge: string[] = [];
  let text = "";
  for (const file of files) {
    if (text.length > wanted.enough || files.length > NAMES || list.cut) return { text, unknown, tooLarge, more: true };
    const part = await git(...DIFF, base, "--", ...file);
    if (part.cut) tooLarge.push(file.at(-1)!); else text += part.text;
  }
  return { text, unknown, tooLarge, more: false };
}
