/**
 * "Let it look around without asking": whether a command only looks at this folder. AMC has to read the whole line. Each
 * program in it can change and send nothing, each option is on the short list of that program, and each word that may be
 * a file lies in this folder, also behind a link, and is not closed. One word that AMC cannot place, and it asks.
 */
import { existsSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { commandRulesCoverCommand, commandRuleWords, readShellCommand, type JudgedCommand, type ShellCommandReading } from "../enforce/shellCommandJudge.js";
import { argumentReach, localProgram } from "../enforce/untrustedInputGuard.js";
import { PROTECTED_DENY_GLOBS, SECRET_PATHS } from "../toolhub/closedPaths.js";
import { loadVerifiedToolsConfigSnapshot, pathAllowedByPatterns } from "../toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { closedIn, LOOKING } from "./keptNames.js";

/** They print names, or what stands in files. `git` is none of them: only its exact lines in LOOKING are. */
export const LOOKING_PROGRAMS: readonly string[] = ["cat", "cmp", "cut", "diff", "du", "file", "grep", "head", "ls", "pwd", "stat", "tail", "wc", "which"];

/** Whether this is such a program, with options that AMC knows. It changes and sends nothing, whatever its other words say. */
export const readsOnly = ([program = "", ...rest]: readonly string[]): boolean => LOOKING_PROGRAMS.includes(basename(program)) && localProgram(program, rest);

/** The commands of a line that AMC read whole. A command that another one starts (`env ls`) makes the reading longer than the line. */
export const wholeLine = ({ unread, commands, plan }: ShellCommandReading): readonly JudgedCommand[] => unread === null && commands.length === plan.segments.length ? commands : [];

/** The words that may name a file: all but the options, and every one after `--`. */
const names = (words: readonly string[]): readonly string[] => { const end = words.indexOf("--"); return words.filter((word, at) => (end !== -1 && at > end) || !word.startsWith("-")); };

/**
 * `grep -r` opens every file below a folder, and an address in Git's own folder can hold a password.
 * ponytail: it sees Git's folder at the top of what grep reads. A walk of the whole folder would find one further down.
 */
const readsGit = (workspace: string, [program = "", ...rest]: readonly string[]): boolean => {
  if (basename(program) !== "grep" || !rest.some((word) => /^-\w*r/.test(word))) return false;
  const places = names(rest).slice(1).map((word) => resolve(workspace, word)).filter((path) => existsSync(path));
  return (places.length > 0 ? places : [workspace]).some((place) => existsSync(join(place, ".git")));
};

const isFolder = (path: string): boolean => { try { return statSync(path).isDirectory(); } catch { return false; } };

/** Which commands of one line only look. After a step into another folder AMC cannot say which file a word means. */
export function looksOf(workspace: string, list: ToolsConfig, commands: readonly JudgedCommand[]): readonly boolean[] {
  const closed = [...PROTECTED_DENY_GLOBS, ...SECRET_PATHS, ...closedIn(list)], places = list.tools.allowedTools.find(({ name }) => name === "fs.read")?.allow?.paths ?? [];
  const open = (path: string): boolean => pathAllowedByPatterns(workspace, path, [...places], closed).ok;
  // A folder is closed by a pattern for what lies in it.
  const allOpen = (path: string): boolean => open(path) && (!isFolder(path) || open(join(path, "any")));
  const moves = commands.some(({ words: [program = ""] }) => ["cd", "pushd", "popd"].includes(program));
  return commands.map((command) => {
    if (LOOKING.some((line) => commandRulesCoverCommand([{ words: commandRuleWords(line) ?? [], exact: true }], command))) return true;
    if (moves || command.review !== undefined || !readsOnly(command.words)) return false;
    const [program = "", ...rest] = command.words, { outside, secret, folder } = argumentReach(workspace, rest);
    // `diff` follows links inside a folder, and no word names those.
    return !outside && !secret && !(folder && basename(program) === "diff") && names(rest).every((word) => allOpen(resolve(workspace, word))) && !readsGit(workspace, command.words);
  });
}

/** The same for a line as it stands at a question, whether or not somebody signed the rule. In doubt it does not only look. */
export function onlyLooks(workspace: string, command: string): boolean {
  try {
    const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace), looks = signatureValid && config !== null ? looksOf(workspace, config, wholeLine(readShellCommand(command))) : [];
    return looks.length > 0 && !looks.includes(false);
  } catch { return false; }
}
