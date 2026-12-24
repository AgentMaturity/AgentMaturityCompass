/**
 * Places in the folder of a person that a command may not change, because a program outside the fence starts what stands
 * there: Git runs its hooks and what its settings name, an editor or another assistant runs what its own folder names. A
 * command that writes there would run later with all rights of the person. AMC's file tools can still change most of these
 * places after a yes, where the person sees the text.
 *
 * What stays open, and docs/SANDBOX.md says so: `package.json`, a Makefile and other files that a person starts by hand; a
 * Git folder that a command makes itself; Git folders deeper inside; and a place that only the person's own settings outside
 * this folder name, because Git does not see those inside the fence.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { hidesName } from "./hiddenNames.js";
import type { SandboxBackend, SandboxOutcome, SandboxPolicy } from "./sandboxTypes.js";
import { FenceStop, outermost, refusedByFence, within } from "./writeGrant.js";

/** At the top of the folder. Programs of the person start what stands there. */
const PROGRAM_PLACES = [".vscode", ".idea", ".cursor", ".claude", ".codex", ".gemini", ".pi", ".mcp.json", ".husky"];
/** In a Git folder. `commondir` sends Git to another folder for hooks and settings; Git writes `config.lock` before `config`. */
const GIT_PLACES = ["hooks", "config", "config.lock", "config.worktree", "commondir"];
const GIT_CHILDREN = 100;
const GIT_FOLDERS = 200;
const HOOK_LINKS = 200;
const STOPPED = ".stopped-by-amc";

export interface ClosedPlaces {
  /** Real paths that a command may read and not change. Some do not exist yet. */
  readonly places: readonly string[];
  /** Names of files and folders that a command may neither read nor change, anywhere in the folder, in any letters. */
  readonly names: readonly string[];
  readonly gitFolders: readonly string[];
  /** What AMC compares after the command. */
  readonly before: { readonly absent: readonly string[]; readonly rebases: ReadonlyMap<string, string> };
}

export interface ClosedQuestion {
  readonly workspace: string;
  /** What the command may change. Real paths. */
  readonly writable: readonly string[];
  /** Folders that commands may only read, although they lie in one that they may change. Real paths. */
  readonly readOnly?: readonly string[] | undefined;
  readonly hiddenNames?: readonly string[] | undefined;
}

const NOTHING: ClosedPlaces = { places: [], names: [], gitFolders: [], before: { absent: [], rebases: new Map() } };

function kind(path: string): "file" | "folder" | "link" | null {
  try { const info = lstatSync(path); return info.isSymbolicLink() ? "link" : info.isDirectory() ? "folder" : "file"; } catch { return null; }
}
const real = (path: string): string => { try { return realpathSync(path); } catch { return path; } };
function names(folder: string): string[] { try { return readdirSync(folder); } catch { return []; } }
/** One line of a small file, as `.git` and `commondir` hold it. */
function line(path: string): string | null {
  try { return statSync(path).size > 4_096 ? null : readFileSync(path, "utf8").split("\n")[0]!.trim() || null; } catch { return null; }
}

/** The Git folder itself, the ones of its modules, and what stands for each linked copy. */
class GitPlaces {
  readonly places = new Set<string>();
  readonly folders = new Set<string>();
  /** The Git folders that programs of the person use from here. A linked copy counts when it is this one or has settings of its own. */
  readonly used = new Set<string>();

  /** The place, and what it leads to when it is a link. */
  add(path: string): void { this.places.add(path); if (existsSync(path)) this.places.add(real(path)); }

  /** A folder with hooks. A hook is often a link to a script of the project. */
  hooks(path: string): void {
    this.add(path);
    for (const name of names(path).slice(0, HOOK_LINKS)) if (kind(join(path, name)) === "link") this.add(join(path, name));
  }

