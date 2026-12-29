/**
 * "Let it look around without asking": whether a command only looks at this folder. AMC has to read the whole line. Each
 * program in it can change and send nothing, each option is on the short list of that program, and each word that may be
 * a file lies in this folder, also behind a link, and is not closed. One word that AMC cannot place, and it asks.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { commandRulesCoverCommand, commandRuleWords, readShellCommand, type JudgedCommand, type ShellCommandReading } from "../enforce/shellCommandJudge.js";
import { argumentReach, inProject, localProgram } from "../enforce/untrustedInputGuard.js";
import { PROTECTED_DENY_GLOBS, SECRET_PATHS } from "../toolhub/closedPaths.js";
import { loadVerifiedToolsConfigSnapshot, pathAllowedByPatterns } from "../toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { closedIn, LOOKING } from "./keptNames.js";

/** They print names, or what stands in files. `git`, `find` and `sed` are none of them: only the lines in LOOKING, and those that the two functions below know. */
export const LOOKING_PROGRAMS: readonly string[] = ["cat", "cmp", "cut", "diff", "du", "file", "grep", "head", "ls", "pwd", "stat", "tail", "wc", "which"];

/** Whether this is such a program, with options that AMC knows. It changes and sends nothing, whatever its other words say. */
export const readsOnly = ([program = "", ...rest]: readonly string[]): boolean => LOOKING_PROGRAMS.includes(basename(program)) && localProgram(program, rest);

/** One example of each kind of line of these three that only looks, for the paper that a person signs. */
export const LOOKING_LINES: readonly string[] = ["git log -5", "git show --stat", "git diff --stat", "git diff --name-only", "find src -name x", "sed -n 1,20p README.md"];

const GIT_NAMES = /^--(?:stat|shortstat|numstat|name-only|name-status)$/;
const GIT_LOG = /^(?:-\d+|--(?:oneline|graph|all|reverse|merges|no-merges|first-parent|decorate|no-decorate|abbrev-commit|max-count=\d+))$/;
/** Lines of Git that show names, numbers and the words of commits. No place, branch or other option stands in them: `git show main:.env` shows a file, and `-p` shows what changed in one. */
function gitShowsNames(workspace: string, [program, verb, ...rest]: readonly string[]): boolean {
  if (program !== "git") return false;
  const words = rest.join(" ").replace(/(^| )-n (?=\d+(?: |$))/g, "$1-").split(" "), other = words.filter((word) => !GIT_NAMES.test(word)), names = other.length < words.length;
  if (verb === "log") return words.some((word) => /^-(?:\d+|-max-count=\d+)$/.test(word)) && other.every((word) => GIT_LOG.test(word));
  if (verb === "show") return names && other.every((word) => word === "--oneline");
  return verb === "diff" && names && other.every((word) => word === "--cached" || word === "--staged") && (other.length > 0 || startsNoFilter(workspace));
}
/** With these in it, Git reads other settings than `config`, or other lists of files than `index`. */
const READS_ELSEWHERE = /^(?:commondir|config\.worktree|sharedindex\..*)$/i;
/** How the list of files marks another Git folder inside this one (mode 160000). Such a folder has settings of its own. */
const INNER_GIT = Buffer.from([0, 0, 0xe0, 0]);
/** The folder that Git takes its settings from here: `.git` in this folder or in one above it. A folder can also be one itself. Null where Git finds none. */
function gitFolder(workspace: string): string | null {
  for (let at = resolve(workspace); ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return join(at, ".git");
    if (existsSync(join(at, "HEAD"))) return at;
    if (at === dirname(at)) return null;
  }
}
/** Git gives a changed file to a filter that its settings name, and a filter is a program. AMC looks only at the settings of a usual folder. In doubt they name one. */
function startsNoFilter(workspace: string): boolean {
  const git = gitFolder(workspace);
  if (git === null) return true;
  const index = join(git, "index");
  try {
    return !/\[\s*(?:filter|include)/i.test(readFileSync(join(git, "config"), "utf8")) && !readdirSync(git).some((name) => READS_ELSEWHERE.test(name))
      && !(existsSync(index) && readFileSync(index).includes(INNER_GIT));
  } catch { return false; }
}

const FIND_CHOOSES: ReadonlySet<string> = new Set(["-name", "-iname", "-path", "-ipath", "-type", "-maxdepth", "-mindepth"]);
/** `sed -n 3,20p file` shows lines of a file, and `find src -name x` shows names: the files and folders they name. Null for every other line of the two, because one more word can write, delete or start a program. */
function placesOf([program, ...rest]: readonly string[]): readonly string[] | null {
  if (program === "sed") return rest[0] === "-n" && /^\d+(?:,\d+)?p$/.test(rest[1] ?? "") && rest.length > 2 && !rest.slice(2).some((word) => word.startsWith("-")) ? rest.slice(2) : null;
  if (program !== "find") return null;
  const first = rest.findIndex((word) => /^[-(!]/.test(word)), tests = first === -1 ? [] : rest.slice(first);
  for (let at = 0; at < tests.length; at += 2) if (!FIND_CHOOSES.has(tests[at]!) || tests[at + 1] === undefined) return null;
  return first === -1 ? rest : rest.slice(0, first);
}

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
    if (isOwnProgram(workspace, command.words[0] ?? "")) return false;
    if (LOOKING.some((line) => commandRulesCoverCommand([{ words: commandRuleWords(line) ?? [], exact: true }], command))) return command.words[1] !== "status" || startsNoFilter(workspace);
    if (command.review === undefined && gitShowsNames(workspace, command.words)) return true;
    // What `sed` and `find` name is judged like the words of `ls`.
    const shown = placesOf(command.words), words = shown === null ? command.words : ["ls", ...shown], [program = "", ...rest] = words;
    // Where "Read files" is off, no command shows a file without a question either. The lines above show only names.
    if (reads === undefined || moves || command.review !== undefined || !readsOnly(words) || !namesClearly(workspace, rest)) return false;
    const { outside, secret, folder } = argumentReach(workspace, rest);
    // `diff` follows links inside a folder, and no word names those.
    return !outside && !secret && !(folder && basename(program) === "diff") && names(rest).every((word) => allOpen(resolve(workspace, word))) && !readsGit(workspace, words);
  });
}

/** The same for a line as it stands at a question, whether or not somebody signed the rule. In doubt it does not only look. */
export function onlyLooks(workspace: string, command: string): boolean {
  try {
    const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace), looks = signatureValid && config !== null ? looksOf(workspace, config, wholeLine(readShellCommand(command))) : [];
    return looks.length > 0 && !looks.includes(false);
  } catch { return false; }
}
