/**
 * "Let it look around without asking": whether a command only looks at this folder. AMC has to read the whole line. Each
 * program in it can change and send nothing, each option is on the short list of that program, and each word that may be
 * a file lies in this folder, also behind a link, and is not closed. One word that AMC cannot place, and it asks.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { commandRulesCoverCommand, commandRuleWords, readShellCommand, type JudgedCommand, type ShellCommandReading } from "../enforce/shellCommandJudge.js";
import { argumentReach, inProject, localProgram } from "../enforce/untrustedInputGuard.js";
import { PROTECTED_DENY_GLOBS, SECRET_PATHS } from "../toolhub/closedPaths.js";
import { loadVerifiedToolsConfigSnapshot, pathAllowedByPatterns } from "../toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { closedIn, LOOKING } from "./keptNames.js";

/** They print names, or what stands in files. `git` is none of them: only its exact lines in LOOKING are. */
export const LOOKING_PROGRAMS: readonly string[] = ["cat", "cmp", "cut", "diff", "du", "file", "grep", "head", "ls", "pwd", "stat", "tail", "wc", "which"];

/** Whether this is such a program, with options that AMC knows. It changes and sends nothing, whatever its other words say. */
export const readsOnly = ([program = "", ...rest]: readonly string[]): boolean => LOOKING_PROGRAMS.includes(basename(program)) && localProgram(program, rest);

/** The commands of a line that AMC read whole. A command that another one starts (`env ls`) makes the reading longer than the line, and the end of a block (`fi`, `done`) makes it shorter. */
export const wholeLine = ({ unread, commands, plan }: ShellCommandReading): readonly JudgedCommand[] =>
  unread === null && commands.length === plan.segments.length && !plan.segments.some(({ binary }) => binary === "fi" || binary === "done") ? commands : [];

/** The words that may name a file: all but the options, and every one after `--`. */
const names = (words: readonly string[]): readonly string[] => { const end = words.indexOf("--"); return words.filter((word, at) => (end !== -1 && at > end) || !word.startsWith("-")); };

const isFolder = (path: string): boolean => { try { return statSync(path).isDirectory(); } catch { return false; } };

const MOST_ENTRIES = 20_000;
/** Whether Git's own folder lies in a folder, however deep, or the folder holds too much to tell. `grep -r` follows no link in it, and neither does this. */
function holdsGit(top: string): boolean {
  const left = [top];
  for (let seen = 0; left.length > 0;) {
    const folder = left.pop()!;
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.name.toLowerCase() === ".git" || ++seen > MOST_ENTRIES) return true;
      if (entry.isDirectory()) left.push(join(folder, entry.name));
    }
  }
  return false;
}

/** `grep -r` opens every file below a folder, and an address in Git's own folder can hold a password. In doubt it does. */
function readsGit(workspace: string, [program = "", ...rest]: readonly string[]): boolean {
  const options = rest.filter((word) => word.startsWith("-")).join("");
  if (basename(program) !== "grep" || !options.includes("r")) return false;
  // Their value is a word of its own, so no word is the first that names a place.
  if (/[ABC]/.test(options)) return true;
  const places = names(rest).slice(1).map((word) => resolve(workspace, word)).filter((path) => existsSync(path));
  try { return (places.length > 0 ? places : [workspace]).some((place) => isFolder(place) && holdsGit(place)); } catch { return true; }
}

/**
 * Whether AMC can say which files these words name. `a/../b` leads elsewhere where `a` is a link, and on a Mac `-n`
 * behind a file is a second file when one has that name.
 */
const namesClearly = (workspace: string, words: readonly string[]): boolean =>
  !names(words).some((word) => word.split("/").includes("..")) && !words.some((word) => word.startsWith("-") && existsSync(resolve(workspace, word)));

/** Whether the search path finds a program of this name in this folder, as `npx` and a Python folder make it. What stands there as `cat` can do anything. */
const isOwnProgram = (workspace: string, program: string): boolean => !program.includes("/") && (process.env["PATH"] ?? "").split(delimiter)
  .map((place) => resolve(workspace, place, program)).some((file) => existsSync(file) && (inProject(workspace, file) || inProject(workspace, dirname(file))));

/** Which commands of one line only look. After a step into another folder AMC cannot say which file a word means. */
export function looksOf(workspace: string, list: ToolsConfig, commands: readonly JudgedCommand[]): readonly boolean[] {
  const closed = [...PROTECTED_DENY_GLOBS, ...SECRET_PATHS, ...closedIn(list)], reads = list.tools.allowedTools.find(({ name }) => name === "fs.read"), places = reads?.allow?.paths ?? [];
  const open = (path: string): boolean => pathAllowedByPatterns(workspace, path, [...places], closed).ok;
  // A folder is closed by a pattern for what lies in it.
  const allOpen = (path: string): boolean => open(path) && (!isFolder(path) || open(join(path, "any")));
  const moves = commands.some(({ words: [program = ""] }) => ["cd", "pushd", "popd"].includes(program));
  return commands.map((command) => {
    const [program = "", ...rest] = command.words;
    if (isOwnProgram(workspace, program)) return false;
    if (LOOKING.some((line) => commandRulesCoverCommand([{ words: commandRuleWords(line) ?? [], exact: true }], command))) return true;
    // Where "Read files" is off, no command shows a file without a question either. The lines above show only names.
    if (reads === undefined || moves || command.review !== undefined || !readsOnly(command.words) || !namesClearly(workspace, rest)) return false;
    const { outside, secret, folder } = argumentReach(workspace, rest);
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
