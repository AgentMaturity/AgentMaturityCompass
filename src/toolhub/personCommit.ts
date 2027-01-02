/**
 * "Commit my change": a person picks files, writes the words, and Git makes one commit of exactly these files. Git runs in
 * AMC's fence and may write only in this folder. Checks of the project (hooks) and filters are not started, and a key for
 * signing is not touched: AMC says so and gives the command to copy. The one call outside the fence reads the name, the address and
 * the wish to sign from the person's own Git settings, because the fence has a home folder of its own.
 */
import { execFile } from "node:child_process";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { SandboxBackend } from "../sandbox/sandboxTypes.js";
import type { ChangedFile } from "../session/sessionRewindChanges.js";
import { sha256Hex } from "../utils/hash.js";
import { isWithin } from "../utils/pathSafety.js";
import { isClosedPath } from "./closedPaths.js";
import { branchOf, copyEntry, copyTop } from "./copyPlaces.js";
import { gitIn, GitRefused, NO_GIT, SHOWN_ANYWAY, withFilter, type Git } from "./fencedGit.js";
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
  ABOVE: "The Git folder lies outside this folder, and AMC writes only in this one. Copy the command and run it in your terminal."
};
export const NAME_COMMANDS = ['git config --global user.name "Your Name"', 'git config --global user.email "you@example.com"'];
export const HOOKS_WAIT = "This project runs its own checks before a commit. AMC does not start them. To run them, copy the command.";
const CLOSED = "This file usually holds keys. Take it out of the list.";
export const FILTERED = "A filter of Git changes this file when it goes into a commit, as Git LFS does. AMC does not start it. Copy the command and run it in your terminal.";
/** Beside its name in the list. */
export const STAYS_OUT = "This file usually holds keys, so it stays out.";
export const NO_CLAIM = "This line may say that an AI helped. It may not say that a person checked the change.";
const CLAIM = /\b(?:reviewed|checked|approved|tested|verified|acked|signed[\s_-]*off)[\s_-]*by\b/iu;
/** Would this line say that a person checked the change? */
export const claimsACheck = (line: string): boolean => CLAIM.test(line.normalize("NFKC").replace(/[\p{Cf}\p{Mn}]/gu, ""));

export interface CommitFile { readonly path: string; readonly kind: ChangedFile["kind"]; /** Stands for this state of the file. A commit names it. */ readonly mark: string; readonly closed: boolean;
  /** Only the person's own Git can put it into a commit as it should be. */ readonly filtered: boolean }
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
  /** The files of the chat. They stand in the list also when the folder holds more than the list. */
  readonly first?: ReadonlySet<string>;
  /** The commit goes on the branch of this copy of the folder (./folderCopy.ts). */
  readonly copy?: string | undefined;
}

/** `key\nvalue\0`; a key without a value means yes. The last one counts. */
function valuesOf(text: string): Map<string, string> {
  return new Map(text.split("\0").filter(Boolean).map((one) => {
    const at = one.indexOf("\n");
    return at < 0 ? [one.toLowerCase(), "true"] : [one.slice(0, at).toLowerCase(), one.slice(at + 1)];
  }));
}

/** Where a Git of the person can lie, by the real places, so a link that changes later means nothing. This folder is no such place, by name or over a link, because an agent can write a program there. */
export function outsidePath(workspace: string, PATH = ""): string {
  const here = [resolve(workspace), realpathSync.native(workspace)];
  return PATH.split(":").flatMap((place) => {
    try {
      const real = realpathSync.native(place);
      return isAbsolute(place) && !here.some((folder) => isWithin(folder, place) || isWithin(folder, real)) ? [real] : [];
    } catch { return []; } // it is not there
  }).join(":");
}

/** The person's own Git settings, four of them. Fixed arguments, started in the home folder, and nothing of Git's words goes on. */
export function ownGitSettings(workspace: string, env: NodeJS.ProcessEnv = process.env): Promise<ReadonlyMap<string, string>> {
  const PATH = outsidePath(workspace, env.PATH), { HOME = homedir(), XDG_CONFIG_HOME } = env;
  return new Promise((done) => {
    execFile("git", ["config", "--global", "--includes", "-z", "--get-regexp", KEYS], { cwd: HOME, timeout: 10_000, maxBuffer: 64 * 1024,
      env: { PATH, HOME, GIT_TERMINAL_PROMPT: "0", ...(XDG_CONFIG_HOME === undefined ? {} : { XDG_CONFIG_HOME }) } },
    (error, stdout) => { done(error ? new Map() : valuesOf(stdout)); });
  });
}