  folder(path: string): void {
    if (this.folders.has(path)) return;
    if (this.folders.size >= GIT_FOLDERS) { this.places.add(path); return; } // too many to close one by one, so all of it is closed
    this.folders.add(path);
    if (basename(dirname(path)) !== "worktrees" || existsSync(join(path, "config.worktree"))) this.used.add(path);
    for (const name of GIT_PLACES) if (name === "hooks") this.hooks(join(path, name)); else this.add(join(path, name));
    const shared = line(join(path, "commondir"));
    if (shared !== null) this.folder(real(resolve(path, shared)));
    for (const [group, find] of [["worktrees", linkedCopies], ["modules", modules]] as const) {
      const children = find(join(path, group));
      // Too many to close one by one, so all of it is closed.
      if (children === null) this.places.add(join(path, group)); else for (const child of children) this.folder(child);
    }
  }

  top(folder: string): void {
    const git = join(folder, ".git"), what = kind(git);
    if (what === null) return;
    if (what !== "folder") this.places.add(git);
    const isFolder = statSync(git, { throwIfNoEntry: false })?.isDirectory() === true;
    const target = isFolder ? git : /^gitdir: (.+)$/.exec(line(git) ?? "")?.[1];
    if (target === undefined) return;
    const at = real(resolve(folder, target));
    this.used.add(at);
    this.folder(at);
  }
}

function linkedCopies(path: string): string[] | null {
  const all = names(path);
  return all.length > GIT_CHILDREN ? null : all.map(name => join(path, name)).filter(one => kind(one) === "folder");
}
/** A module may have slashes in its name, so its Git folder can lie some steps below. */
function modules(path: string): string[] | null {
  const found: string[] = [], pending = [path];
  for (let looked = 0; pending.length > 0; looked++) {
    if (looked > GIT_CHILDREN * 4 || found.length > GIT_CHILDREN) return null;
    const folder = pending.pop()!;
    for (const name of names(folder)) {
      const one = join(folder, name);
      if (kind(one) === "folder") (existsSync(join(one, "HEAD")) ? found : pending).push(one);
    }
  }
  return found;
}

/** What a command could change of these places: they lie in a folder that it may change, or around one. */
const reachable = (paths: Iterable<string>, writable: readonly string[]): string[] => outermost([...paths].filter(path => writable.some(root => within(root, path) || within(path, root))));

/**
 * For a runner that closes with mounts, in this order. Nobody can rename a mount point, but anybody can rename a folder
 * around one and make a new folder under the old name. So each folder around a closed place becomes a mount point as well.
 */
export function closedMounts(places: readonly string[], writable: readonly string[]): { readonly path: string; readonly writable: boolean }[] {
  const closed = places.filter(path => existsSync(path) && real(path) === path), around = new Set<string>();
  for (const path of closed) for (let at = dirname(path); writable.some(root => root !== at && within(root, at)); at = dirname(at)) around.add(at);
  return [...[...around].sort((a, b) => a.length - b.length).map(path => ({ path, writable: true })), ...closed.map(path => ({ path, writable: false }))];
}

function closed(git: GitPlaces, question: ClosedQuestion): ClosedPlaces {
  const { workspace, writable } = question, all = new Set(git.places);
  for (const top of new Set([workspace, ...writable])) for (const name of PROGRAM_PLACES) {
    all.add(join(top, name));
    if (existsSync(join(top, name))) all.add(real(join(top, name)));
  }
  for (const path of question.readOnly ?? []) all.add(path);
  const places = reachable(all, writable), gitFolders = [...git.folders];
  return { places, names: question.hiddenNames ?? [], gitFolders, before: { absent: places.filter(path => kind(path) === null), rebases: rebases(gitFolders) } };
}

function gitPlaces({ workspace, writable }: ClosedQuestion): GitPlaces {
  const git = new GitPlaces();
  for (const top of new Set([workspace, ...writable])) git.top(top);
  return git;
}

/** The places that AMC knows without asking Git, for a caller that cannot wait. */
export function closedPlacesAtOnce(question: ClosedQuestion): ClosedPlaces {
  return question.writable.length === 0 ? { ...NOTHING, names: question.hiddenNames ?? [] } : closed(gitPlaces(question), question);
}

