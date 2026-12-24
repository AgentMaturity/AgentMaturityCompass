import { join } from "node:path";
import type { Command } from "commander";
import { folderInstructions, kilobytes, type FolderInstruction } from "./prompt/context/folderInstructions.js";
import { FIRST_FILES, planLine } from "./prompt/context/folderInstructionEdit.js";
import { getMode } from "./mode/mode.js";
import { saveInstruction } from "./studio/instructionSave.js";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { agentMarker } from "./vault/operatorContext.js";

/**
 * `amc instructions`, and `/instructions` in a chat: the list of the page "What this folder tells the AI"
 * (docs/FOLDER_INSTRUCTIONS.md). `amc instructions add` writes one line. For more, people at a terminal have their own editor.
 */
function oneFile(workspace: string, { name, state, why, bytes, takesIn, notes }: FolderInstruction, place: number): string[] {
  return [`${place}. ${name}${state === "counts" ? `, ${kilobytes(bytes)}` : ""}${state === "counts" || state === "same" ? "" : " (does not count)"}`, `   ${join(workspace, name)}`,
    ...(why === null ? [] : [`   ${why}`]), ...takesIn.map(file => `   Takes in ${file.name}, ${kilobytes(file.bytes)}.`), ...notes.map(note => `   ${note}`)];
}

export function instructionLines(workspace: string): string[] {
  const { files, trusted, why, findings } = folderInstructions(workspace);
  if (files.length === 0) return ["This folder tells the AI nothing yet.", `Write a file with one of these names: ${FIRST_FILES.join(", ")}. An AI that works here reads it before your question.`];
  return [
    "An AI that works in this folder reads these files before your question. When two of them disagree, the lower one wins.",
    ...(trusted ? [] : [`These files do not count yet. ${why} Read them first. When you agree with them: amc trust workspace`]),
    ...files.flatMap((file, index) => oneFile(workspace, file, index + 1)),
    ...findings.map(text => `Look at this: ${text}`)
  ].map(escapeTerminalControls);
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
  instructions.command("add <sentence...>").description("Add one line to AGENTS.local.md, for every AI that works in this folder")
    .action((words: string[]) => answer(async workspace => {
      if (agentMarker() !== null || getMode(workspace) === "agent") throw new Error("An AI agent runs this command, so AMC changed nothing. Type it in your own terminal, in owner mode.");
      const plan = planLine(workspace, words.join(" "));
      await saveInstruction(workspace, plan, { by: "terminal" });
      return `Kept in ${plan.name}. ${folderInstructions(workspace).trusted ? "Every AI that works in this folder gets it from its next step on." : "It counts after you trust this folder: amc trust workspace"}`;
    }));
}
