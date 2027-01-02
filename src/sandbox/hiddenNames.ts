/**
 * Names of files and folders that commands may neither read nor change, wherever they lie in the folder: `.env`,
 * `*.sqlite`, `config/keys`. `*` stands for any letters, capital and small letters are one, letters with accents are one in
 * both of their spellings, and a folder of such a name is closed with everything in it. A Mac closes the name itself, so also a file that appears later. Linux closes files, so AMC
 * looks for them right before a command, and what the command itself makes under such a name is open to it.
 */
import { readdirSync } from "node:fs";
import { FenceStop, assertReadableName } from "./writeGrant.js";

const LIMITS = { files: 2_000, entries: 200_000, milliseconds: 5_000 };
const PLAIN = /[0-9 _\-/@+=,~]/;

/** `**` around a name says what counts anyway, so the lists of the file tools may be used as they are. */
const bare = (name: string): string => name.replace(/^(\.\/)?(\*\*\/)*/, "").replace(/(\/\*\*)+$/, "");
/** A letter with an accent, capital or small, as one sign and as letter and accent: a disk may hold either. */
function spellings(sign: string): string {
  const all = [...new Set([sign, sign.toLowerCase(), sign.toUpperCase()].flatMap(one => [one.normalize("NFC"), one.normalize("NFD")]))];
  return all.length === 1 ? all[0]! : `(${all.join("|")})`;
}
/** A pattern that Seatbelt and JavaScript read alike. A sign that a pattern gives a meaning matches any one sign. */
const pathPattern = (path: string): string => [...path.normalize("NFC")].map(sign => /[A-Za-z]/.test(sign) ? `[${sign.toLowerCase()}${sign.toUpperCase()}]`
  : sign > "\u007f" ? spellings(sign) : PLAIN.test(sign) ? sign : sign === "." ? "[.]" : "[^/]").join("");
const namePattern = (name: string): string => bare(name).split("*").map(pathPattern).join("[^/]*");

/** `config` for `config/keys`: the folders that a name with a slash counts on. */
const foldersIn = (name: string): string[] => bare(name).split("/").slice(0, -1).map((_, at, all) => all.slice(0, at + 1).join("/"));

/** One closing rule for each name, for the profile of a Mac. A folder that belongs to the name keeps its own name too. */
export const seatbeltHiddenNames = (workspace: string, names: readonly string[]): string[] => {
  const inside = (name: string, end: string): string => `(regex #"^${pathPattern(workspace)}/(.*/)?${namePattern(name)}${end}")`;
  return [...names.map(name => `(deny file-read* file-write* ${inside(name, "(/|$)")})`),
    ...[...new Set(names.flatMap(foldersIn))].map(folder => `(deny file-write-unlink (require-all ${inside(folder, "$")} (require-any (vnode-type DIRECTORY) (vnode-type SYMLINK))))`)];
};
/** For Linux: whether only a name with a slash closes this path, so that the folder around it has to stay as well. */
export const needsItsFolder = (names: readonly string[], workspace: string, path: string): boolean =>
  !names.some(name => foldersIn(name).length === 0 && new RegExp(`/${namePattern(name)}$`).test(path.slice(workspace.length)));

/** Whether a text of a program speaks of a file with such a name. */
export const hidesName = (names: readonly string[], text: string): boolean =>
  names.some(name => new RegExp(`(^|[\\s/'"‘:(])${namePattern(name)}($|[\\s/'"’:),])`, "m").test(text));

/** For Linux: the files and folders with these names. Links are left out, because the place that they lead to counts. */
export function pathsWithNames(workspace: string, names: readonly string[], limits = LIMITS): string[] {
  if (names.length === 0) return [];
  const patterns = names.map(name => new RegExp(`(^|/)${namePattern(name)}$`)), found: string[] = [], pending = [""], since = performance.now();
  for (let looked = 0; pending.length > 0;) {
    const folder = pending.pop()!;
    for (const entry of entries(workspace + folder)) {
      if (++looked > limits.entries || found.length > limits.files || performance.now() - since > limits.milliseconds) {
        throw new FenceStop("AMC could not close all secret files in time, so the command did not start.");
      }
      assertReadableName(entry.name);
      const path = `${folder}/${entry.name}`;
      if (entry.isSymbolicLink()) continue;
      if (patterns.some(pattern => pattern.test(path))) found.push(workspace + path);
      else if (entry.isDirectory()) pending.push(path);
    }
  }
  return found;
}
function entries(folder: string) {
  try { return readdirSync(folder, { withFileTypes: true }); }
  catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return [];
    throw new FenceStop("AMC could not look into one of the folders here for secret files, so the command did not start.");
  }
}
