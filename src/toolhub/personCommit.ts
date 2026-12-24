/**
 * "Commit my change": a person picks files, writes the words, and Git makes one commit of exactly these files. Git runs in
 * AMC's fence and may write only in this folder. Checks of the project (hooks) are not started, and a key for signing is
 * not touched: AMC says so and gives the command to copy. The one call outside the fence reads the name, the address and
 * the wish to sign from the person's own Git settings, because the fence has a home folder of its own.
 */
import { execFile } from "node:child_process";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { SandboxBackend } from "../sandbox/sandboxTypes.js";
import type { ChangedFile } from "../session/sessionRewindChanges.js";
import { sha256Hex } from "../utils/hash.js";
import { isClosedPath } from "./closedPaths.js";
import { GitRefused, NO_GIT, runGit, SHOWN_ANYWAY } from "./fencedGit.js";
import { openGitChanges } from "./gitChanges.js";

export const NO_COMMIT = "No commit was made.";
export const LONGEST_MESSAGE = 10_000;
const MOST_FILES = 300;
/** A commit writes; Git's own cleaning up must not go on behind it. */
const WRITES = ["-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "commit.gpgSign=false"];
const KEYS = "^(user\\.name|user\\.email|commit\\.gpgsign|core\\.hookspath)$";
const COMMIT_HOOKS = /^(pre-commit|prepare-commit-msg|commit-msg|post-commit)$/;

export interface PersonName { readonly name: string; readonly address: string }
type Problem = "NO_NAME" | "SIGNS" | "BUSY" | "ABOVE";
export const COMMIT_PROBLEMS: Readonly<Record<Problem, string>> = {
  NO_NAME: "Git does not know your name yet. Copy these two commands, put in your name and your address, and run them in your terminal.",
  SIGNS: "Your commits are signed with your own key. AMC does not touch that key. Copy the command and run it in your terminal.",
  BUSY: "This Git folder is in the middle of a merge or another step. Finish that in your terminal first.",
  ABOVE: "The Git folder begins above this folder, and AMC writes only in this one. Copy the command and run it in your terminal."
};
export const NAME_COMMANDS = ['git config --global user.name "Your Name"', 'git config --global user.email "you@example.com"'];
export const HOOKS_WAIT = "This project runs its own checks before a commit. AMC does not start them. To run them, copy the command.";
export const CLOSED = "This file usually holds keys. Take it out of the list.";
/** Beside its name in the list. */
export const STAYS_OUT = "This file usually holds keys, so it stays out.";
export const NO_CLAIM = "This line may say that an AI helped. It may not say that a person checked the change.";
const CLAIM = /\b(?:reviewed|checked|approved|tested|verified|acked|signed[\s_-]*off)[\s_-]*by\b/iu;
/** Would this line say that a person checked the change? */
export const claimsACheck = (line: string): boolean => CLAIM.test(line.normalize("NFKC").replace(/[\p{Cf}\p{Mn}]/gu, ""));

export interface CommitFile { readonly path: string; readonly kind: ChangedFile["kind"]; /** Stands for this state of the file. A commit names it. */ readonly mark: string; readonly closed: boolean }
export interface CommitList {
  readonly files: readonly CommitFile[];
  readonly more: boolean;
  readonly who: PersonName | null;
  /** The project has checks of its own that AMC will not start. */
  readonly hooks: boolean;
  readonly problem: Problem | null;
}
export interface CommitOptions {
  readonly backend?: SandboxBackend;
}

/** `key\nvalue\0`; a key without a value means yes. The last one counts. */
function valuesOf(text: string): Map<string, string> {
  return new Map(text.split("\0").filter(Boolean).map((one) => {
    const at = one.indexOf("\n");
    return at < 0 ? [one.toLowerCase(), "true"] : [one.slice(0, at).toLowerCase(), one.slice(at + 1)];
  }));
}

/** The person's own Git settings, four of them. Fixed arguments, started in the home folder, and nothing of Git's words goes on. */
export function ownGitSettings(workspace: string, env: NodeJS.ProcessEnv = process.env): Promise<ReadonlyMap<string, string>> {
  const inside = (place: string): boolean => { const way = relative(workspace, resolve(place)); return way === "" || (!way.startsWith("..") && !isAbsolute(way)); };
  const PATH = (env.PATH ?? "").split(":").filter((place) => isAbsolute(place) && !inside(place)).join(":");
  const { HOME = homedir(), XDG_CONFIG_HOME } = env;
  return new Promise((done) => {
    execFile("git", ["config", "--global", "--includes", "-z", "--get-regexp", KEYS], { cwd: HOME, timeout: 10_000, maxBuffer: 64 * 1024,
      env: { PATH, HOME, GIT_TERMINAL_PROMPT: "0", ...(XDG_CONFIG_HOME === undefined ? {} : { XDG_CONFIG_HOME }) } },
    (error, stdout) => { done(error ? new Map() : valuesOf(stdout)); });
  });
}

const yes = (value: string | undefined): boolean => value !== undefined && !/^(?:false|no|off|0+|)$/i.test(value.trim());
const oneLine = (value: string | undefined): string => (value ?? "").replace(/[\p{Cc}<>]/gu, "").trim().slice(0, 200);

function hooksIn(workspace: string, ...places: readonly (string | undefined)[]): boolean {
  return places.some((place) => {
    if (place === undefined) return false;
    const folder = resolve(workspace, place.replace(/^~(?=\/|$)/, homedir()));
    try { return readdirSync(folder).some((name) => COMMIT_HOOKS.test(name)); } catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
  });
}

/** A file without lines to show, such as a picture, is told apart by its size and its time. */
function markOf(workspace: string, { path, kind, text, added, removed, why }: ChangedFile): string {
  const now = lstatSync(join(workspace, path), { throwIfNoEntry: false });
  return sha256Hex(JSON.stringify([path, kind, text, added, removed, why, now?.size, now?.mtimeMs, now?.mode])).slice(0, 32);
}

/** What a commit could hold now, who it would name, and what stands in its way. It changes nothing. */
export async function commitList(folder: string, { backend }: CommitOptions = {}): Promise<CommitList> {
  const workspace = realpathSync(folder), git = (...args: readonly string[]) => runGit(workspace, args, backend === undefined ? {} : { backend });
  const { files, more } = await openGitChanges(workspace, { lines: 5_000, ...(backend && { backend }) });
  const place = await git("rev-parse", "--git-dir", "--show-prefix"), here = place.text.split("\n")[0] === ".git";
  const mine = valuesOf((await git("config", "--local", "--includes", "-z", "--get-regexp", KEYS)).text), own = await ownGitSettings(workspace);
  const name = oneLine(mine.get("user.name")) || oneLine(own.get("user.name")), address = oneLine(mine.get("user.email")) || oneLine(own.get("user.email"));
  const inside = (what: string): boolean => existsSync(join(workspace, ".git", what));
  const problem: Problem | null = !here ? "ABOVE" : ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"].some(inside) ? "BUSY"
    : name === "" || address === "" ? "NO_NAME" : yes(mine.get("commit.gpgsign") ?? own.get("commit.gpgsign")) ? "SIGNS" : null;
  const chosen = mine.get("core.hookspath") ?? own.get("core.hookspath");
  return { files: files.slice(0, MOST_FILES).map((file) => ({ path: file.path, kind: file.kind, mark: markOf(workspace, file), closed: isClosedPath(file.path) })),
    more: more || files.length > MOST_FILES, who: name === "" || address === "" ? null : { name, address }, hooks: hooksIn(workspace, chosen ?? ".git/hooks"), problem };
}

/** The words of the commit as Git gets them: the first line, the rest, and AMC's lines at the end. */
export function commitWords(message: string, { line = "", record }: { readonly line?: string; readonly record?: string | undefined } = {}): readonly string[] {
  if (line !== "" && claimsACheck(line)) throw new GitRefused(`${NO_CLAIM} ${NO_COMMIT}`);
  // eslint-disable-next-line no-control-regex -- a message holds lines and tabs, and no other control character
  const [first = "", ...rest] = message.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim().split("\n");
  if (first.trim() === "") throw new GitRefused(`Write what you changed. ${NO_COMMIT}`);
  if (message.length > LONGEST_MESSAGE) throw new GitRefused(`These words are too long for a commit. ${NO_COMMIT}`);
  const end = [line.trim(), record === undefined ? "" : `AMC-Record: ${record}`].filter(Boolean).join("\n");
  return [first.trim(), rest.join("\n").trim(), end].filter(Boolean);
}

export interface CommitChoice { readonly files: readonly { readonly path: string; readonly mark: string }[]; readonly words: readonly string[] }

/** Looks at everything again, then makes the commit. `list` comes from the same moment. */
export function assertCanCommit(list: CommitList, { files }: CommitChoice): asserts list is CommitList & { readonly who: PersonName } {
  if (files.length === 0) throw new GitRefused(`Choose at least one file. ${NO_COMMIT}`);
  if (list.problem !== null) throw new GitRefused(`${COMMIT_PROBLEMS[list.problem]} ${NO_COMMIT}`);
  for (const { path, mark } of files) {
    const now = list.files.find((file) => file.path === path);
    if (now?.closed) throw new GitRefused(`${path}: ${CLOSED} ${NO_COMMIT}`);
    if (now?.mark !== mark) throw new GitRefused(`${path} changed while you were reading. Open the list again. ${NO_COMMIT}`);
  }
}

/** Makes the commit and gives back its number. What was added before and is not chosen stays as it was. */
export async function makeCommit(folder: string, list: CommitList, choice: CommitChoice, { backend }: CommitOptions = {}): Promise<string> {
  assertCanCommit(list, choice);
  const workspace = realpathSync(folder), git = (...args: readonly string[]) => runGit(workspace, [...WRITES, ...args], { write: true, ...(backend && { backend }) });
  const paths = choice.files.map(({ path }) => path);
  const fresh = (await git("ls-files", "-z", "--others", "--exclude-standard", "--", ...paths)).text.split("\0").filter(Boolean);
  // Git refuses a commit that names a file it has never seen.
  const seen = fresh.length === 0 || (await git("add", "--intent-to-add", "--", ...fresh)).code === 0;
  const done = seen ? await git("-c", `user.name=${list.who.name}`, "-c", `user.email=${list.who.address}`,
    "commit", "--quiet", "--no-verify", "--no-gpg-sign", ...choice.words.flatMap((part) => ["-m", part]), "--", ...paths).catch(() => null) : null;
  if (done?.code !== 0) {
    if (fresh.length > 0) await git("reset", "--quiet", "--", ...fresh).catch(() => null);
    throw new GitRefused(`Git did not make the commit. Copy the command and run it in your terminal to see why. ${NO_COMMIT}`);
  }
  return (await git("rev-parse", "HEAD")).text.trim();
}

/** One word for the shell. */
export const quoted = (word: string): string => /^[\w@%+=:,./-]+$/.test(word) && !word.startsWith("-") ? word : `'${word.replaceAll("'", "'\\''")}'`;
/** The same step for the person's own terminal, where the checks of the project and the person's key count. */
export function commitCommand({ files, words }: { readonly files: readonly { readonly path: string; readonly kind: string }[]; readonly words: readonly string[] }): string {
  const fresh = files.filter(({ kind }) => kind === "new").map(({ path }) => quoted(path)).join(" "), all = files.map(({ path }) => quoted(path)).join(" ");
  return `${fresh && `git add --intent-to-add -- ${fresh} && `}git commit ${words.map((part) => `-m ${quoted(part)}`).join(" ")} -- ${all}`;
}

/** The end of a refusal of openGitChanges speaks of a list that is not here. */
export const inPlainWords = (error: GitRefused): string => error.message === NO_GIT ? `This folder is not a Git folder, or Git is not installed. ${NO_COMMIT}` : error.message.replace(SHOWN_ANYWAY, NO_COMMIT);