const yes = (value: string | undefined): boolean => value !== undefined && !/^(?:false|no|off|0+|)$/i.test(value.trim());
const oneLine = (value: string | undefined): string => (value ?? "").replace(/[\p{Cc}<>]/gu, "").trim().slice(0, 200);

/** The name and the address from the person's own Git settings, or null. */
export async function nameFromGit(workspace: string): Promise<PersonName | null> {
  const own = await ownGitSettings(workspace), name = oneLine(own.get("user.name")), address = oneLine(own.get("user.email"));
  return name === "" || address === "" ? null : { name, address };
}

/** Whether the project has checks of its own in this folder that Git would start. */
export function hooksIn(workspace: string, place: string, names: RegExp): boolean {
  const folder = resolve(workspace, place.replace(/^~(?=\/|$)/, homedir()));
  try { return readdirSync(folder).some((name) => names.test(name)); } catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
}

/** A file without lines to show, such as a picture, is told apart by its size and its time. */
export function markOf(workspace: string, { path, kind, text, added, removed, why }: ChangedFile): string {
  const now = lstatSync(join(workspace, path), { throwIfNoEntry: false });
  return sha256Hex(JSON.stringify([path, kind, text, added, removed, why, now?.size, now?.mtimeMs, now?.mode])).slice(0, 32);
}

/** Refuses when somebody put the copy on another branch, or on none: a commit there would not be where AMC says that it is. */
export async function assertOnItsBranch(git: Git, copy: string, nothing: string): Promise<void> {
  if ((await git("symbolic-ref", "-q", "HEAD")).text.trim() !== `refs/heads/${branchOf(copy)}`) throw new GitRefused(`This copy stands on another branch than ${branchOf(copy)}, the one that AMC made for it. Use your own Git for this step. ${nothing}`);
}

/** What a commit could hold now, who it would name, and what stands in its way. It changes nothing. */
export async function commitList(folder: string, { backend, first, copy }: CommitOptions = {}): Promise<CommitList> {
  const workspace = realpathSync(folder), git = gitIn(workspace, { copy, ...(backend && { backend }) });
  // A copy has its files and its merges in a place of its own. Its hooks and its settings are those of the folder.
  const top = copy === undefined ? workspace : copyTop(workspace, copy), entry = copy === undefined ? join(workspace, ".git") : copyEntry(workspace, copy) ?? "";
  const ask = async (...args: readonly string[]): Promise<string> => (await (await git)(...args)).text;
  if (copy !== undefined) await assertOnItsBranch(await git, copy, NO_COMMIT);
  const [{ files, more, filtered }, place, local, own] = await Promise.all([openGitChanges(workspace, { lines: 5_000, copy, ...(first && { first }), ...(backend && { backend }) }),
    ask("rev-parse", "--git-dir", "--show-prefix"), ask("config", "--local", "--includes", "-z", "--get-regexp", KEYS), ownGitSettings(workspace)]);
  const here = copy !== undefined || place.split("\n")[0] === ".git", mine = valuesOf(local);
  const name = oneLine(mine.get("user.name")) || oneLine(own.get("user.name")), address = oneLine(mine.get("user.email")) || oneLine(own.get("user.email"));
  const inside = (what: string): boolean => existsSync(join(entry, what));
  const problem: Problem | null = !here ? "ABOVE" : ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"].some(inside) ? "BUSY"
    : name === "" || address === "" ? "NO_NAME" : yes(mine.get("commit.gpgsign") ?? own.get("commit.gpgsign")) ? "SIGNS" : null;
  const chosen = mine.get("core.hookspath") ?? own.get("core.hookspath");
  return { files: files.slice(0, MOST_FILES).map((file) => ({ path: file.path, kind: file.kind, mark: markOf(top, file), closed: isClosedPath(file.path), filtered: filtered.has(file.path) })),
    more: more || files.length > MOST_FILES, who: name === "" || address === "" ? null : { name, address }, hooks: hooksIn(workspace, chosen ?? ".git/hooks", COMMIT_HOOKS), problem };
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
    if (now?.filtered) throw new GitRefused(`${path}: ${FILTERED} ${NO_COMMIT}`);
    if (now?.mark !== mark) throw new GitRefused(`${path} changed while you were reading. Open the list again. ${NO_COMMIT}`);
  }
}

