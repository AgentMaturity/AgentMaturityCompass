import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { StartingFileKeptError, UnreadableFileError } from "./readWholeFile.js";
import { STARTING_TEXTS } from "./startingTexts.js";
import { sha256Hex } from "./hash.js";

/**
 * Asked by every command that starts a settings file, before it writes anything. The file may be written when it is not
 * there, when it holds `next` already, or when it holds a text that AMC itself starts with, in this version or an earlier
 * one. With other words in it, it is the owner's and stays. `change` is the command that puts an edited file in force,
 * `own` are further texts of AMC that hold a value of this workspace, such as an id, and so cannot stand in the list.
 */
export function assertStartingFile(workspace: string, path: string, next: Uint8Array | string, change?: string, own: readonly string[] = []): void {
  const file = relative(workspace, path).replaceAll("\\", "/");
  let there: Buffer;
  try {
    there = readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new UnreadableFileError(file, "it cannot be opened", error);
  }
  if (there.equals(Buffer.from(next)) || own.includes(there.toString("utf8")) || STARTING_TEXTS[file]?.includes(sha256Hex(there))) return;
  throw new StartingFileKeptError(file, `${change === undefined ? "" : `Change it there, then sign it with \`${change}\`. ${change.includes(" --file ") ? "That keeps its settings, not its comments. " : ""}`}To begin again with AMC's own text, move the file away first.`);
}
