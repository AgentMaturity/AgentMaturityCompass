/**
 * The files of the folder, for the person of a chat: one folder at a time, a search by name, and the text of one file. It
 * only reads. No link is followed, a file that usually holds keys keeps its name alone, and what the signed rules close to
 * `fs.read` stays closed here too.
 */
import { statSync } from "node:fs";
import { basename, join } from "node:path";
import { redactSecrets } from "../shield/redaction/redactSecrets.js";
import { pathsDeniedByPolicy } from "../session/sessionRewind.js";
import { isClosedPath } from "../toolhub/closedPaths.js";
import { utf8 } from "../tools/builtin/fsReadPresentation.js";
import { searchInWorker } from "../tools/builtin/searchTools.js";
import { insideWorkspaceNoLinks } from "../tools/builtin/workspacePath.js";
import { listDirectory, readWorkspaceFile } from "../tools/builtin/workspaceWalk.js";
import { StepRefusal } from "./localOwner.js";

const MOST = 1_000, MOST_FOUND = 200, LONGEST_FILE = 256 * 1024, SEARCH_MS = 10_000;
export const HOLDS_KEYS = "This file usually holds keys. AMC does not show it.";
const RULES = "The rules of this folder close this file.";
const NOT_HERE = "This is not in the folder of this chat, or it is a link. AMC does not follow links.";

interface FolderEntry { readonly path: string; readonly name: string; readonly kind: "folder" | "file" | "other"; readonly size: number | null; /** This chat changed it. */ readonly changed: boolean }
export interface FolderList { readonly in: string; readonly entries: readonly FolderEntry[]; /** There is more than the list holds. */ readonly more: boolean; /** Hidden files, and files that .gitignore names. */ readonly left: number }
export interface FolderFile { readonly path: string; readonly size: number | null; readonly text: string | null; /** Why there is no text. */ readonly why: string | null; /** The AI may not read it either. */ readonly closed: boolean }

/** From the folder, with `/`. Refused outside, through a link, and in the folders that only AMC and Git use. */
function placeIn(workspace: string, path: string): { readonly full: string; readonly rel: string } {
  try {
    const { full, rel } = insideWorkspaceNoLinks(workspace, path);
    return { full, rel: rel.replaceAll("\\", "/") };
  } catch { throw new StepRefusal(409, "CHANGES_FILES_OUTSIDE", NOT_HERE); }
}
const isHidden = (path: string): boolean => path.split("/").some((part) => part.startsWith("."));

export function folderList(workspace: string, folder: string, hidden: boolean, changed: ReadonlySet<string>): FolderList {
  const { full, rel } = placeIn(workspace, folder === "" ? "." : folder);
  if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) throw new StepRefusal(409, "CHANGES_FILES_GONE", "This folder is not there any more. Go back to the first one.");
  const listed = listDirectory(workspace, full, { includeIgnored: hidden, maxEntries: MOST });
  const shown = listed.entries.filter(({ name }) => hidden || !isHidden(name)).map(({ name, kind, size }): FolderEntry => {
    const path = rel === "" || rel === "." ? name : `${rel}/${name}`;
    return { path, name, kind: kind === "directory" ? "folder" : kind === "file" ? "file" : "other", size, changed: changed.has(path) || (kind === "directory" && [...changed].some((one) => one.startsWith(`${path}/`))) };
  });
  return { in: rel === "." ? "" : rel, entries: [...shown.filter(({ kind }) => kind === "folder"), ...shown.filter(({ kind }) => kind !== "folder")],
    more: listed.dropped > 0, left: listed.ignored + listed.entries.length - shown.length };
}

/** Files whose path holds all these words, in upper or lower case. */
export async function findFiles(workspace: string, words: string, hidden: boolean, changed: ReadonlySet<string>): Promise<FolderList> {
  const { ok, output } = await searchInWorker({ kind: "glob", workspace, args: { pattern: "**/*", includeIgnored: hidden, sortBy: "name", timeoutMs: SEARCH_MS, maxResults: Number.MAX_SAFE_INTEGER } });
  if (!ok) throw new StepRefusal(409, "CHANGES_FILES_SLOW", "The search took too long. Open a folder and look there.");
  const all = output.split("\n"), said = all.filter((line) => line.startsWith("[amc: ")), wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
  const found = all.filter((path) => path !== "" && !said.includes(path) && (hidden || !isHidden(path)) && wanted.every((word) => path.toLowerCase().includes(word)));
  return { in: "", entries: found.slice(0, MOST_FOUND).map((path) => ({ path, name: basename(path), kind: "file", size: null, changed: changed.has(path) })),
    more: found.length > MOST_FOUND || said.some((line) => line.includes("incomplete")), left: 0 };
}

/** `denied`: what the signed rules close to the AI. The rules stand in the folder itself, also for a copy of it. */
export function folderFile(workspace: string, path: string, denied = pathsDeniedByPolicy(workspace)): FolderFile {
  const { full, rel } = placeIn(workspace, path), state = statSync(full, { throwIfNoEntry: false });
  if (!state?.isFile()) throw new StepRefusal(409, "CHANGES_FILES_GONE", "This file is not there any more.");
  const without = (why: string, closed = false): FolderFile => ({ path: rel, size: state.size, text: null, why, closed });
  // Decided by the name, before the file is opened.
  if (isClosedPath(rel)) return without(HOLDS_KEYS, true);
  if (denied("fs.read", join(workspace, rel))) return without(RULES, true);
  const file = readWorkspaceFile(workspace, rel, LONGEST_FILE);
  if (file === null) return without("AMC cannot open this file.");
  if (!file.complete) return without("This file is too large to show here.");
  const text = utf8(file.bytes);
  if (text === null || text.includes("\0")) return without("This file holds no text, for example a picture or a program.");
  return { path: rel, size: state.size, text: redactSecrets(text, (type) => `[AMC_REDACTED:${type}]`).redacted, why: null, closed: false };
}
