import { closeSync, constants, fstatSync, lstatSync, openSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { readRegularFile } from "../../tools/builtin/fsRegularFile.js";
import { withPinnedDirectory } from "../../tools/builtin/pinnedDirectory.js";
import type { PinnedJob } from "../../tools/builtin/pinnedWriteHelper.js";

type Root = PinnedJob["root"];
const idOf = (stat: { dev: bigint; ino: bigint }): string => `${stat.dev}:${stat.ino}`;
const changed = () => Object.assign(new Error("File changed location after ToolHub path validation."), { code: "ESTALE" });

function parts(root: Root, path: string): string[] {
  const suffix = relative(root.path, path);
  if (!suffix) return [];
  const names = suffix.split(sep);
  if (isAbsolute(suffix) || names.some(part => !part || part === "." || part === "..")) throw changed();
  return names;
}

/** Capture directory and leaf identities without following the last component of any observation. */
export function readBinding(root: Root, path: string): { folders: (string | null)[]; identity: string | null } {
  const names = parts(root, path), folders: (string | null)[] = [];
  let prefix = root.path;
  function identity(candidate: string, directory: boolean): string | null {
    let stat;
    try { stat = lstatSync(candidate, { bigint: true }); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return null;
      throw error;
    }
    return (directory ? stat.isDirectory() : stat.isFile()) ? idOf(stat) : null;
  }
  for (const part of names.slice(0, -1)) {
    prefix = join(prefix, part);
    folders.push(identity(prefix, true));
  }
  return { folders, identity: identity(path, false) };
}

export interface PinnedRead {
  root: Root; path: string; folders: readonly (string | null)[]; identity: string | null; end: string;
}

/** What the child does with the checked leaf, inside the held folder: by default, read its requested prefix. */
export type LeafVisit = (leaf: string, identity: string | null) => Buffer;

/** For a dedicated child. Its cwd is the root or the preceding verified directory at every step. */
export function readInPinnedDirectory(job: PinnedRead, visit?: LeafVisit): Buffer {
  const names = parts(job.root, job.path), leaf = names.pop() ?? ".";
  if (names.length !== job.folders.length || job.identity === undefined) throw changed();
  let index = 0, held: number | undefined;
  const confirmEntered = (): void => {
    if (held === undefined) return;
    if (idOf(statSync(".", { bigint: true })) !== idOf(fstatSync(held, { bigint: true }))) throw changed();
    closeSync(held); held = undefined;
  };
  try {
    return withPinnedDirectory(job.root.path, names, false, () => {
      confirmEntered();
      return visit === undefined ? readRegularFile(`./${leaf}`, Number(job.end), job.identity) : visit(`./${leaf}`, job.identity);
    }, { rootIdentity: { dev: BigInt(job.root.dev), ino: BigInt(job.root.ino) }, restore: false,
      beforeStep: (_step, folder) => {
        confirmEntered();
        held = openSync(`./${folder}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        if (idOf(fstatSync(held, { bigint: true })) !== job.folders[index++]) throw changed();
      } });
  } finally { if (held !== undefined) closeSync(held); }
}
