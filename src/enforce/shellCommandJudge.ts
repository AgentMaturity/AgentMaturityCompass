import { parseShellCommandPlan, segmentJudgedWords, unreadablePlan, unreadCommandReason, type ShellCommandPlan } from "./shellCommandPlan.js";

/**
 * Every reason this module gives is AMC's own wording: a program or option name appears in it only when it is one of
 * the fixed names below, never as text taken from the command (a person reads these reasons before approving).
 *
 * HP-16: what the native bash guard judges in one shell line. The reader (`parseShellCommandPlan`) splits the line into
 * simple commands; this module also reads the commands those commands run: the string an interpreter gets with `-c`,
 * the words `eval` runs, and the command a wrapper such as `env`, `sudo`, `xargs` or `find -exec` starts. A program
 * that changes what later commands mean (`alias`, `source`, `trap`, ...) or a wrapper whose command cannot be found
 * without guessing makes the whole line unreadable. Deny patterns and `allow.commands` are checked against every
 * command found, outer and inner.
 */

/** One command to judge: its words (allow rules compare these) and its words as deny patterns read them. */
export interface JudgedCommand {
  readonly words: readonly string[];
  readonly judged: readonly string[];
}

export interface ShellCommandReading {
  /** The reader's plan; unreadable also when an inner command is. */
  readonly plan: ShellCommandPlan;
  /** Why the line is unreadable, naming the first thing that stopped AMC, or null. */
  readonly unread: string | null;
  /** Every command to judge, outer and inner; empty when unreadable. */
  readonly commands: readonly JudgedCommand[];
}

/** Commands inside commands inside commands: deeper than this is unreadable. */
const MAX_DEPTH = 3;

/** Shells that run a command string given with `-c`; other options are refused rather than interpreted. */
const INTERPRETERS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish"]);
/** The single-letter options accepted beside `c` for an interpreter (none of them reads a file or input). */
const INTERPRETER_FLAGS = /^-[celxvnu]+$/;

/** Programs and keywords that change what later commands mean, or shell blocks AMC does not read. */
const UNREAD_PROGRAMS = new Set(["alias", "unalias", "source", ".", "hash", "enable", "set", "shopt", "trap", "function",
  "for", "case", "select", "coproc"]);

/** Words that may lead a command without being one (`! git push`, `if git status`, `then rm -rf x`). */
const LEADING_KEYWORDS = new Set(["!", "if", "then", "elif", "else", "while", "until", "do", "fi", "done"]);

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * Wrappers that start another command, and the options AMC can step over without guessing. `flags` take no value,
 * `valued` take the next word (or `--name=value`), `noRun` means the wrapper runs nothing. `skip` is how many words
 * after the options are not the command (timeout's duration); `assignments` steps over `NAME=value` (env).
 */
interface WrapperRule {
  readonly flags?: readonly string[];
  readonly valued?: readonly string[];
  readonly noRun?: readonly string[];
  readonly skip?: number;
  readonly assignments?: true;
  readonly numericFlag?: true;
}
const WRAPPERS: Readonly<Record<string, WrapperRule>> = {
  env: { flags: ["-i", "-", "--ignore-environment"], valued: ["-u", "--unset"], assignments: true },
  command: { flags: ["-p"], noRun: ["-v", "-V"] },
  builtin: {},
  exec: { flags: ["-c", "-l", "-cl", "-lc"], valued: ["-a"] },
  nohup: {},
  time: { flags: ["-p"] },
  nice: { valued: ["-n", "--adjustment"], numericFlag: true },
  timeout: { flags: ["--preserve-status", "--foreground", "-v", "--verbose"], valued: ["-s", "-k", "--signal", "--kill-after"], skip: 1 },
  sudo: { flags: ["-E", "-H", "-n", "-k", "-S"], valued: ["-u", "-g"] },
  doas: { flags: ["-n"], valued: ["-u"] },
  // No -I/-i/-J/--replace: they put input text into the command's words, so AMC cannot know them.
  xargs: { flags: ["-0", "-r", "-t", "-x", "-p", "--null", "--no-run-if-empty"], valued: ["-n", "-L", "-P", "-s", "-d", "-E"] },
  find: {}, // its commands follow -exec, -execdir, -ok or -okdir: see findCommands
};
const FIND_ACTIONS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);

type Expansion = { readonly unread: string } | { readonly commands: readonly JudgedCommand[] };
const program = (word: string): string => word.split("/").pop() || word;

