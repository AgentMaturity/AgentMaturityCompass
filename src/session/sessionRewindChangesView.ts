/** The changed files as a person reads them in a terminal: one line for each file, and below it its lines with their numbers. */
import chalk from "chalk";
import { escapeTerminalControls, oneLineText } from "../utils/terminalEscape.js";
import type { ChangedFile, SessionChanges } from "./sessionRewindChanges.js";

const KIND = { new: "new", changed: "", removed: "removed" } as const;
const shown = (text: string): string => escapeTerminalControls(text.replace(/\r$/, "").replaceAll("\t", "    "));

/** "+12 −3", or null where the count is not known. */
function counted({ added, removed }: Pick<ChangedFile, "added" | "removed">): string | null {
  return added === null || removed === null ? null : [added > 0 || removed === 0 ? chalk.green(`+${added}`) : "", removed > 0 ? chalk.red(`−${removed}`) : ""].filter(Boolean).join(" ");
}

function lineRows(text: string): string[] {
  let old = 0, now = 0, parts = 0;
  return text.split("\n").flatMap((line) => {
    const part = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (part !== null) { old = Number(part[1]); now = Number(part[2]); parts += 1; return parts === 1 ? [] : [chalk.dim("     ⋯")]; }
    const words = shown(line.slice(1)), row = (number: number, sign: string): string => `${String(number).padStart(6)} ${sign} ${words}`;
    if (line.startsWith("+")) return [chalk.green(row(now++, "+"))];
    if (line.startsWith("-")) return [chalk.red(row(old++, "-"))];
    if (line.startsWith("\\")) return [chalk.dim("         (no new line at the end of the file)")];
    old += 1;
    return [chalk.dim(row(now++, " "))];
  });
}

function fileLines(file: ChangedFile): string[] {
  const about = [KIND[file.kind], counted(file) ?? (file.cut ? "many lines" : "")].filter(Boolean).join(" · ");
  return [`${chalk.bold(oneLineText(file.path, 1000))}${about === "" ? "" : `  ${about}`}`, ...(file.why === null ? [] : [chalk.dim(`  ${file.why}`)]),
    ...(file.edits ? [chalk.dim("  The file changed again since. These are the single changes of the AI, one after the other.")] : []),
    ...(file.text === null ? [] : lineRows(file.text)), ...(file.cut ? [chalk.dim("  More lines changed than AMC shows here. Open the file to see them all.")] : [])];
}

export const allFiles = (files: readonly ChangedFile[]): string[] => files.flatMap((file) => [...fileLines(file), ""]);

/** @param gitWay the command that shows the open changes of the Git folder, in the place where the person is. */
export function changesView(changes: SessionChanges, gitWay: string, chatWay: string): string[] {
  const { answer, files, otherSteps, copyOf } = changes, what = answer === null ? "this chat" : `answer ${answer}`;
  const head = files.length === 0 ? `${answer === null ? "This chat" : `Answer ${answer}`} changed no file with AMC's file tools.${answer !== null && changes.answers > 1 ? ` The whole chat: ${chatWay}` : ""}`
    : `What ${what} changed: ${files.length === 1 ? "1 file" : `${files.length} files`}`;
  return [head, ...(files.length === 0 ? [] : ["", ...allFiles(files)]),
    ...(answer !== null || copyOf === null ? [] : [`This chat is a copy. What changed before the copy stands in the chat it comes from: amc session changes ${copyOf}`]),
    ...(otherSteps === 0 ? [] : [`The AI also took ${otherSteps === 1 ? "1 other step" : `${otherSteps} other steps`} there, such as a command or a helper. What these changed is not in this list. ${gitWay} shows all open changes of a Git folder.`])];
}
