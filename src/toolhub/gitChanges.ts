/** All open changes of a Git folder, also those that a command or the person made. AMC reads them and changes nothing. */
import { createHash } from "node:crypto";
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { CLOSED_FILE, compared, shownLines, without, type ChangedFile } from "../session/sessionRewindChanges.js";
import { redactSecrets } from "../shield/redaction/redactSecrets.js";
import { readRegularFile, regularFileStat } from "../tools/builtin/fsRegularFile.js";
import { hideKeyLines, utf8 } from "../tools/builtin/fsWritePrimitives.js";
import { insideWorkspaceNoLinks } from "../tools/builtin/workspacePath.js";
import { isClosedPath } from "./closedPaths.js";
import { copyTop } from "./copyPlaces.js";
import { gitIn, GitRefused, NO_GIT, withFilter, type Git } from "./fencedGit.js";
import type { SandboxBackend } from "../sandbox/sandboxTypes.js";

/** Git knows this object in every folder: the tree without files. A folder without a commit is compared with it. */
const NO_FILES = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", "--relative"];
/** A file for itself costs one call of Git each. */
const MAX_SINGLE = 40;
const MAX_NEW_BYTES = 8 * 1024 * 1024;
/** Behind these AMC names a file and reads no more. A folder may hold thousands of files that Git does not know. */
const MOST_READ = 300, MOST_CHARS = 2_000_000;
const TOO_MANY = "Too many files changed to show the lines of each.", IN_A_FILTER = "A filter of Git keeps this file in another form, so AMC shows only its name.";
/** A line of a private key looks like this. Only the whole text says whether it is one. */
const LIKE_A_KEY = /[A-Za-z0-9+/]{32}/, KEY_WORDS = "PRIVATE KEY-----";

export interface GitChanges {
  readonly files: readonly ChangedFile[];
  /** There are more files than the list holds. */
  readonly more: boolean;
  /** Files that a filter would change on their way into Git, among those that AMC read. */
  readonly filtered: ReadonlySet<string>;
}
interface Listed { readonly before?: string | undefined; readonly path: string; readonly kind: ChangedFile["kind"]; readonly added: number | null; readonly removed: number | null }

function modeOf(top: string, path: string): string | null {
  try {
    const stat = regularFileStat(insideWorkspaceNoLinks(top, path).full);
    return stat === null ? null : stat.mode & 0o100 ? "100755" : "100644";
  } catch { return null; }
}

/** Git keeps the bytes of the link itself, or the commit of a nested project. Neither goes into the person's folder. */
async function linkEntry(git: Git, top: string, path: string, base: string): Promise<string> {
  let directory: string;
  try {
    const full = join(insideWorkspaceNoLinks(top, dirname(path)).full, basename(path)), stat = lstatSync(full);
    if (stat.isSymbolicLink()) {
      const target = readlinkSync(full, { encoding: "buffer" });
      // The full id of the base tells which object format Git uses here.
      const id = createHash(base.length === 64 ? "sha256" : "sha1").update(`blob ${target.length}\0`).update(target).digest("hex");
      return `120000 ${id}`;
    }
    if (!stat.isDirectory()) return "other";
    directory = join(full, ".git");
    // Only ask Git about a repository here, never a pointer to another Git folder.
    if (!lstatSync(directory).isDirectory() || realpathSync.native(directory) !== directory ||
      lstatSync(join(directory, "commondir"), { throwIfNoEntry: false }) || !regularFileStat(join(directory, "HEAD"))) return "other";
  } catch { return "other"; }
  const { code, cut, text } = await git(`--git-dir=${directory}`, "rev-parse", "--verify", "HEAD");
  return !cut && code === 0 ? `160000 ${text.trim()}` : "other";
}

/** The state of each file as Git would keep it: its contents and whether it can be started. Nothing is written. */
export async function workingEntries(git: Git, top: string, present: readonly { readonly path: string }[], base: string): Promise<Map<string, string>> {
  const entries = new Map<string, string>();
  for (let at = 0; at < present.length;) {
    const paths: string[] = [], modes: string[] = [];
    for (let size = 0; at < present.length && size < 16_000; at++) {
      const { path } = present[at]!, mode = modeOf(top, path);
      if (mode === null) { entries.set(path, await linkEntry(git, top, path, base)); continue; }
      modes.push(mode);
      paths.push(path);
      size += path.length + 32;
    }
    if (paths.length === 0) continue;
    const { code, text, cut } = await git("hash-object", "--", ...paths), ids = text.trim().split("\n");
    if (code !== 0 || cut || ids.length !== paths.length) throw new GitRefused("Git could not compare these files. Open the list again.");
    paths.forEach((path, i) => entries.set(path, `${modes[i]} ${ids[i]}`));
  }
  return entries;
}

