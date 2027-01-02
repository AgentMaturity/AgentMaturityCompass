import { join } from "node:path";
import type { Command } from "commander";
import { folderInstructions, kilobytes, type AboveInstruction, type FolderInstruction } from "./prompt/context/folderInstructions.js";
import { FIRST_FILES, planLine, planSwitch } from "./prompt/context/folderInstructionEdit.js";
import { getMode } from "./mode/mode.js";
import { saveInstruction, saveSwitch } from "./studio/instructionSave.js";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { agentMarker } from "./vault/operatorContext.js";
import { KNOWN_ALREADY } from "./you/remember.js";

/**
 * `amc instructions`, and `/instructions` in a chat: the list of the page "What this folder tells the AI"
 * (docs/FOLDER_INSTRUCTIONS.md). `add` writes one line, `off` and `on`
 * leave a file out and take it back. For more, people at a terminal have their own editor.
 */
const OUT_WORDS: Partial<Record<FolderInstruction["state"], string>> = { waits: " (waits)", "left-out": " (left out)", "too-long": " (does not count)", "no-room": " (does not count)", unreadable: " (does not count)" };
function oneFile(workspace: string, { name, state, why, bytes, takesIn, notes }: FolderInstruction, place: number): string[] {
  return [`${place}. ${name}${state === "counts" ? `, ${kilobytes(bytes)}` : ""}${OUT_WORDS[state] ?? ""}`, `   ${join(workspace, name)}`,
    ...(why === null ? [] : [`   ${why}`]), ...takesIn.map(file => `   Takes in ${file.name}, ${kilobytes(file.bytes)}.`), ...notes.map(note => `   ${note}`)];
}

/** The files above this folder in its repository. Each one is off until somebody read it and switched it on. */
function aboveLines(workspace: string, above: readonly AboveInstruction[]): string[] {
  if (above.length === 0) return [];
  const off = above.filter(({ state }) => ["off", "new", "changed"].includes(state));
  return ["", "From above this folder, in the same repository. The files of this folder win over them.",
    ...above.flatMap(({ name, state, why, bytes, notes }) => [`- ${name}${state === "counts" ? `, ${kilobytes(bytes)}` : " (off)"}`, `   ${join(workspace, name)}`, ...(why === null ? [] : [`   ${why}`]), ...notes.map(note => `   ${note}`)]),
    ...(off.length === 0 ? [] : [`Read a file first. When you agree with it: amc instructions on ${off[0]!.name}`])];
}

export function instructionLines(workspace: string): string[] {
  const { organisation, files, above: higher, trusted, why, findings, switchesBroken } = folderInstructions(workspace);
  const above = organisation === null ? [] : ["Your organisation tells every AI on this computer this, before anything else. Nobody can change it here.", ...organisation.split("\n").map(line => `   | ${line}`), ""];
  if (files.length === 0) return [...above, higher.some(({ state }) => state === "counts") ? "This folder has no instruction file of its own yet." : "This folder tells the AI nothing yet.", `Write a file with one of these names: ${FIRST_FILES.join(", ")}. An AI that works here reads it before your question.`, ...aboveLines(workspace, higher)].map(escapeTerminalControls);
  return [
    ...above,
    "An AI that works in this folder reads these files before your question. When two of them disagree, the lower one wins.",
    ...(trusted ? [] : [`These files do not count yet. ${why} Read them first. When you agree with them: amc trust workspace`]),
    ...(switchesBroken ? ["Files were left out here, but the signature of that list is not good. So every file counts."] : []),
    ...files.flatMap((file, index) => oneFile(workspace, file, index + 1)),
    ...findings.map(text => `Look at this: ${text}`),
    ...aboveLines(workspace, higher)
  ].map(escapeTerminalControls);
}

const NAMED = 3;
const some = (names: readonly string[]): string => names.length <= NAMED + 1 ? names.join(", ") : `${names.slice(0, NAMED).join(", ")} and ${names.length - NAMED} more`;
/** What a chat in the terminal says at its start, when its AI works with the folder: which files it gets, and which one does not count. */
export function instructionNote(workspace: string): string[] {
  const { organisation, files, above: higher, trusted } = folderInstructions(workspace), named = (states: readonly FolderInstruction["state"][]): string[] => files.filter(({ state }) => states.includes(state)).map(({ name }) => name);
  const asks = higher.some(({ state }) => state === "new" || state === "changed"), taken = higher.filter(({ state }) => state === "counts").map(({ name }) => name);
  const above = [...(organisation === null ? [] : ["The AI also gets a text of your organisation. /instructions shows it."]),
    ...(asks ? ["The repository has instructions above this folder, and they are off. /instructions shows them."] : [])];
  if (files.length === 0 && taken.length === 0) return above.map(escapeTerminalControls);
  if (!trusted) return [...above, "The instruction files of this folder do not count until you trust it. /instructions shows them, and /trust lets them count."];
  const goes = [...taken, ...named(["counts"])], out = named(["too-long", "no-room", "unreadable"]);
  return [...above, `${goes.length === 0 ? "No instruction file of this folder counts." : `The AI gets the instruction files of this folder: ${some(goes)}.`}${
    out.length === 0 ? "" : ` ${out.length === 1 ? "This one does" : "These do"} not count: ${some(out)}.`} /instructions shows them.`].map(escapeTerminalControls);
}

export function registerInstructionsCommands(program: Command): void {
  /** Runs it for the folder of this terminal and prints the answer, or what went wrong. */
  const answer = async (work: (workspace: string) => string | Promise<string>): Promise<void> => {
    try { console.log(await work(process.cwd())); } catch (error) {
      console.error(escapeTerminalControls(toErrorMessage(error)));
      process.exitCode = 1;
    }
  };
  const instructions = program.command("instructions").description("Show which instruction files of this folder count for an AI, and why one does not").option("--json", "JSON output")
    .action(({ json }: { json?: boolean }) => answer(workspace => json ? JSON.stringify(folderInstructions(workspace), null, 2) : instructionLines(workspace).join("\n")));
  /** The two things a person changes here: never an AI, and never while AMC runs for agents. */
  const owner = (work: (workspace: string) => Promise<string>): Promise<void> => answer(workspace => {
    if (agentMarker() !== null || getMode(workspace) === "agent") throw new Error("An AI agent runs this command, so AMC changed nothing. Type it in your own terminal, in owner mode.");
    return work(workspace);
  });
  instructions.command("add <sentence...>").description("Add one line to AGENTS.local.md, for every AI that works in this folder")
    .action((words: string[]) => owner(async workspace => {
      const plan = planLine(workspace, words.join(" "));
      await saveInstruction(workspace, plan, { by: "terminal" });
      const known = plan.before === plan.after, { trusted } = folderInstructions(workspace);
      const first = known ? KNOWN_ALREADY : `Kept in ${plan.name}.`;
      if (!trusted) return `${first} It counts after you trust this folder: amc trust workspace`;
      return known ? first : `${first} Every AI that works in this folder gets it from its next step on.`;
    }));
  const choose = (name: string, counts: boolean, said: string): Promise<void> => owner(async workspace => {
    await saveSwitch(workspace, planSwitch(workspace, name, counts), { by: "terminal" });
    return escapeTerminalControls(`${name} ${said}`);
  });
  instructions.command("off <file>").description("Leave one instruction file out, so that no AI gets it")
    .action((name: string) => choose(name, false, `is left out. To let it count again: amc instructions on ${name}`));
  instructions.command("on <file>").description("Let an instruction file count again").action((name: string) => choose(name, true, "counts again."));
}
