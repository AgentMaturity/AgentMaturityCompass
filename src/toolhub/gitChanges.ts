/** All open changes of a Git folder, also those that a command or the person made. AMC reads them and changes nothing. */
import { realpathSync } from "node:fs";
import { CLOSED_FILE, compared, shownLines, without, type ChangedFile } from "../session/sessionRewindChanges.js";
import { redactSecrets } from "../shield/redaction/redactSecrets.js";
import { readRegularFile, regularFileStat } from "../tools/builtin/fsRegularFile.js";
import { insideWorkspaceNoLinks } from "../tools/builtin/workspacePath.js";
import { isClosedPath } from "./closedPaths.js";
import { GitRefused, NO_GIT, runGit } from "./fencedGit.js";
import type { SandboxBackend } from "../sandbox/sandboxTypes.js";

/** Git knows this object in every folder: the tree without files. A folder without a commit is compared with it. */
const NO_FILES = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", "--relative"];
/** A file for itself costs one call of Git each. */
const MAX_SINGLE = 40;
const MAX_NEW_BYTES = 8 * 1024 * 1024;

export interface GitChanges {
  readonly files: readonly ChangedFile[];
  /** There are more files than the list holds. */
  readonly more: boolean;
}
interface Listed { readonly path: string; readonly kind: ChangedFile["kind"]; readonly added: number | null; readonly removed: number | null }

/** `:100644 000000 <id> <id> D`, the path, and later `added<tab>removed<tab>path`. A list that was cut loses its last entry. */
function listed(text: string): Listed[] {
  const parts = text.split("\0"), kinds = new Map<string, ChangedFile["kind"]>(), files: Listed[] = [];
  parts.pop();
  for (let at = 0; at < parts.length; at++) {
    if (parts[at]!.startsWith(":")) {
      const letter = parts[at]!.at(-1);
      if (parts[at + 1] !== undefined) kinds.set(parts[at + 1]!, letter === "A" ? "new" : letter === "D" ? "removed" : "changed");
      at += 1;
      continue;
    }
    const [added, removed, ...path] = parts[at]!.split("\t"), number = (value: string | undefined) => /^\d+$/.test(value ?? "") ? Number(value) : null;
    files.push({ path: path.join("\t"), kind: kinds.get(path.join("\t")) ?? "changed", added: number(added), removed: number(removed) });
  }
  return files;
}

/** The lines of one file, as Git gives them, with keys hidden and at most `lines` of them. */
function linesOf(block: string, file: Listed, cut: boolean, lines: number): Pick<ChangedFile, "added" | "removed" | "text" | "cut" | "edits" | "why"> {
  const from = block.indexOf("\n@@ ");
  if (from < 0) {
    const why = file.added === null ? shownLines("Binary files ", false).why : "Only the rights or the kind of the file changed, or it is empty.";
    return { ...without(why ?? ""), added: file.added, removed: file.removed };
  }
  const rows = redactSecrets(block.slice(from + 1).replace(/\n$/, ""), (type) => `[AMC_REDACTED:${type}]`).redacted.split("\n");
  if (cut) rows.pop(); // it may be half a line
  return { added: file.added, removed: file.removed, text: rows.slice(0, lines).join("\n"), cut: cut || rows.length > lines, edits: false, why: null };
}

function newFile(workspace: string, path: string, lines: number): ChangedFile {
  const base = { path, kind: "new", answers: [] } as const;
  if (isClosedPath(path)) return { ...base, ...CLOSED_FILE };
  try {
    const { full } = insideWorkspaceNoLinks(workspace, path);
    if ((regularFileStat(full)?.size ?? 0) > MAX_NEW_BYTES) return { ...base, ...without("This file is too large to show here.") };
    return { ...base, ...compared(path, Buffer.alloc(0), readRegularFile(full), lines) };
  } catch { return { ...base, ...without("AMC cannot open this one. It is a link, or no ordinary file.") }; }
}

/** `closed` names further files whose text stays out of the list. `backend` is for tests. */
export async function openGitChanges(folder: string, wanted: { readonly path?: string | undefined; readonly lines?: number | undefined; readonly closed?: (path: string) => boolean; readonly backend?: SandboxBackend } = {}): Promise<GitChanges> {
  const workspace = realpathSync(folder), lines = wanted.lines ?? 400;
  const git = (...args: readonly string[]) => runGit(workspace, args, wanted.backend === undefined ? {} : { backend: wanted.backend });
  const head = await git("rev-parse", "--is-inside-work-tree");
  if (head.code !== 0 || head.text.trim() !== "true") throw new GitRefused(NO_GIT);
  const base = (await git("rev-parse", "--verify", "-q", "HEAD")).code === 0 ? "HEAD" : NO_FILES;
  const only = wanted.path === undefined ? [] : ["--", wanted.path];
  const list = await git(...DIFF, "--raw", "--numstat", "-z", base, ...only);
  const added = await git("ls-files", "-z", "--others", "--exclude-standard", ...only);
  if (list.code !== 0 || added.code !== 0) throw new GitRefused("Git could not list the changes of this folder. Type git status there to see why.");
  // AMC's own folder is closed to Git inside the fence, so what Git says about it is not so.
  const ours = (path: string): boolean => path !== "" && path !== ".amc" && !path.startsWith(".amc/");
  const known = listed(list.text).filter((file) => ours(file.path)), names = new Set(known.map((file) => file.path));
  const all = await git(...DIFF, base, ...only);
  const blocks = all.text.split("\ndiff --git "), whole = !all.cut && blocks.length === listed(list.text).length;
  const order = listed(list.text).map((file) => file.path);
  const files: ChangedFile[] = [], closed = wanted.closed ?? (() => false), CLOSED_HERE = without("The rules of this folder close this file.");
  for (const [at, file] of known.entries()) {
    const about = { path: file.path, kind: file.kind, answers: [] } as const;
    if (isClosedPath(file.path)) { files.push({ ...about, ...CLOSED_FILE }); continue; }
    if (closed(file.path)) { files.push({ ...about, ...CLOSED_HERE }); continue; }
    if (!whole && at >= MAX_SINGLE) { files.push({ ...about, ...without("Too many files changed to show the lines of each."), added: file.added, removed: file.removed }); continue; }
    const one = whole ? { text: blocks[order.indexOf(file.path)]!, cut: false } : await git(...DIFF, base, "--", file.path);
    files.push({ ...about, ...linesOf(one.text, file, one.cut, lines) });
  }
  const fresh = added.text.split("\0").slice(0, -1).filter((path) => ours(path) && !names.has(path));
  return { files: [...files, ...fresh.map((path): ChangedFile => closed(path) && !isClosedPath(path) ? { path, kind: "new", answers: [], ...CLOSED_HERE } : newFile(workspace, path, lines))], more: list.cut || added.cut };
}
