import { lstatSync, readdirSync, statSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { loadNativeImageFiles } from "../attachments/nativeImageFiles.js";
import { fileTypeForFilename, MAX_NATIVE_IMAGE_BYTES, MAX_NATIVE_IMAGE_INPUT_BYTES, MAX_NATIVE_IMAGES, MAX_NATIVE_PDF_BYTES, NO_PDF, PDF_MEDIA_TYPE, readsPdf } from "../attachments/nativeImageInput.js";
import { filesForAi, type FilesForAi } from "../documents/pdfsAtTerminal.js";
import { canonicalImportRefusal } from "../prompt/context/instructionImports.js";
import { isClosedPath } from "../toolhub/closedPaths.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";

/** A word that names a file: `@src/app.ts`, or `@"my notes.md"` when the name has blanks. */
export const FILE_NAMES = /(?:^|\s)@(?:"([^"\n]+)"|([^\s]+))/g;
const LAST_NAME = /(?:^|\s)(@(?:"([^"\n]*)|([^\s"]*)))$/;
const OFFERED = 50;

/**
 * The names in one folder of the workspace, folders with a / behind them. Closed files, .git, node_modules and links that
 * lead out stay out. Null when it is no folder, or none that AMC looks into.
 */
export function namesIn(workspace: string, folder: string, most: number, wanted: (name: string) => boolean = () => true): { readonly names: readonly string[]; readonly more: boolean } | null {
  const root = resolve(workspace), at = resolve(root, folder);
  if (at !== root && canonicalImportRefusal(root, at) !== null) return null;
  let entries;
  try { entries = readdirSync(at, { withFileTypes: true }); } catch { return null; }
  const names: string[] = [];
  for (const entry of entries.sort((one, other) => one.name < other.name ? -1 : 1)) {
    if (!wanted(entry.name) || /[\t\n]/.test(entry.name) || escapeTerminalControls(entry.name) !== entry.name || canonicalImportRefusal(root, join(at, entry.name)) !== null) continue;
    const path = join(at, entry.name).slice(root.length + 1).replaceAll("\\", "/"), isFolder = entry.isSymbolicLink() ? statSync(join(at, entry.name)).isDirectory() : entry.isDirectory();
    if (isClosedPath(isFolder ? `${path}/x` : path)) continue;
    if (names.length === most) return { names, more: true };
    names.push(isFolder ? `${entry.name}/` : entry.name);
  }
  return { names, more: false };
}

/** What Tab offers for the file name that the person has begun behind an @: one level of its folder. */
export function completeFileName(workspace: string, line: string): [string[], string] {
  const begun = LAST_NAME.exec(line);
  if (begun === null) return [[], line];
  const word = begun[1]!, typed = begun[2] ?? begun[3]!, folder = typed.slice(0, typed.lastIndexOf("/") + 1), start = typed.slice(folder.length).toLowerCase();
  const found = isAbsolute(typed) ? null : namesIn(workspace, folder, OFFERED, name => name.toLowerCase().startsWith(start) && !name.includes("\"") && (start !== "" || !name.startsWith(".")));
  return [(found?.names ?? []).map(name => {
    const path = `${folder}${name}`;
    // A folder stays open, so that the person can go on behind it.
    return /\s/.test(path) || word.startsWith("@\"") ? `@"${path}${name.endsWith("/") ? "" : "\""}` : `@${path}`;
  }), word];
}

/** Why these pictures and PDFs cannot go along, or null. AMC reads them here once, so that a question is not begun with a file that it refuses. */
export function picturesRefusal(paths: readonly string[], sees: boolean, provider: string): string | null {
  if (paths.length === 0) return null;
  const pdf = paths.some(path => fileTypeForFilename(path) === PDF_MEDIA_TYPE);
  if (pdf && !readsPdf(provider)) return `${NO_PDF} Nothing was sent. /model takes another AI.`;
  if (!sees) return "This AI cannot look at pictures. Nothing was sent. /model takes another AI.";
  if (paths.length > MAX_NATIVE_IMAGES) return `Up to ${MAX_NATIVE_IMAGES} pictures${pdf ? " and PDFs" : ""} go along with one question. Nothing was sent.`;
  try { loadNativeImageFiles(paths, provider); return null; }
  catch (error) {
    const why = (error as Error).message;
    if (/^This (file|PDF|picture) /.test(why)) return `${why} Nothing was sent.`;
    return `AMC cannot use ${paths.length === 1 ? `this ${pdf ? "PDF" : "picture"}` : `one of these ${pdf ? "files" : "pictures"}`}. It takes PNG, JPEG, GIF and WebP up to ${MAX_NATIVE_IMAGE_BYTES / 1024 / 1024} MB each${pdf ? `, a PDF up to ${MAX_NATIVE_PDF_BYTES / 1024 / 1024} MB,` : ""} and ${MAX_NATIVE_IMAGE_INPUT_BYTES / 1024 / 1024} MB together. Nothing was sent.`;
  }
}

/** The pictures and PDFs of a question as this AI gets them, with what the person hears about them, or why nothing goes out. */
export async function picturesFor(paths: readonly string[], sees: boolean, provider: string): Promise<FilesForAi> {
  const along = await filesForAi(paths, provider, sees);
  return { ...along, refusal: along.refusal === null ? picturesRefusal(along.files, sees, provider) : `${along.refusal} Nothing was sent.` };
}

/** A path as a terminal writes it when something is dropped into the window: in quotes, or with a backslash before each blank. */
export function droppedPath(text: string): string {
  const line = text.trim(), quoted = /^(['"])(.+)\1$/.exec(line);
  return quoted !== null ? quoted[2]! : process.platform === "win32" ? line : line.replace(/\\(.)/g, "$1");
}

/** The picture or PDF behind a pasted text that is nothing but its path. */
export function droppedPicture(text: string): { readonly path: string; readonly name: string } | null {
  const path = droppedPath(text);
  // A path of another computer is not looked at: asking for it can already sign in there.
  if (/^[\\/]{2}/.test(path) || path.includes("\n") || !isAbsolute(path) || fileTypeForFilename(path) === null || isClosedPath(path.replaceAll("\\", "/").replace(/^\/+/, ""))) return null;
  try { return lstatSync(path).isFile() ? { path, name: basename(path) } : null; } catch { return null; }
}