/** Where the wrapped command starts after the wrapper's options, null when it runs nothing, or why AMC cannot tell. */
function wrappedStart(name: string, rule: WrapperRule, words: readonly string[]): number | null | { readonly unread: string } {
  let index = 1;
  for (let word = words[index]; word !== undefined && word.startsWith("-"); word = words[index]) {
    if (word === "--") { index += 1; break; }
    if (rule.noRun?.includes(word)) return null;
    const long = word.startsWith("--") && word.includes("=") ? word.slice(0, word.indexOf("=")) : null;
    if (rule.flags?.includes(word) || (long !== null && rule.valued?.includes(long)) || (rule.numericFlag && /^-\d+$/.test(word))) { index += 1; continue; }
    if (rule.valued?.includes(word) && index + 1 < words.length) { index += 2; continue; }
    return { unread: `it runs "${name}" with an option AMC does not read` };
  }
  if (rule.assignments) while (index < words.length && ASSIGNMENT.test(words[index]!)) index += 1;
  index += rule.skip ?? 0;
  return index < words.length ? index : null;
}

/** The commands `find` runs: the words after each -exec/-execdir/-ok/-okdir up to its `;` or `+`. */
function findCommands(command: JudgedCommand, from: number): readonly JudgedCommand[] | { readonly unread: string } {
  const found: JudgedCommand[] = [];
  for (let index = from; index < command.words.length; index += 1) {
    if (!FIND_ACTIONS.has(command.words[index]!)) continue;
    const end = command.words.findIndex((word, at) => at > index && (word === ";" || word === "+"));
    if (end === -1 || end === index + 1) return { unread: `it runs "find ${command.words[index]}" without a command ended by ";" or "+"` };
    found.push({ words: command.words.slice(index + 1, end), judged: command.judged.slice(index + 1, end) });
    index = end;
  }
  return found;
}

/** The command string an interpreter runs with -c, or why AMC cannot read it. */
function interpreterString(name: string, words: readonly string[]): string | { readonly unread: string } {
  let index = 1, hasC = false;
  for (; index < words.length && words[index]!.startsWith("-") && words[index] !== "--"; index += 1) {
    if (!INTERPRETER_FLAGS.test(words[index]!)) return { unread: `it runs "${name}" with an option AMC does not read` };
    hasC ||= words[index]!.includes("c");
  }
  if (words[index] === "--") index += 1;
  const text = words[index];
  if (!hasC) return { unread: `it runs "${name}" without -c, so the commands come from a file or input AMC cannot read` };
  if (text === undefined) return { unread: `it runs "${name} -c" without a command` };
  // fish reads a backslash inside single quotes as an escape; sh does not.
  if (name === "fish" && text.includes("\\")) return { unread: 'it runs "fish -c" with a backslash, which fish reads differently' };
  // fish runs every -c it is given, so a word after the command string may be another command.
  if (name === "fish" && index + 1 < words.length) return { unread: 'it runs "fish -c" with more words after the command, which fish may run too' };
  return text;
}

/** One command and every command it runs, or why the line is unreadable. */
function expand(command: JudgedCommand, depth: number): Expansion {
  let lead = 0;
  while (lead < command.words.length && LEADING_KEYWORDS.has(command.words[lead]!)) lead += 1;
  const self: JudgedCommand = { words: command.words.slice(lead), judged: command.judged.slice(lead) };
  if (self.words.length === 0) return { commands: [] };
  const start = self.words.findIndex(word => !ASSIGNMENT.test(word));
  if (start === -1) return { commands: [self] };
  const words = self.words.slice(start), judged = self.judged.slice(start), name = program(words[0]!);
  if (UNREAD_PROGRAMS.has(name)) return { unread: `it runs "${name}", which AMC does not read` };
  // find replaces {} inside any word with a file name, so a program word holding {} runs whatever file it finds.
  if (words[0]!.includes("{}")) return { unread: 'its program name contains "{}", which find replaces with a file name' };
  const nested = INTERPRETERS.has(name) || name === "eval" || Object.hasOwn(WRAPPERS, name);
  if (!nested) return { commands: [self] };
  if (depth >= MAX_DEPTH) return { unread: `it nests commands inside commands more than ${MAX_DEPTH} deep` };
  if (INTERPRETERS.has(name) || name === "eval") {
    const text = name === "eval" ? words.slice(1).join(" ") : interpreterString(name, words);
    if (typeof text !== "string") return text;
    // Under find, {} inside the string becomes a file name, which would then be read as shell text.
    if (text.includes("{}")) return { unread: `the command it gives to "${name}" contains "{}", which find replaces with a file name` };
    if (text.trim() === "") return { commands: [self] };
    const inner = readAt(text, depth + 1);
    return inner.unread !== null ? { unread: `the command it gives to "${name}" cannot be read: ${inner.unread}` } : { commands: [self, ...inner.commands] };
  }
  const rule = WRAPPERS[name]!;
  if (name === "find") {
    const found = findCommands({ words, judged }, 1);
    return "unread" in found ? found : nestAll(self, found, depth);
  }
  const at = wrappedStart(name, rule, words);
  if (at === null) return { commands: [self] };
  if (typeof at !== "number") return at;
  // xargs adds words read from its input to the command; if that command runs its own words as a command (env, sudo,
  // sh -c, ...), the input decides what runs.
  const runs = program(words[at]!);
  if (name === "xargs" && (INTERPRETERS.has(runs) || runs === "eval" || Object.hasOwn(WRAPPERS, runs))) {
    return { unread: `it runs "xargs ${runs}", where words from the input could become the command` };
  }
  return nestAll(self, [{ words: words.slice(at), judged: judged.slice(at) }], depth);
}

