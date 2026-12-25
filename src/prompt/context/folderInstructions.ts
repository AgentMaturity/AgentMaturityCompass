/**
 * What a folder tells the AIs that work in it, for a person: every instruction file in the order in which an AI gets them,
 * with one plain sentence where a file does not count. The page "What this folder tells the AI", `amc instructions` and the
 * line under the first answer of a chat read this one list. It is the list of a run (./instructionFiles.ts), not a second one.
 */
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { instructionFindings } from "../../harness/harnessAudit.js";
import { folderContentVerdict } from "../../security/workspaceTrust.js";
import { describeUntrustedFindings } from "../../shield/injection/untrustedTextScan.js";
import { resolveInstructionImports } from "./instructionImports.js";
import {
  DEFAULT_MAX_INSTRUCTION_FILE_BYTES, DEFAULT_MAX_INSTRUCTION_TOTAL_BYTES, loadInstructionFiles,
  type InstructionLoad, type InstructionOmission, type LoadedInstruction
} from "./instructionFiles.js";
import { instructionCandidates, RULES_BELOW } from "./instructionPrecedence.js";
import { organisationText } from "./organisationContext.js";
import { scanInstructionLoad, sentOnce } from "./instructionsContext.js";
import { aboveFiles } from "./aboveFiles.js";
import { holdsAmcPart, leftOutFiles } from "./instructionSwitches.js";
import { RULE_FOLDERS, ruleFiles, type RuleFiles } from "./ruleFiles.js";

/** `waits`: a rule for some files, before an AI opened one of them. `left-out`: an owner switched it off. */
type FolderInstructionState = "counts" | "waits" | "left-out" | "too-long" | "no-room" | "same" | "unreadable";

export interface FolderInstruction {
  readonly name: string;
  readonly state: FolderInstructionState;
  /** Why it does not count, for a person. Null when it counts. */
  readonly why: string | null;
  /** AMC's own rules stand in it, so nobody can leave it out. */
  readonly always: boolean;
  /** With the state `same`: the file that holds the same text and counts. */
  readonly sameAs: string | null;
  readonly bytes: number;
  /** Of the exact text that an AI gets. Null when no AI gets it. */
  readonly sha256: string | null;
  /** The files that it brings along with an `@name` line. */
  readonly takesIn: readonly { readonly name: string; readonly bytes: number; readonly sha256: string }[];
  /** What a person should look at although the file counts. */
  readonly notes: readonly string[];
}

/** A file above this folder in the same repository. It counts only after an owner switched on this very text. */
export interface AboveInstruction {
  readonly name: string;
  readonly folder: string;
  readonly state: "counts" | "off" | "new" | "changed" | "no-room" | "too-long" | "unreadable";
  readonly why: string | null;
  readonly bytes: number;
  /** Of the text as it is now. Whoever switches it on decides about this text. */
  readonly sha256: string | null;
  readonly notes: readonly string[];
}

export interface FolderInstructions {
  /** The words that an organisation gives every AI on this computer, before these files and in every folder. Null: there are none. */
  readonly organisation: string | null;
  /** Whether a person trusted this folder on this computer. Until then no AI gets one of these files. */
  readonly trusted: boolean;
  readonly why: string | null;
  /** An owner left files out, and the signature of that list is not good. So every file counts. */
  readonly switchesBroken: boolean;
  /** The files above this folder, up to the top of its Git repository. Weakest first, and all weaker than `files`. */
  readonly above: readonly AboveInstruction[];
  /** Weakest first, as an AI gets them. */
  readonly files: readonly FolderInstruction[];
  /** Findings of `amc harness audit` about these files together. */
  readonly findings: readonly string[];
  readonly searched: readonly string[];
  readonly limits: { readonly fileBytes: number; readonly allBytes: number };
}

export const kilobytes = (bytes: number): string => `${Math.ceil(bytes / 1024)} KB`;
export const FILE_LIMIT = kilobytes(DEFAULT_MAX_INSTRUCTION_FILE_BYTES);
const ALL_LIMIT = kilobytes(DEFAULT_MAX_INSTRUCTION_TOTAL_BYTES);

const NOT_TRUSTED = "Nobody trusted this folder on this computer yet.";
const NO_TRUST_LIST = "AMC cannot read its list of trusted folders on this computer.";

const sizeOf = (path: string): number => {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat?.isFile() === true ? stat.size : 0;
};

function whyLeftOut({ reason }: InstructionOmission, bytes: number): Pick<FolderInstruction, "state" | "why"> {
  if (reason === "oversize") return { state: "too-long", why: `It has ${kilobytes(bytes)}, and the limit is ${FILE_LIMIT}.` };
  if (reason === "over-budget") return { state: "no-room", why: `All files together may have ${ALL_LIMIT}, and the files below it come first.` };
  return { state: "unreadable", why: "AMC cannot read it as a text file. A link that leads somewhere else does not count either." };
}

/** An `@name` of this file that brought nothing along. */
function missing(workspace: string, file: LoadedInstruction): string[] {
  const { omitted } = resolveInstructionImports({ workspace, importedBy: file.candidate.displayPath, content: file.content,
    maxFileBytes: DEFAULT_MAX_INSTRUCTION_FILE_BYTES, maxTotalBytes: DEFAULT_MAX_INSTRUCTION_TOTAL_BYTES });
  return omitted.map(({ displayPath, reason, detail }) => {
    const target = displayPath.split(" → @").at(-1)!;
    if (reason === "unreadable") return `It asks for ${target}, and AMC finds no such text file.`;
    if (reason === "import-limit") return "It asks for more files than AMC takes in with one file. The AI gets the first ones.";
    const why = detail.split("; ").at(-1)!;
    return `It asks for ${target}, and AMC does not take it in: ${why}.`;
  });
}