/** `:100644 000000 <id> <id> D`, the path, and later `added<tab>removed<tab>path`. A list that was cut loses its last entry. */
function listed(text: string): Listed[] {
  const parts = text.split("\0"), kinds = new Map<string, ChangedFile["kind"]>(), before = new Map<string, string>(), files: Listed[] = [];
  parts.pop();
  for (let at = 0; at < parts.length; at++) {
    if (parts[at]!.startsWith(":")) {
      const letter = parts[at]!.at(-1);
      if (letter === "D" && parts[at + 1] !== undefined) {
        const [mode, , id] = parts[at]!.slice(1).split(" ");
        before.set(parts[at + 1]!, `${mode} ${id}`);
      }
      if (parts[at + 1] !== undefined) kinds.set(parts[at + 1]!, letter === "A" ? "new" : letter === "D" ? "removed" : "changed");
      at += 1;
      continue;
    }
    const [added, removed, ...path] = parts[at]!.split("\t"), number = (value: string | undefined) => /^\d+$/.test(value ?? "") ? Number(value) : null;
    files.push({ path: path.join("\t"), before: before.get(path.join("\t")), kind: kinds.get(path.join("\t")) ?? "changed", added: number(added), removed: number(removed) });
  }
  return files;
}

/** The lines of one file, as Git gives them, with keys hidden and at most `lines` of them. */
function linesOf(block: string, file: Listed, cut: boolean, lines: number, texts: readonly string[]): Pick<ChangedFile, "added" | "removed" | "text" | "cut" | "edits" | "why"> {
  const from = block.indexOf("\n@@ ");
  if (from < 0) {
    const why = file.added === null ? shownLines("Binary files ", false).why : "Only the rights or the kind of the file changed, or it is empty.";
    return { ...without(why ?? ""), added: file.added, removed: file.removed };
  }
  const rows = hideKeyLines(redactSecrets(block.slice(from + 1).replace(/\n$/, ""), (type) => `[AMC_REDACTED:${type}]`).redacted, ...texts).split("\n");
  if (cut) rows.pop(); // it may be half a line
  return { added: file.added, removed: file.removed, text: rows.slice(0, lines).join("\n"), cut: cut || rows.length > lines, edits: false, why: null };
}

function workingFile(workspace: string, path: string, lines: number, before: Buffer = Buffer.alloc(0)): ReturnType<typeof without> {
  try {
    const { full } = insideWorkspaceNoLinks(workspace, path);
    if ((regularFileStat(full)?.size ?? 0) > MAX_NEW_BYTES) return without("This file is too large to show here.");
    return compared(path, before, readRegularFile(full), lines);
  } catch { return without("AMC cannot open this one. It is a link, or no ordinary file."); }
}

/** The whole text of a changed file, before and now, when its lines may belong to a private key. Null when AMC cannot look. */
async function textsWithKey(git: Git, workspace: string, base: string, { path, kind }: Listed, block: string): Promise<readonly string[] | null> {
  if (!LIKE_A_KEY.test(block)) return [];
  const texts: string[] = [];
  if (kind !== "new") {
    const has = await git("grep", "-q", "-F", "-e", KEY_WORDS, base, "--", path), whole = has.code === 1 ? null : await git("cat-file", "blob", `${base}:./${path}`);
    if (has.code > 1 || whole?.cut || (whole !== null && whole.code !== 0)) return null;
    if (whole !== null) texts.push(whole.text);
  }
  if (kind !== "removed") {
    try {
      const now = readRegularFile(insideWorkspaceNoLinks(workspace, path).full);
      if (now.includes(KEY_WORDS)) texts.push(utf8(now) ?? "");
    } catch { return null; }
  }
  return texts;
}

const nextTurn = (): Promise<void> => new Promise((next) => { setImmediate(next); });

/**
 * `closed` names further files whose text stays out of the list. `first` are files that matter most, such as those of the
 * chat: they come first and are there also when the folder holds more than the list. `copy` looks into this copy of the
 * folder, and `base` compares with this state of the project and not with the last commit. `backend` is for tests.
 */
