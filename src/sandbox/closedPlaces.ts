/**
 * Places in the folder of a person that a command may not change, because a program outside the fence starts what stands
 * there: Git runs its hooks and what its settings name, an editor or another assistant runs what its own folder names. A
 * command that writes there would run later with all rights of the person. AMC's file tools can still change most of these
 * places after a yes, where the person sees the text.
 *
 * What stays open, and docs/SANDBOX.md says so: `package.json`, a Makefile and other files that a person starts by hand; a
 * Git folder that a command makes itself; Git folders deeper inside that Git's list of this folder does not name; and a
 * place that only the person's own settings outside this folder name, because Git does not see those inside the fence.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { hidesName } from "./hiddenNames.js";
import type { SandboxBackend, SandboxOutcome, SandboxPolicy } from "./sandboxTypes.js";
import { FenceStop, outermost, refusedByFence, within } from "./writeGrant.js";

/** At the top of the folder. Programs of the person start what stands there. */
export const PROGRAM_PLACES = [".vscode", ".idea", ".cursor", ".claude", ".codex", ".gemini", ".pi", ".mcp.json", ".husky"];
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
  readonly before: {
    readonly absent: readonly string[]; readonly rebases: ReadonlyMap<string, string>;
    /** Each link that leads to such a place, and where it led. */
    readonly links: ReadonlyMap<string, string>;
    /** What AMC asked Git about, and the Git folders inside this one that Git's list named. */
    readonly asked: Trees; readonly inside: ReadonlySet<string>;
  };
}

export interface ClosedQuestion {
  readonly workspace: string;
  /** What the command may change. Real paths. */
  readonly writable: readonly string[];
  /** Folders that commands may only read, although they lie in one that they may change. Real paths. */
  readonly readOnly?: readonly string[] | undefined;
  readonly hiddenNames?: readonly string[] | undefined;
}

/** Git folders, and for each the folder whose files it holds, where AMC knows it. */
type Trees = ReadonlyMap<string, string | null>;
const NOTHING: ClosedPlaces = { places: [], names: [], gitFolders: [], before: { absent: [], rebases: new Map(), links: new Map(), asked: new Map(), inside: new Set() } };