function counted(workspace: string, file: LoadedInstruction, planted: ReadonlyMap<string, string>): FolderInstruction {
  const looksPlanted = [file.candidate.displayPath, ...file.imports.map(one => one.displayPath)].flatMap(name => {
    const found = planted.get(name);
    return found === undefined ? [] : [`${name === file.candidate.displayPath ? "This" : name} looks like planted text: ${found}. An AI gets it as information, not as an instruction.`];
  });
  return { name: file.candidate.displayPath, state: "counts", why: null, always: holdsAmcPart(file.candidate.displayPath, file.content), sameAs: null, bytes: file.bytes, sha256: file.sha256,
    takesIn: file.imports.map(({ displayPath, bytes, sha256 }) => ({ name: displayPath, bytes, sha256 })), notes: [...looksPlanted, ...missing(workspace, file)] };
}

/** Words of ./ruleFiles.ts as a sentence of their own. */
const sentence = (words: string): string => `${words[0]!.toUpperCase()}${words.slice(1)}.`;

function entry(workspace: string, name: string, load: InstructionLoad, planted: ReadonlyMap<string, string>, rules: RuleFiles): FolderInstruction[] {
  const file = load.included.find(one => one.candidate.displayPath === name), same = load.duplicates.find(one => one.displayPath === name);
  if (file !== undefined && same === undefined) return [counted(workspace, file, planted)];
  const bytes = file?.bytes ?? sizeOf(join(workspace, name)), leftOut = load.leftOut ?? [];
  const state = ((): Pick<FolderInstruction, "state" | "why"> | null => {
    if (leftOut.includes(name)) return { state: "left-out", why: "An owner left it out, so no AI gets it." };
    if (same !== undefined) return leftOut.includes(same.duplicateOf) ? { state: "left-out", why: `It leads to ${same.duplicateOf}, and an owner left that out.` }
      : { state: "same", why: `The same text as ${same.duplicateOf}, so an AI gets it once.` };
    const problem = rules.problems.find(one => one.name === name);
    if (problem !== undefined) return { state: "unreadable", why: sentence(problem.why) };
    const omitted = load.omitted.find(one => one.displayPath === name);
    if (omitted !== undefined) return whyLeftOut(omitted, bytes);
    const paths = rules.files.find(one => one.name === name)?.paths ?? null;
    return paths === null ? null : { state: "waits", why: `Counts as soon as an AI opens a file like ${paths.join(" or ")}.` };
  })();
  return state === null ? [] : [{ name, ...state, always: false, sameAs: same?.duplicateOf ?? null, bytes, sha256: null, takesIn: [], notes: [] }];
}

const ABOVE_WHY: Readonly<Record<AboveInstruction["state"], string | null>> = {
  counts: null, off: "It is switched off.", new: "It comes from outside this folder, so it is off until you switch it on.", changed: "Its text changed after somebody switched it on. Read it again, then switch it on.",
  "no-room": `All files together may have ${ALL_LIMIT}, and the files of this folder come first.`, "too-long": `The limit is ${FILE_LIMIT}.`, unreadable: "AMC cannot read it as a text file. A link does not count here."
};
const aboveList = (root: string, load: InstructionLoad): AboveInstruction[] => aboveFiles(root).map(({ name, folder, state: now, bytes, sha256, notes }) => {
  const state = now === "counts" && !load.included.some(one => one.candidate.displayPath === name) ? "no-room" : now;
  return { name, folder, state, why: ABOVE_WHY[state], bytes, sha256, notes };
});

/** Reads the folder now. It changes nothing and does not trust the folder. */
export function folderInstructions(workspace: string): FolderInstructions {
  const load = loadInstructionFiles({ workspace, workspaceOnly: true }), root = realpathSync(workspace);
  const planted = new Map(scanInstructionLoad(load).map(source => [source.location, describeUntrustedFindings(source.findings.map(({ category, line }) => ({ category, line })))]));
  const shown = { ...load, duplicates: sentOnce(load).duplicates };
  const searched = instructionCandidates({ workspace, workspaceOnly: true }).map(one => one.displayPath), at = searched.indexOf(RULES_BELOW);
  const rules = ruleFiles(root), names = [...searched.slice(0, at), ...rules.files.map(one => one.name), ...rules.problems.map(one => one.name), ...searched.slice(at)];
  const verdict = folderContentVerdict(workspace);
  return {
    organisation: organisationText(),
    trusted: verdict.loaded, why: verdict.loaded ? null : verdict.reason === "store-unreadable" ? NO_TRUST_LIST : NOT_TRUSTED,
    switchesBroken: leftOutFiles(root).broken,
    above: aboveList(root, load),
    files: names.flatMap(name => entry(root, name, shown, planted, rules)),
    // A file that was left out has its own sentence in the list.
    findings: instructionFindings(workspace, undefined, []).filter(one => one.code !== "instruction-file-omitted").map(one => one.detail),
    searched: [...searched.slice(0, at), ...RULE_FOLDERS.map(folder => `${folder}/*.md`), ...searched.slice(at)], limits: { fileBytes: DEFAULT_MAX_INSTRUCTION_FILE_BYTES, allBytes: DEFAULT_MAX_INSTRUCTION_TOTAL_BYTES }
  };
}