/** Runs one shell command inside the fence with nothing that it may change. */
export type AskInside = (command: readonly string[]) => Promise<SandboxOutcome>;

/** With them come the hooks and the files that the settings of the Git folders name. */
export async function closedPlaces(question: ClosedQuestion, ask: AskInside): Promise<ClosedPlaces> {
  if (question.writable.length === 0) return { ...NOTHING, names: question.hiddenNames ?? [] };
  const git = gitPlaces(question);
  if (git.used.size > 0) {
    const { hooks, files } = await ledTo([...git.used], ask);
    for (const path of hooks) git.hooks(path);
    for (const path of files) git.add(path);
  }
  return closed(git, question);
}

interface LedTo { readonly hooks: readonly string[]; readonly files: readonly string[] }
const known = new Map<string, { readonly stamp: string; readonly led: LedTo }>();
const stamp = (paths: readonly string[]): string => paths.map(path => { try { const info = statSync(path, { bigint: true }); return `${info.ino}:${info.size}:${info.mtimeNs}`; } catch { return "-"; } }).join();
const SETTINGS = "^(core\\.hookspath|core\\.worktree|include\\.path|includeif\\..*\\.path)$";
const HEAD = "amc-git-folder:";
const ASK = `for d; do printf '${HEAD}%s\\0' "$d"; git --git-dir="$d" config --show-origin --includes -z --get-regexp '${SETTINGS}'; done 2>/dev/null; true`;

/** Asks Git itself, inside the fence. The answer counts until one of the files has another time or size. */
async function ledTo(folders: readonly string[], ask: AskInside): Promise<LedTo> {
  const key = JSON.stringify(folders), own = folders.flatMap(path => [join(path, "config"), join(path, "config.worktree")]), last = known.get(key);
  if (last !== undefined && last.stamp === stamp([...own, ...last.led.files])) return last.led;
  const before = stamp(own), outcome = await ask(["/bin/sh", "-c", ASK, "amc-git-settings", ...folders]);
  if (!outcome.confined || outcome.failure !== null || outcome.exitCode !== 0 || (outcome.droppedBytes ?? 0) > 0) {
    throw new FenceStop("AMC could not read which places the Git settings of this folder name, so no command ran. Try again.");
  }
  const led = readSettings(outcome.stdout);
  if (before === stamp(own)) known.set(key, { stamp: stamp([...own, ...led.files]), led });
  return led;
}

/** The same for a run of a backend. Git answers inside the same fence, with nothing that it may change, so that run does not ask again. */
export const closedInside = (backend: Pick<SandboxBackend, "run">, workspace: string, writable: readonly string[], { readOnly, hiddenNames, readDeny, signal }: SandboxPolicy): Promise<ClosedPlaces> =>
  closedPlaces({ workspace, writable, readOnly, hiddenNames }, ask => backend.run(ask, workspace,
    { writableRoots: [], timeoutMs: 10_000, ...(readDeny ? { readDeny } : {}), ...(signal ? { signal } : {}) }));

/**
 * Pairs of a file and one setting in it. Git also names the file of a condition that does not hold now; what such a file
 * includes in turn is not seen before the condition holds.
 */
export function readSettings(answer: string): LedTo {
  const hooks = new Set<string>(), files = new Set<string>(), parts = answer.split("\0");
  const home = (path: string): string => path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
  let folder = "/", tops: string[] = [];
  for (let at = 0; at < parts.length; at++) {
    if (parts[at]!.startsWith(HEAD)) {
      folder = parts[at]!.slice(HEAD.length);
      const copy = line(join(folder, "gitdir"));
      tops = [folder, dirname(folder), ...(copy === null ? [] : [dirname(copy)])];
      continue;
    }
    const origin = parts[at]!, [name, ...rest] = (parts[++at] ?? "").split("\n"), value = home(rest.join("\n"));
    if (!origin.startsWith("file:") || value === "") continue;
    const file = resolve(folder, origin.slice("file:".length));
    files.add(file);
    if (name === "core.worktree") tops.push(resolve(folder, value));
    else if (name === "core.hookspath") for (const top of tops) hooks.add(resolve(top, value));
    else files.add(resolve(dirname(file), value));
  }
  return { hooks: [...hooks], files: [...files] };
}

