import { lstatSync, readdirSync } from "node:fs";
import { basename, isAbsolute, relative, sep } from "node:path";

/**
 * What AMC looks for in the folders that a command may change, before the command starts. Some files there lead outside:
 *
 * - A file with a second name in another folder (a hard link; `git clone` of a local folder and package stores make
 *   them). A command that changes it here changes it there. AMC counts the names that it finds inside. When one is
 *   missing, the file is closed for changes under every name here, and a whole folder of packages is closed at once.
 * - A socket file or a pipe. A program outside may listen at the other end.
 *
 * The backends close what this file finds. Only what they cannot close stops the command, with a sentence of AMC.
 */
export interface WriteGrant {
  /** Closed for changes. Real paths. */
  readonly files: readonly string[];
  /** Folders of packages, closed for changes as a whole. */
  readonly folders: readonly string[];
  /** The same file has a name in a place that commands may not read, or AMC could not rule that out. Closed for reading as well. */
  readonly hidden: readonly string[];
  readonly sockets: readonly string[];
  readonly pipes: readonly string[];
}

/** A stop with a sentence that AMC wrote for a person. It holds no path and no words of another program, so it may stand in a record. */
export class FenceStop extends Error {
  constructor(message: string) { super(message); this.name = "FenceStop"; }
}

