import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";

/**
 * An id that names a directory on this machine but comes from a signed artifact (a federation manifest, a benchmark): one
 * safe path segment. Signed means authentic, not harmless, so the shape is checked before the id reaches a path (P0-52).
 */
export const safeIdSchema = z.string().regex(
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/,
  "must be one safe path segment of letters, digits, dot, underscore or hyphen (at most 128 characters, no leading dot)"
);

/** Whether `value` names one entry of a folder on this machine, whatever other characters it holds. */
function isEntryName(value: unknown): value is string {
  return typeof value === "string" && value !== "" && value !== "." && value !== ".." && basename(value) === value && !value.includes("\0")
    && Buffer.byteLength(value) <= 255 && (process.platform !== "win32" || !value.includes(":"));
}

/** One unnormalized filename, including human labels with spaces. */
export function isRecordName(value: unknown): value is string {
  return isEntryName(value) && value.trim() === value && !/[\\\p{Cc}]/u.test(value);
}

/**
 * The entry `name` directly inside `folder`. `label` reads "the … folder", the form Studio answers with 400. A person may have
 * given a record any id, so one with a space, a tab or a back slash keeps its file; an id that may hold a separator is for `containedPath`.
 */
export function childPath(folder: string, label: string, name: string): string {
  if (!isEntryName(name)) throw new Error(`path escapes ${label}: ${JSON.stringify(name)}`);
  return join(folder, name);
}

/**
 * Refuses a new `name` when `taken` already holds it with other capitals: a Mac or Windows disk reads `Ops` and `ops` as one
 * name, so both would share one file. A name that is in `taken` is not new and keeps working.
 */
export function assertDistinctName(name: string, taken: readonly string[]): void {
  const wanted = name.normalize("NFC"), stored = taken.map((entry) => entry.normalize("NFC"));
  const other = stored.includes(wanted) ? undefined : stored.find((entry) => entry.toLowerCase() === wanted.toLowerCase());
  if (other !== undefined) {
    throw new Error(`"${name}" and "${other}" differ only in upper and lower case. A Mac or Windows disk reads them as one name. Choose another name.`);
  }
}

/**
 * `assertDistinctName` for every folder and file name from `root` down to the new file or folder `path`. A folder that is
 * not there yet, or a file in its place, holds no names: whoever writes `path` meets that and says so.
 */
export function assertDistinctPath(root: string, path: string): void {
  let folder = resolve(root);
  for (const step of relative(folder, resolve(path)).split(sep)) {
    if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return;
    assertDistinctName(step, readdirSync(folder));
    folder = join(folder, step);
  }
}

/** What an answer says for an id a store refused. The refusal itself can hold the id, so it is not shown. */
export const STORE_ID_REFUSED = "That id is not valid. Use the id of an item in this workspace.";

/** What an answer says for a file that a request names and may not reach (`requestFile`). */
export const REQUEST_FILE_REFUSED = "A request opens and writes files of this workspace only, and none that hold keys or AMC's own records. "
  + "Copy the file into the workspace folder, or use the command in the terminal.";

/**
 * What an answer says when a store refused an id or a new name of the caller, and null for any other error. childPath and
 * containedPath name every store as "the … folder"; an id in an address that cannot be decoded is the same mistake.
 * assertDistinctName says itself which name is taken.
 */
export function refusedNameWords(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof URIError || /^path escapes the [a-z ]+ folder(?:$|: )/.test(message)) return STORE_ID_REFUSED;
  if (message === REQUEST_FILE_REFUSED) return message;
  const between = message.indexOf('" and "', 2);
  return message.startsWith('"') && between >= 0 && message.includes('" differ only in upper and lower case. ', between + 8) ? message : null;
}

/**
 * Checked once for every request, before a route reads an id from the address: no piece of the path, decoded, starts with
 * a separator, holds a NUL or has a `.` or `..` step. A separator inside a piece is allowed, because a model or a stored
 * node can be named that way. Each store still checks its own ids: this sees neither queries, bodies nor stored ids.
 */
export function assertPlainRequestPath(pathname: string): void {
  for (const piece of pathname.split("/")) {
    let name: string;
    try {
      name = decodeURIComponent(piece);
    } catch {
      continue; // refused by the route that decodes it
    }
    if (/^[\\/]|\0/.test(name) || name.split(/[\\/]/).some((step) => step === "." || step === "..")) {
      throw new Error("path escapes the request folder");
    }
  }
}

/**
 * `parts` resolved under `root`, refusing a result that is `root` itself or outside it, and one that no file can have. The second
 * gate at the point of use, behind the schemas: an id or path that reaches here unchecked still cannot leave its root.
 */
export function containedPath(root: string, label: string, ...parts: string[]): string {
  const base = resolve(root);
  const full = resolve(base, ...parts);
  const rel = relative(base, full);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) || full.includes("\0")) {
    throw new Error(`path escapes ${label}: ${JSON.stringify(parts.join("/"))}`);
  }
  return full;
}

/**
 * Whether `path` is `root` or lies under it, by whole path segments: a child named `..cache` is inside, `../x` is
 * not. Both are compared as given, so pass physical (realpath) forms when symlinks matter.
 */
export function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

/**
 * Resolve existing prefixes only; append missing names without hiding errors or dangling links.
 * This is a point-in-time view, not atomic protection against concurrent filesystem changes.
 */
export function physicalPathWithMissingSuffix(target: string): string {
  let prefix = resolve(target);
  const suffix: string[] = [];
  for (;;) {
    try {
      lstatSync(prefix);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(prefix);
      if (parent === prefix) throw error;
      suffix.unshift(basename(prefix));
      prefix = parent;
      continue;
    }
    // lstat succeeds for a dangling link; realpath then throws instead of walking past it. The native realpath returns
    // the case the file system stores, so `.AMC` on a case-insensitive volume compares equal to `.amc`.
    return join(realpathSync.native(prefix), ...suffix);
  }
}