function kind(path: string): "file" | "folder" | "link" | null {
  try { const info = lstatSync(path); return info.isSymbolicLink() ? "link" : info.isDirectory() ? "folder" : "file"; } catch { return null; }
}
const real = (path: string): string => { try { return realpathSync(path); } catch { return path; } };
const leadsTo = (link: string): string => { try { return readlinkSync(link); } catch { return ""; } };
/** The path itself, or the first folder on the way that is missing: a command could bring that one with everything in it. */
function firstMissing(path: string): string {
  let at = path;
  while (!existsSync(dirname(at))) at = dirname(at);
  return at;
}
/** The place and everything that it leads to through links, also where nothing is there yet. */
function withTargets(path: string): string[] {
  let at = firstMissing(path);
  const all = [at];
  for (let step = 0; step < 40 && kind(at) === "link"; step++) {
    at = firstMissing(resolve(real(dirname(at)), leadsTo(at)));
    all.push(at);
  }
  return [...all, existsSync(at) ? real(at) : join(real(dirname(at)), basename(at))];
}
/** Every link on the way to these places that a command could put something else in place of. */
function linksTo(paths: Iterable<string>, writable: readonly string[]): Map<string, string> {
  const links = new Map<string, string>();
  for (const path of paths) for (let at = path; writable.some(root => root !== at && within(root, at)); at = dirname(at)) {
    if (kind(at) === "link") links.set(at, leadsTo(at));
  }
  return links;
}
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
  readonly used = new Map<string, string | null>();
  /** Folders with a Git folder of their own that Git's list here names. Git goes into them by itself. */
  readonly nested = new Set<string>();

  /** The place, and what it leads to when it is a link. */
  add(path: string): void { for (const one of withTargets(path)) this.places.add(one); }

  inside(folder: string): void {
    if (this.nested.has(folder)) return;
    this.nested.add(folder);
    if (kind(join(folder, ".git")) === null) this.add(join(folder, ".git")); else this.top(folder);
  }

  /** A folder with hooks. A hook is often a link to a script of the project. */
  hooks(path: string): void {
    this.add(path);
    for (const name of names(path).slice(0, HOOK_LINKS)) if (kind(join(path, name)) === "link") this.add(join(path, name));
  }

  folder(path: string): void {
    if (this.folders.has(path)) return;
    if (this.folders.size >= GIT_FOLDERS) { this.places.add(path); return; } // too many to close one by one, so all of it is closed
    this.folders.add(path);
    if (basename(dirname(path)) !== "worktrees" || existsSync(join(path, "config.worktree"))) this.used.set(path, this.used.get(path) ?? null);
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
    this.used.set(at, folder);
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
 * around one and make a new folder under the old name. So each folder around a closed place becomes a mount point as well,
 * and the ones around `named`, which the caller closes itself.
 */
export function closedMounts(places: readonly string[], writable: readonly string[], named: readonly string[] = []): { readonly path: string; readonly writable: boolean }[] {
  const closed = places.filter(path => existsSync(path) && real(path) === path), around = new Set<string>();
  for (const path of [...closed, ...named]) for (let at = dirname(path); writable.some(root => root !== at && within(root, at)); at = dirname(at)) around.add(at);
  return [...[...around].sort((a, b) => a.length - b.length).map(path => ({ path, writable: true })), ...closed.map(path => ({ path, writable: false }))];
}

function closed(git: GitPlaces, question: ClosedQuestion): ClosedPlaces {
  const { workspace, writable } = question, all = new Set(git.places);
  for (const top of new Set([workspace, ...writable])) for (const name of PROGRAM_PLACES) for (const place of withTargets(join(top, name))) all.add(place);
  for (const path of question.readOnly ?? []) all.add(path);
  const places = reachable(all, writable), gitFolders = [...git.folders];
  return { places, names: question.hiddenNames ?? [], gitFolders, before: { absent: places.filter(path => kind(path) === null), rebases: rebases(gitFolders),
    links: linksTo(all, writable), asked: new Map(git.used), inside: git.nested } };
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
  const git = gitPlaces(question), asked = new Set<string>();
  // Git's list can name a Git folder inside, and the list of that one can name the next.
  for (let open = [...git.used]; open.length > 0; open = [...git.used].filter(([folder]) => !asked.has(folder))) {
    for (const [folder] of open) asked.add(folder);
    const { hooks, files, inside } = await ledTo(new Map(open), ask);
    for (const path of hooks) git.hooks(path);
    for (const path of files) git.add(path);
    if (git.nested.size + inside.length > GIT_FOLDERS) throw new FenceStop(`More than ${GIT_FOLDERS} other Git folders lie in this folder, and AMC cannot close the settings of all of them. Open a smaller folder.`);
    for (const path of inside) git.inside(path);
  }
  return closed(git, question);
}

interface LedTo { readonly hooks: readonly string[]; readonly files: readonly string[]; readonly inside: readonly string[] }
const known = new Map<string, { readonly stamp: string; readonly led: LedTo }>();
const stamp = (paths: readonly string[]): string => paths.map(path => { try { const info = statSync(path, { bigint: true }); return `${info.ino}:${info.size}:${info.mtimeNs}`; } catch { return "-"; } }).join();
const SETTINGS = "^(core\\.hookspath|core\\.worktree|include\\.path|includeif\\..*\\.path)$";
const HEAD = "amc-git-folder:", INSIDE = "amc-git-inside:", NO_ANSWER = "amc-git-no-answer";
/** For each folder its settings, then the other Git folders that its list names (mode 160000). Git ends with 1 when no setting fits. */
const ASK = `tab=$(printf '\\t')
for d; do
  printf '${HEAD}%s\\0' "$d"
  git --git-dir="$d" config --show-origin --includes -z --get-regexp '${SETTINGS}'; [ $? -le 1 ] || exit 9
  printf '${INSIDE}'
  (cd "$d" && git --git-dir="$d" --work-tree="$d" -c core.fsmonitor=false -c core.quotepath=off ls-files --stage || echo ${NO_ANSWER}) | sed -n -e "s/^160000 [0-9a-f]* [0-9]$tab//p" -e '/^${NO_ANSWER}$/p'
  printf '\\0'
done 2>/dev/null; exit 0`;
/** Words without which the settings of a folder name no other place. */
const NAMES_A_PLACE = /hookspath|worktree|\[\s*include/i;
const saysNothing = (path: string): boolean => { try { return !NAMES_A_PLACE.test(readFileSync(path, "utf8")); } catch { return kind(path) === null; } };

/** Asks Git itself, inside the fence. The answer counts until one of the files has another time or size. */
async function ledTo(trees: Trees, ask: AskInside): Promise<LedTo> {
  const folders = [...trees.keys()], own = folders.flatMap(path => [join(path, "config"), join(path, "config.worktree")]), lists = folders.map(path => join(path, "index"));
  const key = JSON.stringify([...trees]), last = known.get(key);
  if (last !== undefined && last.stamp === stamp([...own, ...lists, ...last.led.files])) return last.led;
  const before = stamp([...own, ...lists]), outcome = await ask(["/bin/sh", "-c", ASK, "amc-git-settings", ...folders]);
  const started = outcome.confined && outcome.failure === null;
  if (!started || outcome.exitCode !== 0 || (outcome.droppedBytes ?? 0) > 0 || outcome.stdout.includes(NO_ANSWER)) {
    // This computer may have no Git, or one that does not start in here. That does no harm where no setting names a place.
    if (started && !((outcome.droppedBytes ?? 0) > 0) && own.every(saysNothing)) return { hooks: [], files: own.filter(path => existsSync(path)), inside: [] };
    throw new FenceStop("AMC could not read which places the Git settings of this folder name, so no command ran. Type git status in your own terminal. When it works there, try again.");
  }
  const led = readSettings(outcome.stdout, trees);
  if (before === stamp([...own, ...lists])) known.set(key, { stamp: stamp([...own, ...lists, ...led.files]), led });
  return led;
}

const askInside = (backend: Pick<SandboxBackend, "run">, workspace: string, { readDeny, signal }: Pick<SandboxPolicy, "readDeny" | "signal">): AskInside => ask =>
  backend.run(ask, workspace, { writableRoots: [], timeoutMs: 10_000, ...(readDeny ? { readDeny } : {}), ...(signal ? { signal } : {}) });
/** The same for a run of a backend. Git answers inside the same fence, with nothing that it may change, so that run does not ask again. */
export const closedInside = (backend: Pick<SandboxBackend, "run">, workspace: string, writable: readonly string[], policy: SandboxPolicy): Promise<ClosedPlaces> =>
  closedPlaces({ workspace, writable, readOnly: policy.readOnly, hiddenNames: policy.hiddenNames }, askInside(backend, workspace, policy));

/**
 * Pairs of a file and one setting in it, then the names from Git's list. Git also names the file of a condition that does
 * not hold now; what such a file includes in turn is not seen before the condition holds.
 */
export function readSettings(answer: string, trees: Trees = new Map()): LedTo {
  const hooks = new Set<string>(), files = new Set<string>(), inside = new Set<string>(), parts = answer.split("\0");
  const home = (path: string): string => path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
  let folder = "/", tops: string[] = [], hookPaths: string[] = [];
  // Only at the end of a folder AMC knows every place that a path of hooks can start from.
  const endFolder = (): void => { for (const top of tops) for (const path of hookPaths) hooks.add(resolve(top, path)); };
  for (let at = 0; at < parts.length; at++) {
    const part = parts[at]!;
    if (part.startsWith(HEAD)) {
      endFolder();
      folder = part.slice(HEAD.length);
      const copy = line(join(folder, "gitdir")), tree = trees.get(folder) ?? null;
      tops = [folder, dirname(folder), ...(copy === null ? [] : [dirname(copy)]), ...(tree === null ? [] : [tree])];
      hookPaths = [];
      continue;
    }
    if (part.startsWith(INSIDE)) {
      for (const name of part.slice(INSIDE.length).split("\n").filter(Boolean)) {
        if (name.startsWith('"')) throw new FenceStop("Another Git folder in this folder has a name with signs that AMC cannot read, so no command runs. Give it a name of ordinary letters, then commands work.");
        for (const top of tops) if (kind(join(top, ".git")) !== null) inside.add(resolve(top, name));
      }
      continue;
    }
    const [name, ...rest] = (parts[++at] ?? "").split("\n"), value = home(rest.join("\n"));
    if (!part.startsWith("file:") || value === "") continue;
    const file = resolve(folder, part.slice("file:".length));
    files.add(file);
    if (name === "core.worktree") tops.push(resolve(folder, value));
    else if (name === "core.hookspath") hookPaths.push(value);
    else files.add(resolve(dirname(file), value));
  }
  endFolder();
  return { hooks: [...hooks], files: [...files], inside: [...inside] };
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
  const changed = [...before.links].filter(([link, target]) => kind(link) !== "link" || leadsTo(link) !== target).map(([link]) => link);
  for (const path of rename ? new Set([...before.absent, ...changed]) : []) {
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

/** The same for a run of a backend, which can ask Git what its list names now. */
export async function lookAfter(backend: Pick<SandboxBackend, "run">, closed: ClosedPlaces, workspace: string, { readDeny }: SandboxPolicy, rename: boolean): Promise<AfterCommand> {
  const after = afterCommand(closed, workspace, rename), { asked, inside } = closed.before;
  if (asked.size === 0) return after;
  try {
    // The signal of the command stays out: AMC looks also after somebody stopped it.
    const added = (await ledTo(asked, askInside(backend, workspace, { readDeny }))).inside.filter(path => !inside.has(path)).slice(0, 5);
    return { ...after, notes: [...after.notes, ...added.map(path => `a command put another Git folder into Git's list here: ${shown(workspace, path)}. Git reads its settings also when you type git status in this folder. Look at ${shown(workspace, join(path, ".git", "config"))} before you use Git here.`)] };
  } catch { return { ...after, notes: [...after.notes, "AMC could not read Git's list of this folder after the command. Look at what is new here before you use Git."] }; }
}

const shown = (workspace: string, path: string): string => relative(workspace, path) || ".";
const isGit = (path: string): boolean => path.split(sep).includes(".git");

/** What AMC adds under the output of a command: the look after it, and why it failed when a closed place may be the reason. */
export function placesNote({ places, names }: ClosedPlaces, workspace: string, failed: boolean, stderr: string, after: AfterCommand): string {
  const notes = [...after.notes];
  if (failed && refusedByFence(stderr)) {
    const at = places.filter(path => hidesName(isGit(path) ? [shown(workspace, path)] : [shown(workspace, path), basename(path)], stderr));
    if (at.some(isGit) || /\.git\/(hooks|config|commondir)/.test(stderr)) notes.push("commands cannot change Git's hooks and settings here. Do it in your own terminal.");
    const other = at.find(path => !isGit(path));
    if (other !== undefined) notes.push(`commands cannot change ${shown(workspace, other)} here. A file tool can change it after a yes, or you do it in your own terminal.`);
    if (hidesName([".amc"], stderr)) notes.push("the folder .amc belongs to AMC and is closed for commands. This is AMC's fence, not a fault of the command.");
    if (names.length > 0 && hidesName(names, stderr)) notes.push("files with this name are closed for commands here.");
  }
  if (failed && /(Author|Committer) identity unknown|Please tell me who you are/i.test(stderr)) {
    notes.push('Git does not know your name in this folder. Type in your own terminal: git config user.name "Your name" and git config user.email "you@example.org". Then commits work here. Or write your name once for all your chats: on the page Settings, "Your name in commits of an AI". For chats in the terminal: amc settings set code.chat-name "Your name <you@example.org>"');
  }
  return notes.length === 0 ? stderr : `${stderr}${stderr === "" || stderr.endsWith("\n") ? "" : "\n"}${notes.map(note => `amc: ${note}\n`).join("")}`;
}

/** For the signed row: that Git's places were closed and how many there were, never which. */
export function placesForRecord({ places, names, gitFolders }: ClosedPlaces, { renamed }: AfterCommand): { closedPlaces?: { git: boolean; places: number; names: number; renamed: number } } {
  return places.length + names.length === 0 ? {} : { closedPlaces: { git: gitFolders.length > 0, places: places.length, names: names.length, renamed } };
}
