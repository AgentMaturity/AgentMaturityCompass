/**
 * HL-52 (c) R2: where `amc eval suite run --html <path>` may write. Checked before the first attempt: the folder exists
 * and is a folder, nothing is at the path yet, and the path does not name the `--out` file (same real folder and name,
 * compared case-insensitively on a case-insensitive volume). The page is then created new (exclusive, no link
 * followed, mode 0600) and compared with the `--out` file by device and inode.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { oneLineText } from "./utils/terminalEscape.js";

const shown = (path: string): string => oneLineText(path, 400);

/** The real folder and the name a path writes to, or null when its folder does not exist or is not a folder. */
function placeOf(path: string): { folder: string; name: string } | null {
  const absolute = resolve(path);
  let folder: string;
  try { folder = realpathSync(dirname(absolute)); } catch { return null; }
  return statSync(folder).isDirectory() ? { folder, name: basename(absolute) } : null;
}

/** Whether the folder's volume treats names case-insensitively: the folder found under its case-swapped name is the same folder. */
function caseInsensitive(folder: string): boolean {
  const swapped = folder.replace(/[a-zA-Z]/g, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
  if (swapped === folder) return false;
  const a = statSync(folder, { bigint: true }), b = statSync(swapped, { bigint: true, throwIfNoEntry: false });
  return b !== undefined && a.dev === b.dev && a.ino === b.ino;
}

/** Why `--html` cannot be written, or null; nothing is created. */
export function htmlPathRefusal(html: string | undefined, out: string | undefined): string | null {
  if (html === undefined) return null;
  const place = placeOf(html);
  if (place === null) return `--html ${shown(html)}: its folder does not exist or is not a folder`;
  if (lstatSync(resolve(html), { throwIfNoEntry: false }) !== undefined) return `--html ${shown(html)} already exists; remove it first`;
  const outPlace = out === undefined ? null : placeOf(out);
  if (outPlace !== null && outPlace.folder === place.folder) {
    const fold = caseInsensitive(place.folder) ? (name: string) => name.toLowerCase() : (name: string) => name;
    if (fold(outPlace.name) === fold(place.name)) return `--html ${shown(html)} names the same file as --out`;
  }
  return null;
}

/** Creates the page as a new file; refuses an existing path or the `--out` file. */
export function writeHtmlPage(html: string, out: string | undefined, page: string): void {
  let fd: number;
  try { fd = openSync(resolve(html), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`--html ${shown(html)} already exists; remove it first`);
    throw error;
  }
  try {
    const opened = fstatSync(fd), outFile = out === undefined ? undefined : statSync(resolve(out), { throwIfNoEntry: false });
    if (outFile !== undefined && outFile.dev === opened.dev && outFile.ino === opened.ino) throw new Error(`--html ${shown(html)} names the same file as --out`);
    writeFileSync(fd, page);
  } finally { closeSync(fd); }
}