function nestAll(self: JudgedCommand, inner: readonly JudgedCommand[], depth: number): Expansion {
  const commands: JudgedCommand[] = [self];
  for (const command of inner) {
    const expanded = expand(command, depth + 1);
    if ("unread" in expanded) return expanded;
    commands.push(...expanded.commands);
  }
  return { commands };
}

function readAt(command: string, depth: number): ShellCommandReading {
  const plan = parseShellCommandPlan(command);
  if (plan.status === "invalid") return { plan, unread: unreadCommandReason(plan), commands: [] };
  const commands: JudgedCommand[] = [];
  for (const segment of plan.segments) {
    const expanded = expand({ words: [segment.binary, ...segment.argv], judged: segmentJudgedWords(segment) }, depth);
    if ("unread" in expanded) return { plan: unreadablePlan(expanded.unread), unread: expanded.unread, commands: [] };
    commands.push(...expanded.commands);
  }
  return { plan, unread: null, commands };
}

/** Read a native bash line: its plan, why it is unreadable (or null), and every command to judge. */
export function readShellCommand(command: string): ShellCommandReading {
  return readAt(command, 0);
}

/**
 * The texts a deny pattern is matched against for one command: its judged words as written, with the program by its
 * base name (`/bin/rm` is `rm`), and both without leading assignments (`FOO=1 rm`). Each is one more chance for a deny
 * pattern to hit; none can stop one that hits elsewhere.
 */
function commandTexts(command: JudgedCommand): string[] {
  const words = command.judged;
  const start = words.findIndex(word => !ASSIGNMENT.test(word));
  const variants = [words, start > 0 ? words.slice(start) : []].filter(list => list.length > 0);
  return variants.flatMap(list => [list.join(" "), [program(list[0]!), ...list.slice(1)].join(" ")]);
}

/** Whether a deny pattern hits one command. */
export function denyPatternHitsCommand(pattern: RegExp, command: JudgedCommand): boolean {
  return commandTexts(command).some(text => pattern.test(text));
}

/** Whether a deny pattern hits the line: its raw text, or any command read in it. */
export function denyPatternHits(pattern: RegExp, line: string, reading: ShellCommandReading): boolean {
  return pattern.test(line) || reading.commands.some(command => denyPatternHitsCommand(pattern, command));
}

/** An allowed-command rule: its words, and whether it covers only exactly those words (`exactCommands`). */
export interface CommandRule {
  readonly words: readonly string[];
  readonly exact: boolean;
}

/**
 * The words of an allowed-command entry (`git status`), or null when it is not one plain command. A plain entry covers
 * a command whose first words are exactly these, so `git status` covers `git status --short` and never `git push`,
 * `/usr/bin/git status` or `FOO=1 git status`; an exact entry covers only those words.
 */
export function commandRuleWords(rule: string): string[] | null {
  const plan = parseShellCommandPlan(rule);
  const only = plan.status === "parsed" && plan.segments.length === 1 ? plan.segments[0]! : null;
  return only === null ? null : [only.binary, ...only.argv];
}

/** Whether a rule covers one command. A wrapper is a command of its own: `env git status` needs a rule for `env` too. */
export function commandRulesCoverCommand(rules: readonly CommandRule[], command: JudgedCommand): boolean {
  const words = command.words;
  return rules.some(rule => rule.words.length > 0 && (rule.exact ? rule.words.length === words.length : rule.words.length <= words.length)
    && rule.words.every((word, index) => words[index] === word));
}

/** Whether a readable line has every command covered by the rules. */
export function commandRulesCover(rules: readonly CommandRule[], reading: ShellCommandReading): boolean {
  return reading.unread === null && reading.commands.every(command => commandRulesCoverCommand(rules, command));
}