/** Git was stopped, and then it did not say what stands in the folder. */
export const UNSURE = "Git took too long, so AMC stopped it and does not know whether the commit is made. Type git log -1 in your terminal to see it.";
/** Makes the commit and gives back its number, or null when the commit is there and Git did not say which one it is. What was added before and is not chosen stays as it was. */
export async function makeCommit(folder: string, list: CommitList, choice: CommitChoice, { backend, copy }: CommitOptions = {}): Promise<string | null> {
  assertCanCommit(list, choice);
  const workspace = realpathSync(folder), start = await gitIn(workspace, { write: true, copy, ...(backend && { backend }) }), git = (...args: readonly string[]) => start(...WRITES, ...args);
  const paths = choice.files.map(({ path }) => path), [filtered] = await withFilter(start, paths);
  if (filtered !== undefined) throw new GitRefused(`${filtered}: ${FILTERED} ${NO_COMMIT}`);
  // Null: Git did not answer. Empty: the folder has no commit yet.
  const newest = async (): Promise<string | null> => (await git("rev-parse", "--verify", "-q", "HEAD").catch(() => null))?.text.trim() ?? null;
  const before = await newest();
  if (before === null) throw new GitRefused(`Git took too long, so AMC stopped it. ${NO_COMMIT}`);
  const fresh = (await git("ls-files", "-z", "--others", "--exclude-standard", "--", ...paths)).text.split("\0").filter(Boolean);
  // Git refuses a commit that names a file it has never seen.
  const seen = fresh.length === 0 || (await git("add", "--intent-to-add", "--", ...fresh)).code === 0;
  // The folder may name an author of its own, and Git takes that one before the user.
  const who = ["user", "author", "committer"].flatMap((one) => ["-c", `${one}.name=${list.who.name}`, "-c", `${one}.email=${list.who.address}`]);
  const done = seen ? await git(...who, "commit", "--quiet", "--no-verify", "--no-gpg-sign", ...choice.words.flatMap((part) => ["-m", part]), "--", ...paths).catch(() => null) : null;
  // Git may have made the commit and answered too late, so what stands in the folder counts.
  const now = await newest() ?? await newest();
  if (done?.code === 0 || (now !== null && now !== before)) return now !== null && now !== before ? now : null;
  if (seen && done === null && now === null) throw new GitRefused(UNSURE);
  if (fresh.length > 0) await git("reset", "--quiet", "--", ...fresh).catch(() => null);
  throw new GitRefused(`Git did not make the commit. Copy the command and run it in your terminal to see why. ${NO_COMMIT}`);
}

/** One word for the shell. */
export const quoted = (word: string): string => /^[\w@%+=:,./-]+$/.test(word) && !word.startsWith("-") ? word : `'${word.replaceAll("'", "'\\''")}'`;
/** The same step for the person's own terminal, in the folder of the chat, where the checks of the project and the person's key count. */
export function commitCommand({ files, words }: { readonly files: readonly { readonly path: string; readonly kind: string }[]; readonly words: readonly string[] }): string {
  const fresh = files.filter(({ kind }) => kind === "new").map(({ path }) => quoted(path)).join(" "), all = files.map(({ path }) => quoted(path)).join(" ");
  return `${fresh && `git --literal-pathspecs add --intent-to-add -- ${fresh} && `}git --literal-pathspecs commit ${words.map((part) => `-m ${quoted(part)}`).join(" ")} -- ${all}`;
}

/** The end of a refusal of openGitChanges speaks of a list that is not here. */
export const inPlainWords = (error: GitRefused): string => error.message === NO_GIT ? `This folder is not a Git folder, or Git is not installed. ${NO_COMMIT}` : error.message.replace(SHOWN_ANYWAY, NO_COMMIT);
