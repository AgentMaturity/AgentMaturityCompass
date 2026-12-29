/**
 * Opening and changing one instruction file of a folder. A file is asked for by its name in the list of
 * ./folderInstructions.ts, never by a path, so no other file of the computer can be read or written this way.
 */
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { guardrailsPart } from "../../guide/guideGenerator.js";
import { KEY_SHAPED_SECRET_TYPES, lineFinder, secretRegions } from "../../shield/redaction/redactSecrets.js";
import { changedMeanwhile, StepRefusal } from "../../studio/localOwner.js";
import { containedExists, isPlainRelativePath, writeContained } from "../../utils/containedFs.js";
import { sha256Hex } from "../../utils/hash.js";
import { plainLine } from "../../you/aboutYouText.js";
import { aboveFiles } from "./aboveFiles.js";
import { FILE_LIMIT, folderInstructions, kilobytes } from "./folderInstructions.js";
import { DEFAULT_MAX_INSTRUCTION_FILE_BYTES, readBoundedInstructionText } from "./instructionFiles.js";
import { switchInstructionFile } from "./instructionSwitches.js";

/** A file that is too long for an AI can still be opened here, to make it shorter. */
const MOST_BYTES = 512 * 1024;
/** What a person can begin on the page: one file for everybody, one for this copy of the folder. */
export const FIRST_FILES = ["AGENTS.md", "AGENTS.local.md"] as const;

export interface OpenedInstruction {
  readonly name: string;
  /** Checksum of the bytes as they stand on the disk. Null: the file does not exist yet. */
  readonly sha256: string | null;
  /** The words before AMC's own part, that part, and the words behind it. */
  readonly before: string;
  readonly amc: string | null;
  readonly after: string;
  /** False for a file that another one takes in, for one above this folder, and for a link. */
  readonly changeable: boolean;
}

const unknown = (): StepRefusal => new StepRefusal(404, "FILE_UNKNOWN", "This file is not in the list any more. Open the list again.");

const unreadable = (): StepRefusal => new StepRefusal(409, "FILE_UNREADABLE", "AMC cannot open this file here. It is a link, it is no text, or it is too long. Look at it in the folder itself.");

/** AMC's own part of a text. A mark that stands alone is no part: the person can take it out. */
function parts(name: string, text: string): Pick<OpenedInstruction, "before" | "amc" | "after"> {
  let part: { from: number; to: number } | null;
  try { part = guardrailsPart(name, text); } catch { part = null; }
  return part === null ? { before: text, amc: null, after: "" }
    : { before: text.slice(0, part.from), amc: text.slice(part.from, part.to), after: text.slice(part.to) };
}

/** What a first AGENTS.md starts with: the headings of `amc init --coding --kit` (src/setup/starterKit.ts). */
const FIRST_TEXT = `# Agent instructions

## Project

Write here what this project is and where its main parts are.

## Verify

Write here how to check that a piece of work is right.

## Escalate

Write here when an AI should stop and ask, and whom.
`;

const plainFile = (root: string, name: string): boolean => {
  const stat = lstatSync(join(root, name), { throwIfNoEntry: false });
  return stat?.isFile() === true && stat.nlink === 1 && isPlainRelativePath(name);
};

export function openInstruction(workspace: string, name: string): OpenedInstruction {
  const above = aboveFiles(workspace).find(file => file.name === name);
  if (above !== undefined) {
    if (above.sha256 === null) throw unreadable();
    return { name, sha256: above.sha256, before: above.content, amc: null, after: "", changeable: false };
  }
  const root = realpathSync(workspace), { files } = folderInstructions(workspace);
  const listed = files.find(file => file.name === name);
  if (listed === undefined && !files.some(file => file.takesIn.some(one => one.name === name))) {
    if (!(FIRST_FILES as readonly string[]).includes(name)) throw unknown();
    return { name, sha256: null, before: name === "AGENTS.md" ? FIRST_TEXT : "", amc: null, after: "", changeable: true };
  }
  // A link to another file of the list is that file.
  if (listed?.sameAs && !plainFile(root, name)) return openInstruction(workspace, listed.sameAs);
  const read = readBoundedInstructionText(root, name, MOST_BYTES);
  if (read === null || read.bytes > MOST_BYTES) {
    throw unreadable();
  }
  return { name, sha256: sha256Hex(read.content), ...parts(name, read.content), changeable: listed !== undefined && plainFile(root, name) };
}

export interface PlannedInstruction {
  readonly name: string;
  readonly before: string | null;
  readonly after: string;
  /** Writes it, when the file is still the one that the person read. */
  readonly run: () => void;
}

const amcPart = (): StepRefusal => new StepRefusal(409, "FILE_AMC_PART", "AMC wrote this part. Run `amc guide` to change it.");

