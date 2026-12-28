/**
 * What it means for a person that a command ended with another number than 0. `grep` ends with 1 when it found nothing, `diff`
 * when two files differ, and a look through the whole folder ends with 1 or 2, because the folder .amc is closed for commands.
 * The record keeps the number and the failed step. Only words come from here, for the page and for the terminal, and nothing
 * is decided by them. In doubt AMC says nothing, and the step stands there as failed.
 */
import { basename } from "node:path";
import { parseShellCommandPlan, type ShellCommandSegment } from "../enforce/shellCommandPlan.js";

export interface CommandEnd {
  /** A sentence about the command, without its first capital letter and its dot. */
  readonly words: string;
  /** The command did what it can do here, so it is no failure for a person. */
  readonly fine: boolean;
}

/** What the signed record says about one command. */
interface EndedCommand {
  readonly args: Readonly<Record<string, unknown>>;
  readonly exitCode: unknown;
  readonly output: string;
  /** AMC itself kept this command inside its fence, so it could not look into .amc. */
  readonly fenced: boolean;
}

/** Their 1 says that nothing was found. */
const FINDS: ReadonlySet<string> = new Set(["grep", "egrep", "fgrep", "rg", "ag", "ack", "which", "pgrep"]);
/** Their 1 says that there is a difference. */
const COMPARES: ReadonlySet<string> = new Set(["diff", "cmp"]);
const AMC_FOLDER = /(?:^|[\s/'"‘`=!])\.amc(?=$|[\s/:'"’`])/;
const LEFT_OUT = "left out the folder .amc, which is closed for commands";
const isClosed = (line: string): boolean => AMC_FOLDER.test(line) && /not permitted|permission denied/i.test(line);

/** A line without its comments. A text in quotes is only a word here. */
const bareLine = (command: string): string => command.replace(/\\\r?\n/g, " ").replace(/'[^']*'|"(?:\\[^]|[^"\\])*"|\\[^]/g, "x")
  .replace(/(^|\n)[ \t]*#[^\n]*/g, "$1").replace(/\s*\n\s*/g, "\n").trim();

/** The commands of such a line. A pattern and a variable are only words here. Empty: AMC cannot tell them apart. */
function commandsOf(line: string): readonly ShellCommandSegment[] {
  return parseShellCommandPlan(line.replace(/\s[\d&]?>\s*(?:\/dev\/null|&\d)(?=[\s;|&]|$)/g, " ").replace(/[*?[\]{}~]|\$(?=\w)/g, "x")).segments;
}

/** A program as it is called in its own complaints. A program of the folder keeps its path, because AMC does not know what its numbers mean. */
function programOf({ binary, argv }: ShellCommandSegment): string {
  const program = binary.replace(/^\/(?:usr\/(?:local\/)?|opt\/homebrew\/)?bin\//, "");
  return (program === "git" || program === "xargs" ? argv.find(word => !word.startsWith("-")) : undefined) ?? program;
}

/** What can end a line before its last command: `set -e`, `exit`, a file that is read in. And a `cd` whose complaint nobody sees. */
const ENDS_EARLY = /(?:^|[;&|\n{]|\b(?:then|else|do)\b)\s*(?:set|exit|return|exec|trap|eval|source|\.)(?=[\s;}]|$)|\bcd\b(?:(?!&&)[^;|\n])*>/;

/** Whether the number is surely the one of the last command. Behind && it can also belong to one before it: `cd` says so when it fails, and `echo` and `pwd` do not fail. */
function ownNumber(line: string, commands: readonly ShellCommandSegment[], said: string): boolean {
  if (ENDS_EARLY.test(line)) return false;
  const list = commands.slice(Math.max(commands.map(({ connector }) => connector === "sequence" || connector === "newline").lastIndexOf(true), 0));
  const before = list.filter((_, at) => list[at + 1]?.connector === "and");
  return before.length === 0 || !/\bcd: /.test(said) && before.every(({ binary }) => ["cd", "echo", "pwd"].includes(binary));
}

/** A look through everything below the top folder that threw its complaints away. */
function hidItsComplaints(command: string, workdir: unknown, commands: readonly ShellCommandSegment[], program: string, args: readonly string[]): boolean {
  if (!/\s2>\s*\/dev\/null/.test(command) || AMC_FOLDER.test(command) || ![undefined, "", "."].includes(workdir as string) || commands.some(({ binary }) => binary === "cd")) return false;
  const named = args.filter(word => !word.startsWith("-")), top = named.some(word => word === "." || word === "./");
  return top && ["find", "rg", "du", "tree"].includes(program)
    || (top || named.length === 1) && ["grep", "egrep", "fgrep"].includes(program) && args.some(word => /^-[A-Za-z]*[rR]|^--recursive$/.test(word));
}

/** Null: the number says no more than that the command failed. */
export function commandEnd({ args: { command, workdir }, exitCode, output, fenced }: EndedCommand): CommandEnd | null {
  if (typeof command !== "string" || typeof exitCode !== "number" || exitCode === 0) return null;
  // AMC writes a rule that let the command run above the output, and the number below it.
  const said = output.replace(/^(?:\[amc\] [^\n]*(?:\n|$))+/, "").replace(/(?:^|\n)\[amc: exit -?\d+\]\s*$/, "").trim();
  const silent = said === "" ? { words: "it gave no output", fine: false } : null, line = bareLine(command), commands = commandsOf(line), last = commands.at(-1);
  if (last === undefined || ![1, 2].includes(exitCode) || !ownNumber(line, commands, said)) return silent;
  const program = programOf(last), all = said.split("\n").filter(line => line.trim() !== "" && !line.startsWith("amc: "));
  const speaker = (line: string): string => basename(line.slice(0, Math.max(line.indexOf(": "), 0)));
  const complaints = all.filter(line => commands.some(one => speaker(line) === programOf(one))), found = all.filter(line => !complaints.includes(line)), leftOut = complaints.length > 0;
  // Whoever names .amc wanted it, and a line of AMC in the output says that something is missing there.
  if (/^\[amc: /m.test(said) || !complaints.every(isClosed) || leftOut && AMC_FOLDER.test(command)) return silent;
  if (exitCode === 1 && FINDS.has(program)) {
    // `grep -c` prints a 0 for each file.
    if (found.every(line => /(?:^|:)0$/.test(line))) return { words: `it found nothing${leftOut ? `, and ${LEFT_OUT}` : ""}`, fine: true };
    // What stands there came from the commands before the search. `which` names what it did find.
    return program !== "which" && commands.some(({ connector }) => connector !== null && connector !== "pipe") ? { words: "its last search found nothing", fine: true } : silent;
  }
  if (exitCode === 1 && COMPARES.has(program) && !leftOut) return { words: "it found a difference", fine: true };
  // `find -exec` ends as the command behind it does, and `find -delete` prints nothing about what it found.
  const deletes = last.argv.includes("-delete");
  if (last.argv.some(word => /^-(?:exec|ok)/.test(word))) return silent;
  if (!complaints.some(one => speaker(one) === program) && !(fenced && !leftOut && !deletes && hidItsComplaints(command, workdir, commands, program, last.argv))) return silent;
  return { words: `it ${found.length === 0 && !deletes && (FINDS.has(program) || program === "find") ? "found nothing, and " : ""}${LEFT_OUT}`, fine: true };
}