export interface WriteGrantQuestion {
  /** The folders to look through. `at` is where AMC reads (Linux pins the folder by its open descriptor), `as` its real path. */
  readonly places: readonly { readonly at: string; readonly as: string }[];
  /** What the command may change. Real paths. */
  readonly writable: readonly string[];
  /** Real paths that commands may neither read nor change. A name in one of them counts as a name outside. */
  readonly denied: readonly string[];
  /** The signed list that this answer belongs to. Without it AMC looks again each time. */
  readonly policySha256?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export const writeGrantLimits = { entries: 500_000, milliseconds: 10_000, secretMilliseconds: 1_000, closed: 200, keptMilliseconds: 60_000 };
type Limits = typeof writeGrantLimits;

/** Folders that a package manager fills, often with files that it shares between projects. */
const PACKAGE_FOLDERS = new Set(["node_modules", ".venv", "venv"]);
const GIT_OBJECTS = `${sep}.git${sep}objects${sep}`;

export function within(root: string, path: string): boolean {
  const suffix = relative(root, path);
  return suffix === "" || (!isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(`..${sep}`));
}

/** The folders that no other one of them contains. */
export const outermost = (roots: readonly string[]): string[] =>
  [...new Set(roots)].filter(root => !roots.some(other => other !== root && within(other, root)));

interface Shared { readonly names: string[]; readonly links: bigint }
const GONE = new Set(["ENOENT", "ENOTDIR"]);

/** On Linux a name that is not valid UTF-8 comes back with this sign in it, and no path leads to the file any more. A Mac has no such names. */
export function assertReadableName(name: string): void {
  if (process.platform !== "darwin" && name.includes("\uFFFD")) throw new FenceStop("A file or folder here has a name that AMC cannot read, so no command runs. Give it a name of ordinary letters, then commands work.");
}

/** Undefined when it went away meanwhile: other programs work in the folder while AMC looks. */
function read<T>(ask: () => T): T | undefined {
  try { return ask(); }
  catch (error) {
    if (GONE.has((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw new FenceStop("AMC could not look into one of the folders here, so no command runs. Give your user the right to read it, or open another folder.");
  }
}

function packageFolder(path: string, writable: readonly string[]): string | null {
  const root = writable.find(one => within(one, path))!, parts = relative(root, path).split(sep);
  const at = parts.findIndex((part, index) => index < parts.length - 1 && PACKAGE_FOLDERS.has(part));
  return at < 0 ? null : [root, ...parts.slice(0, at + 1)].join(sep);
}

/** One look, in small steps, so that Studio answers between them. */
function* look(question: WriteGrantQuestion, limits: Limits): Generator<void, WriteGrant, void> {
  const { places, denied } = question, writable = outermost(question.writable), closed = new Set(denied);
  const shared = new Map<string, Shared>(), sockets: string[] = [], pipes: string[] = [];
  let started = performance.now(), entries = 0;

  function* walk(at: string, as: string, seen: (at: string, as: string) => void, own: boolean): Generator<void, void, void> {
    const pending = [""];
    while (pending.length > 0) {
      const folder = pending.pop()!;
      for (const entry of read(() => readdirSync(at + folder, { withFileTypes: true })) ?? []) {
        if (++entries > limits.entries) throw new FenceStop(`This folder has more than ${limits.entries.toLocaleString("en-US")} files. Open a smaller folder.`);
        if (performance.now() - started > (own ? limits.milliseconds : limits.secretMilliseconds)) throw new FenceStop(`AMC could not look through this folder in ${limits.milliseconds / 1000} seconds. Try again, or open a smaller folder.`);
        if (entries % 256 === 0) yield;
        assertReadableName(entry.name);
        const path = `${folder}/${entry.name}`;
        // A link leads somewhere only when a command uses it, and the fence then judges the place that it leads to.
        if (entry.isSymbolicLink() || (own && closed.has(as + path))) continue;
        if (entry.isDirectory()) pending.push(path);
        else seen(at + path, as + path);
      }
    }
  }

  const note = (at: string, as: string): void => {
    const info = read(() => lstatSync(at));
    if (info === undefined || info.isSymbolicLink()) return;
    if (info.isSocket()) { sockets.push(as); return; }
    if (info.isFIFO()) { pipes.push(as); return; }
    const mayChange = writable.some(root => within(root, as));
    if (!info.isFile()) {
      if (mayChange) throw new FenceStop("There is a device file in this folder. Take it out, then commands work.");
      return;
    }
    if (info.nlink === 1 || !mayChange) return;
    const exact = read(() => lstatSync(at, { bigint: true }));
    if (exact === undefined) return;
    const key = `${exact.dev}:${exact.ino}`, known = shared.get(key);
    if (known) known.names.push(as); else shared.set(key, { names: [as], links: exact.nlink });
  };
  for (const { at, as } of places) if (!denied.some(path => within(path, as))) yield* walk(at, as, note, true);

  for (const [key, one] of shared) if (BigInt(one.names.length) >= one.links) shared.delete(key);
  const hidden = new Set<string>(), folders = new Set<string>(), files: string[] = [];
  /** Files that no package manager and no Git shares, by their number on the disk. */
  const single = new Map<string, string[]>();
  for (const [key, { names }] of shared) for (const name of names) {
    const folder = packageFolder(name, writable);
    if (folder !== null) { folders.add(folder); continue; }
    files.push(name);
    if (!name.includes(GIT_OBJECTS)) single.set(key, [...single.get(key) ?? [], name]);
  }
  if (single.size > 0) {
    // A second name of a key or of AMC's own files would make them readable, whatever the name is.
    const secret = (at: string): void => {
      const info = read(() => lstatSync(at, { bigint: true }));
      if (info?.isFile() && info.nlink > 1n) for (const name of single.get(`${info.dev}:${info.ino}`) ?? []) hidden.add(name);
    };
    started = performance.now(); entries = 0;
    try {
      for (const path of outermost(denied)) {
        secret(path);
        yield* walk(path, path, secret, false);
      }
    } catch (error) {
      if (!(error instanceof FenceStop)) throw error;
      // Too many files to know it in time, or a place that AMC may not open: none of them is readable then.
      for (const name of [...single.values()].flat()) hidden.add(name);
    }
  }
  const changeable = files.filter(name => !hidden.has(name));
  if (files.length + folders.size > limits.closed) {
    const git = files.some(file => file.includes(GIT_OBJECTS));
    throw new FenceStop(`More than ${limits.closed} files here share their content with files outside this folder, and a command could change both. ${git
      ? "In a copy made with git clone, run git gc once in your own terminal. Then commands work." : "Make an ordinary copy of this folder and work there. Then commands work."}`);
  }
  if (sockets.length + pipes.length > limits.closed) throw new FenceStop(`More than ${limits.closed} socket files and pipes of other programs are in this folder. Delete the ones that no program needs. Then commands work.`);
  return Object.freeze({ files: changeable, folders: outermost([...folders]), hidden: [...hidden], sockets, pipes });
}

/** For the signed row of both backends. */
export const WRITE_GRANT_LIMITATION = "Files that share their content with a file outside the write grants are closed for changes, and pipes are closed. AMC looks for them before a command, on a Mac at most once a minute for the same folders and the same signed list, so what another program makes there in that minute is not seen. Concurrent trusted host writers are outside this subprocess boundary.";

const kept = new Map<string, { readonly since: number; readonly grant: WriteGrant }>();
export function forgetWriteGrants(): void { kept.clear(); }

/**
 * Looks through the folders, or takes the answer of the last minute for the same folders and the same signed list. In that
 * minute AMC does not see a second name, a socket file or a pipe that a program outside makes here. Only a runner that
 * keeps the folders around a closed file in their place may ask with a fingerprint: the kept answer names places.
 */
export async function writeGrant(question: WriteGrantQuestion, limits: Limits = writeGrantLimits): Promise<WriteGrant> {
  const started = performance.now(), places = question.places.map(place => {
    const info = read(() => lstatSync(place.at, { bigint: true }));
    return [place.as, String(info?.dev), String(info?.ino)];
  });
  const key = question.policySha256 === undefined ? null : JSON.stringify([question.policySha256, places, question.writable, question.denied]);
  for (const [name, one] of kept) if (started - one.since > limits.keptMilliseconds) kept.delete(name);
  const known = key === null ? undefined : kept.get(key);
  if (known) return known.grant;
  const steps = look(question, limits);
  for (let step = steps.next(), last = started; ; step = steps.next()) {
    if (step.done) {
      if (key !== null) kept.set(key, { since: started, grant: step.value });
      return step.value;
    }
    if (performance.now() - last < 10) continue;
    await new Promise(resolve => setImmediate(resolve));
    if (question.signal?.aborted) throw new FenceStop("The command was stopped before it started.");
    last = performance.now();
  }
}

/** For the callers that cannot close single files: they run only where nothing leads outside. */
export function refuseWhatLeadsOutside(grant: WriteGrant): void {
  if (grant.files.length + grant.folders.length + grant.hidden.length > 0) throw new FenceStop("Files here share their content with files outside this folder, and a command could change both. This kind of run cannot close single files. Make an ordinary copy of this folder and work there.");
  if (grant.sockets.length + grant.pipes.length > 0) throw new FenceStop("A program left a socket file or a pipe in this folder, and this kind of run cannot close it. Stop that program or delete the file, then try again.");
}

/** The same look in one go, for a caller that cannot wait. AMC answers nobody meanwhile, so it takes two seconds at most. */
export function writeGrantAtOnce(question: WriteGrantQuestion, limits: Limits = { ...writeGrantLimits, milliseconds: 2_000 }): WriteGrant {
  const steps = look(question, limits);
  for (let step = steps.next(); ; step = steps.next()) if (step.done) return step.value;
}

/** What the signed row about a command says: how many files, and the names of closed folders here. Never the name of a file. */
export function closedForRecord(grant: WriteGrant, workspace: string): { closed?: { files: number; folders: string[]; folderCount: number } } {
  const files = grant.files.length + grant.hidden.length;
  if (files + grant.folders.length === 0) return {};
  return { closed: { files, folders: grant.folders.slice(0, 20).map(path => relative(workspace, path)), folderCount: grant.folders.length } };
}

/** The words that a program has when the fence refuses it a file. */
export const refusedByFence = (stderr: string): boolean => /EPERM|EROFS|EACCES|EBUSY|Operation not permitted|Read-only file system|Permission denied|resource busy/i.test(stderr);

/** One line under a command that failed, when what AMC closed may be the reason. The next command gets a new look, because the person may do what the line says. */
export function closedNote(grant: WriteGrant, workspace: string, failed: boolean, stderr: string): string {
  if (!failed || !refusedByFence(stderr)) return stderr;
  const names = (paths: readonly string[]): boolean => paths.some(path => stderr.includes(basename(path)));
  const folder = grant.folders.find(path => names([path])), hidden = names(grant.hidden);
  if (folder === undefined && !hidden && !names(grant.files)) return stderr;
  forgetWriteGrants();
  const what = folder === undefined ? "one of these files shares its content with a file" : `${relative(workspace, folder)} shares files with a folder`;
  return `${stderr}${stderr === "" || stderr.endsWith("\n") ? "" : "\n"}amc: ${what} outside this one, so commands cannot ${hidden ? "read or " : ""}change it here. Change it in your own terminal, or work in an ordinary copy.\n`;
}