function checked(name: string, text: string, now: string | null): string {
  // A text field gives back every line end as one character.
  const kept = now?.includes("\r\n") ? text.replace(/\r?\n/g, "\r\n") : text, bytes = Buffer.byteLength(kept, "utf8");
  if (bytes > DEFAULT_MAX_INSTRUCTION_FILE_BYTES) {
    throw new StepRefusal(409, "FILE_TOO_LONG", `It has ${kilobytes(bytes)}. An AI gets no instruction file above ${FILE_LIMIT}.`);
  }
  const [key] = secretRegions(kept, KEY_SHAPED_SECRET_TYPES);
  if (key !== undefined) {
    throw new StepRefusal(409, "FILE_HOLDS_KEY", `Line ${lineFinder(kept)(key.start)} holds what looks like a key. Every AI in this folder would read it. Take it out first.`);
  }
  let part: { from: number; to: number } | null;
  try { part = guardrailsPart(name, kept); } catch { throw amcPart(); }
  if ((part === null ? null : kept.slice(part.from, part.to)) !== parts(name, now ?? "").amc) throw amcPart();
  return kept;
}

/** Checks a change. Nothing is written before `run`. `read` is the checksum of the text that the person had opened. */
export function planInstruction(workspace: string, name: string, text: string, read: string | null): PlannedInstruction {
  const root = realpathSync(workspace);
  const now = (): OpenedInstruction => openInstruction(workspace, name);
  const same = (): void => {
    if (now().sha256 !== read) throw new StepRefusal(409, "FILE_CHANGED", "This file changed after you opened it. Copy your text, then open it again.");
  };
  const opened = now();
  if (!opened.changeable || opened.name !== name) throw new StepRefusal(409, "FILE_UNREADABLE", "AMC does not change this file here. Change it in the folder itself.");
  same();
  const kept = checked(name, text, opened.sha256 === null ? null : opened.before + (opened.amc ?? "") + opened.after);
  return { name, before: read, after: sha256Hex(kept), run: () => {
    same();
    try {
      const there = containedExists(root, name);
      writeContained(root, name, kept, there ? lstatSync(join(root, name)).mode & 0o777 : 0o644, there ? "replace" : "create");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw changedMeanwhile("FILE_CHANGED");
      throw new StepRefusal(409, "FILE_NOT_SAVED", "AMC could not write this file. Look at the rights of the folder, then try again.");
    }
  } };
}

const withoutDash = (line: string): string => plainLine(line).replace(/^[-*+] /, "");

/** One more line at the end of AGENTS.local.md, for a person who says "remember this, only in this folder". When it stands there already, `before` and `after` are the same. */
export function planLine(workspace: string, words: string): PlannedInstruction {
  const [, name] = FIRST_FILES, line = plainLine(words), { before, amc, after, sha256 } = openInstruction(workspace, name);
  if (line === "") throw new StepRefusal(400, "FILE_NOT_SAVED", "There are no words to keep. Write one short sentence.");
  const whole = `${before}${amc ?? ""}${after}`, text = whole.trimEnd();
  if (sha256 !== null && whole.split("\n").some(one => withoutDash(one) === withoutDash(line))) return { name, before: sha256, after: sha256, run: () => undefined };
  return planInstruction(workspace, name, `${text}${text === "" ? "" : "\n"}- ${line}\n`, sha256);
}

export interface PlannedSwitch { readonly name: string; readonly counts: boolean; /** Of the text that was decided about, for a file above this folder. */ readonly sha256?: string; /** False: it is so already. */ readonly changes: boolean; readonly run: () => void }

/** Leaves one file of the list out, or takes it back in. Checked before anything is written. `read`: the checksum of the text that the person saw. Null means the page supplied none. Only the terminal chooses by name. */
export function planSwitch(workspace: string, name: string, counts: boolean, read?: string | null): PlannedSwitch {
  const above = aboveFiles(workspace).find(one => one.name === name);
  if (above !== undefined) {
    const { sha256, state } = above;
    if (sha256 === null) throw unreadable();
    if (counts && read !== undefined && read !== sha256) throw new StepRefusal(409, "FILE_CHANGED", "This file changed after you opened it. Open the list again and read it once more.");
    return { name, counts, sha256, changes: counts ? state !== "counts" : state !== "off", run: () => {
      // The signed audit entry is written between planning and applying the choice.
      if (counts && aboveFiles(workspace).find(one => one.name === name)?.sha256 !== sha256) throw changedMeanwhile("FILE_CHANGED");
      switchInstructionFile(workspace, name, counts, sha256);
    } };
  }
  const file = folderInstructions(workspace).files.find(one => one.name === name);
  if (file === undefined) throw unknown();
  if (!counts && file.always) throw new StepRefusal(409, "FILE_ALWAYS_COUNTS", "AMC's rules for this folder stand in this file, so it always counts.");
  if (file.sameAs !== null) throw new StepRefusal(409, "FILE_SAME", `An AI gets this text through ${file.sameAs}. Switch that one.`);
  return { name, counts, changes: (file.state === "left-out") === counts, run: () => switchInstructionFile(workspace, name, counts) };
}
