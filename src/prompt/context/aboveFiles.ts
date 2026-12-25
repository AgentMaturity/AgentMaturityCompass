/**
 * The instruction files above this folder, up to the top of the same Git repository. A person who opens one part of a large
 * repository trusted that part, not what lies above it. So a file above counts only when an owner switched on exactly this
 * text (./instructionSwitches.ts). A text that changed asks again. Never above the folder that holds `.git`, never the home
 * folder, never a link, and an `@name` line in such a file stays a line of text.
 */
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix } from "node:path";
import { describeUntrustedFindings, scanUntrustedText } from "../../shield/injection/untrustedTextScan.js";
import { sha256Hex } from "../../utils/hash.js";
import { DEFAULT_MAX_INSTRUCTION_FILE_BYTES, readBoundedInstructionText } from "./instructionFiles.js";
import { FOLDER_FILE_NAMES } from "./instructionPrecedence.js";
import { leftOutFiles } from "./instructionSwitches.js";

/** `new`: nobody decided about it yet. `changed`: it was switched on, and its text is another one now. */
type AboveState = "counts" | "off" | "new" | "changed" | "too-long" | "unreadable";

export interface AboveFile {
  /** Seen from this folder: `../AGENTS.md`. */
  readonly name: string;
  readonly fileName: string;
  /** The folder in which it lies, by its own name. */
  readonly folder: string;
  readonly state: AboveState;
  readonly bytes: number;
  /** Of the exact text. Null when AMC cannot read it. */
  readonly sha256: string | null;
  readonly content: string;
  readonly notes: readonly string[];
}

/** A folder that lies deeper than this in its repository gets nothing from above. */
const MOST_FOLDERS = 16;

/** The folders above this one, nearest first, up to the one that holds `.git`. None outside a repository. */
function foldersAbove(root: string): string[] {
  const isTop = (folder: string): boolean => lstatSync(join(folder, ".git"), { throwIfNoEntry: false }) !== undefined;
  let home: string;
  try { home = realpathSync(homedir()); } catch { return []; }
  const found: string[] = [];
  for (let folder = root; !isTop(folder);) {
    const above = dirname(folder);
    if (above === folder || above === home || found.length === MOST_FOLDERS) return [];
    found.push(folder = above);
  }
  return found;
}

/** Weakest first: the top of the repository, then nearer ones. */
export function aboveFiles(workspace: string): readonly AboveFile[] {
  try {
    const root = realpathSync(workspace), { above } = leftOutFiles(root);
    return foldersAbove(root).map((path, index) => ({ path, up: "../".repeat(index + 1) })).reverse().flatMap(({ path, up }) => FOLDER_FILE_NAMES.flatMap((fileName): AboveFile[] => {
      const at = join(path, fileName), stat = lstatSync(at, { throwIfNoEntry: false });
      // `CLAUDE.md` is often a link to the `AGENTS.md` beside it, and that one stands in this list already.
      if (stat === undefined || (stat.isSymbolicLink() && FOLDER_FILE_NAMES.includes(readlinkSync(at)))) return [];
      const one = { name: `${up}${fileName}`, fileName, folder: posix.basename(path), bytes: stat.size, sha256: null, content: "", notes: [] };
      if (!stat.isFile() || stat.nlink !== 1) return [{ ...one, state: "unreadable" }];
      const read = readBoundedInstructionText(path, fileName, DEFAULT_MAX_INSTRUCTION_FILE_BYTES);
      if (read === null || read.links !== 1) return [{ ...one, state: "unreadable" }];
      if (read.bytes > DEFAULT_MAX_INSTRUCTION_FILE_BYTES) return [{ ...one, bytes: read.bytes, state: "too-long" }];
      const sha256 = sha256Hex(read.content), said = above.get(one.name), findings = scanUntrustedText(read.content, "context-file");
      return [{ ...one, bytes: read.bytes, sha256, content: read.content, state: said === undefined ? "new" : !said.counts ? "off" : said.sha256 === sha256 ? "counts" : "changed",
        notes: findings.length === 0 ? [] : [`This looks like planted text: ${describeUntrustedFindings(findings)}. An AI gets it as information, not as an instruction.`] }];
    }));
  } catch { return []; }
}