export async function openGitChanges(folder: string, wanted: { readonly path?: string | undefined; readonly lines?: number | undefined; readonly closed?: (path: string) => boolean;
  readonly first?: ReadonlySet<string>; readonly copy?: string | undefined; readonly base?: string; readonly backend?: SandboxBackend } = {}): Promise<GitChanges> {
  const main = realpathSync(folder), workspace = wanted.copy === undefined ? main : copyTop(main, wanted.copy), lines = wanted.lines ?? 400, first = wanted.first ?? new Set<string>();
  const git = await gitIn(main, { copy: wanted.copy, ...(wanted.backend && { backend: wanted.backend }) });
  const [head, newest] = await Promise.all([git("rev-parse", "--is-inside-work-tree"), git("rev-parse", "--verify", "-q", "HEAD")]);
  if (head.code !== 0 || head.text.trim() !== "true") throw new GitRefused(NO_GIT);
  const base = wanted.base ?? (newest.code === 0 ? "HEAD" : NO_FILES);
  const only = wanted.path === undefined ? [] : ["--", wanted.path];
  const inCopy = wanted.copy !== undefined && wanted.base !== undefined;
  const namesOf = async (which: readonly string[]) => {
    const [list, added] = await Promise.all([git(...DIFF, "--raw", ...(inCopy ? ["--no-abbrev"] : []), "--numstat", "-z", base, ...which), git("ls-files", "-z", "--others", "--exclude-standard", ...which)]);
    if (list.code !== 0 || added.code !== 0) throw new GitRefused("Git could not list the changes of this folder. Type git status there to see why.");
    return { known: listed(list.text), fresh: added.text.split("\0").slice(0, -1), cut: list.cut || added.cut };
  };
  const all = await namesOf(only), mine = all.cut && first.size > 0 ? await namesOf(["--", ...first]) : { known: [], fresh: [] };
  // AMC's own folder is closed to Git inside the fence, so what Git says about it is not so.
  // AMC's own folder, and the sealed words and the key of an A4 project, are no work of a person or an AI.
  const ours = (path: string): boolean => path !== "" && !/^(?:\.amc(?:\/|$)|a4-projects\/[^/]+\/private\/)/.test(path);
  const tracked = new Map([...mine.known, ...all.known].filter(({ path }) => ours(path)).map((file) => [file.path, file]));
  const fresh = [...new Set([...mine.fresh, ...all.fresh])].filter((path) => ours(path) && !tracked.has(path));
  // A file taken over before its first commit is in the base tree, but still untracked in the person's index.
  // Git lists it twice, as deleted and as new. Compare the working file with that base.
  const again = new Set(inCopy ? [...mine.fresh, ...all.fresh].filter(path => tracked.get(path)?.kind === "removed") : []);
  const check = [...again].filter(path => !isClosedPath(path) && !wanted.closed?.(path)).map(path => ({ path }));
  if (check.length > 0) {
    const current = await workingEntries(git, workspace, check, base);
    for (const { path } of check) if (current.get(path) === tracked.get(path)?.before) tracked.delete(path);
  }
  const names = [...tracked.keys(), ...fresh], order = [...names.filter((path) => first.has(path)), ...names.filter((path) => !first.has(path))];
  const filtered = await withFilter(git, order.slice(0, MOST_READ));
  const texts = tracked.size === 0 ? null : await git(...DIFF, base, ...only), blocks = texts?.text.split("\ndiff --git ") ?? [], places = all.known.map(({ path }) => path);
  const whole = texts !== null && !texts.cut && blocks.length === places.length;
  const files: ChangedFile[] = [], closed = wanted.closed ?? (() => false);
  let characters = 0, single = 0;
  const read = async (path: string, file: Listed | undefined): Promise<Omit<ChangedFile, "path" | "kind" | "answers">> => {
    if (isClosedPath(path)) return CLOSED_FILE;
    if (closed(path)) return without("The rules of this folder close this file.");
    const counted = { added: file?.added ?? null, removed: file?.removed ?? null };
    if (files.length >= MOST_READ || characters > MOST_CHARS) return { ...without(TOO_MANY), ...counted };
    if (filtered.has(path)) return without(IN_A_FILTER);
    if (again.has(path)) {
      if (single++ >= MAX_SINGLE) return without(TOO_MANY);
      const old = await git("cat-file", "blob", `${base}:./${path}`);
      if (old.code !== 0 || old.cut || old.text.includes("\ufffd")) return without("Git could not show the earlier lines of this file.");
      return workingFile(workspace, path, lines, Buffer.from(old.text));
    }
    if (file === undefined) return workingFile(workspace, path, lines);
    if (!whole && single++ >= MAX_SINGLE) return { ...without(TOO_MANY), ...counted };
    const one = whole ? { text: blocks[places.indexOf(path)]!, cut: false } : await git(...DIFF, base, "--", path);
    const keys = await textsWithKey(git, workspace, base, file, one.text);
    return keys === null ? without("This file may hold a private key, so AMC shows only the name.") : linesOf(one.text, file, one.cut, lines, keys);
  };
  for (const path of order) {
    const file = tracked.get(path), shown = await read(path, file);
    characters += shown.text?.length ?? 0;
    files.push({ path, kind: again.has(path) ? "changed" : file?.kind ?? "new", answers: [], ...shown });
    if (file === undefined && files.length <= MOST_READ) await nextTurn(); // others wait for this program too
  }
  return { files, more: all.cut, filtered };
}
