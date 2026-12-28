/** Where the copies of a folder stand, and which file of the folder a file in a copy is (src/toolhub/folderCopy.ts makes them). */
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

/** From the top of the folder. */
export const COPIES = ".agents/copies";
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
export const isCopyName = (name: string): boolean => NAME.test(name);
/** From the top of the folder. */
export const copyPlace = (name: string): string => `${COPIES}/${name}`;
/** The folder of the copy itself. */
export const copyTop = (workspace: string, name: string): string => join(workspace, COPIES, name);

/** The branch that AMC makes for a copy. */
export const branchOf = (name: string): string => `amc/${name}`;

const is = (path: string, what: "isDirectory" | "isFile"): boolean => lstatSync(path, { throwIfNoEntry: false })?.[what]() === true;
/** The entry that Git keeps for this copy in the Git folder, or null. It has to name exactly this copy, and no link is followed. */
export function copyEntry(workspace: string, name: string): string | null {
  // Git writes the path in the letters of the disk.
  const root = realpathSync.native(workspace), entries = join(root, ".git", "worktrees"), top = join(copyTop(root, name), ".git");
  if (!isCopyName(name) || !is(join(root, ".git"), "isDirectory") || !is(entries, "isDirectory")) return null;
  return readdirSync(entries).map((one) => join(entries, one)).find((entry) => is(entry, "isDirectory") && is(join(entry, "gitdir"), "isFile") && readFileSync(join(entry, "gitdir"), "utf8").trim() === top) ?? null;
}

const IN_A_COPY = /^(?:\.\/)?\.agents\/copies\/([^/]+)\/(.+)$/i;
/** The name that a file in a copy has in the folder, or null for every other file. Both names count from the top. */
export const nameInFolder = (path: string): string | null => IN_A_COPY.exec(path)?.[2] ?? null;
/** The name in a question to a person: `plan.txt, in the copy tea`. A file that is in no copy keeps its name. */
export const nameInWords = (path: string): string => { const [, copy, name] = IN_A_COPY.exec(path) ?? []; return copy === undefined ? path : `${name}, in the copy ${copy}`; };

/** A file of the record, as the person of the chat reads it: from the top of the copy that the chat works in, if in any. */
export const nameInChat = (folderCopy: string | undefined, path: string): string => {
  const top = folderCopy === undefined ? null : `${copyPlace(folderCopy)}/`;
  return top !== null && path.startsWith(top) ? path.slice(top.length) : path;
};

/** The names of the copies that stand there now. */
export function copyNames(workspace: string): string[] {
  try { return readdirSync(join(workspace, COPIES)).filter(isCopyName); } catch { return []; } // no copy was ever made here
}

/** A place of the folder together with the same place in every copy that stands there now. All of them count from the top. */
export const inEachCopy = (workspace: string, place: string): string[] => [place, ...copyNames(workspace).map((name) => join(COPIES, name, place))];