/** Lines that start a program can stand in an unfinished rebase, and Git runs them when the person goes on with it. */
function rebases(gitFolders: readonly string[]): Map<string, string> {
  return new Map(gitFolders.flatMap(folder => {
    try { return [[folder, createHash("sha256").update(readFileSync(join(folder, "rebase-merge", "git-rebase-todo"))).digest("hex")] as const]; } catch { return []; }
  }));
}

export interface AfterCommand { readonly notes: readonly string[]; readonly renamed: number }
/**
 * The look right after a command. `rename` is for Linux, where a place that is not there yet cannot be closed: what a command
 * made there gets another name, so that no program finds it.
 */
export function afterCommand({ before, gitFolders }: ClosedPlaces, workspace: string, rename: boolean): AfterCommand {
  const notes: string[] = [], now = rebases(gitFolders);
  let renamed = 0;
  for (const path of rename ? before.absent : []) {
    if (kind(path) === null) continue;
    let aside = `${path}${STOPPED}`;
    for (let more = 2; kind(aside) !== null; more++) aside = `${path}${STOPPED}-${more}`;
    try { renameSync(path, aside); }
    catch { notes.push(`a command made ${shown(workspace, path)}. Programs start what stands there, and AMC could not give it another name. Look at it before you go on.`); continue; }
    renamed++;
    notes.push(`a command made ${shown(workspace, path)}. Programs start what stands there, so its name is now ${shown(workspace, aside)}. Look at it before you use it.`);
  }
  if ([...now].some(([folder, todo]) => before.rebases.get(folder) !== todo)) {
    notes.push("a command left a rebase unfinished here. Read it with git rebase --edit-todo before you go on, or end it with git rebase --abort.");
  }
  return { notes, renamed };
}

const shown = (workspace: string, path: string): string => relative(workspace, path) || ".";
const isGit = (path: string): boolean => path.split(sep).includes(".git");

/** What AMC adds under the output of a command: the look after it, and why it failed when a closed place may be the reason. */
export function placesNote({ places, names }: ClosedPlaces, workspace: string, failed: boolean, stderr: string, after: AfterCommand): string {
  const notes = [...after.notes];
  if (failed && refusedByFence(stderr)) {
    const at = places.filter(path => stderr.includes(shown(workspace, path)) || (!isGit(path) && stderr.includes(basename(path))));
    if (at.some(isGit) || /\.git\/(hooks|config|commondir)/.test(stderr)) notes.push("commands cannot change Git's hooks and settings here. Do it in your own terminal.");
    const other = at.find(path => !isGit(path));
    if (other !== undefined) notes.push(`commands cannot change ${shown(workspace, other)} here. A file tool can change it after a yes, or you do it in your own terminal.`);
    if (names.length > 0 && hidesName(names, stderr)) notes.push("files with this name are closed for commands here.");
  }
  if (failed && /(Author|Committer) identity unknown|Please tell me who you are/i.test(stderr)) {
    notes.push('Git does not know your name in this folder. Type in your own terminal: git config user.name "Your name" and git config user.email "you@example.org". Then commits work here.');
  }
  return notes.length === 0 ? stderr : `${stderr}${stderr === "" || stderr.endsWith("\n") ? "" : "\n"}${notes.map(note => `amc: ${note}\n`).join("")}`;
}

/** For the signed row: that Git's places were closed and how many there were, never which. */
export function placesForRecord({ places, names, gitFolders }: ClosedPlaces, { renamed }: AfterCommand): { closedPlaces?: { git: boolean; places: number; names: number; renamed: number } } {
  return places.length + names.length === 0 ? {} : { closedPlaces: { git: gitFolders.length > 0, places: places.length, names: names.length, renamed } };
}
