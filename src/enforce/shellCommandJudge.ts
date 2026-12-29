import { parseShellCommandPlan, segmentJudgedWords, unexpandedDenySegments, unreadablePlan, unreadCommandReason, type ShellCommandPlan, type ShellCommandSegment } from "./shellCommandPlan.js";
import { ordinaryProgramArgs, shellProgramFamily, shellProgramPolicy } from "./shellProgramPolicy.js";
import { canonicalDenyTexts, gitBringsAlias } from "./shellDenyForms.js";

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
  /** Opaque code needs exact argv. Input-dependent commands cannot match any signed command entry. */
  readonly review?: { readonly kind: "code" | "unknown"; readonly why: string };
}

export interface ShellCommandReading {
  /** Parsed when the shell argv are known, even when inline language code needs a person's approval. */
  readonly plan: ShellCommandPlan;
  /** Why automatic execution needs approval, or null when the whole call can be judged. */
  readonly unread: string | null;
  /** Known commands, outer and inner, including those whose code or dynamic arguments need review. */
  readonly commands: readonly JudgedCommand[];
  /** Commands recovered from a structurally unreadable line. These can establish a deny, never an allow. */
  readonly denyOnly?: readonly JudgedCommand[];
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
const variableName = (word: string): string => word.split("=", 1)[0]!;

/**
 * Variables known to carry data only: locale, terminal, colour and run-mode switches. Any other variable supplied to a
 * command can load code into it (NODE_OPTIONS, PATH, LD_PRELOAD, GIT_SSH_COMMAND, HOME and its dotfiles, ...).
 */
const DATA_VARIABLE = /^(?:LANG|LANGUAGE|LC_[A-Z]+|TZ|TERM|COLUMNS|LINES|CI|NO_COLOR|FORCE_COLOR|CLICOLOR|DEBUG|VERBOSE|NODE_ENV|RAILS_ENV|APP_ENV|PORT|HOST|TMPDIR)$/u;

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
interface ReadContext {
  readonly depth: number;
  readonly underFind: boolean;
  readonly piped: boolean;
  /** Names of variables set for this command by an assignment before it or by `env`. */
  readonly suppliedVariables?: readonly string[];
  /** See readChatCommand. */
  readonly scripts?: true;
}
const FIND_ACTIONS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);

type Expansion = { readonly unread: string; readonly commands?: readonly JudgedCommand[] } | { readonly commands: readonly JudgedCommand[] };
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

/** OpenSSH joins every word after the destination with a space before the remote shell reads it. */
function sshString(words: readonly string[]): string | { readonly unread: string } {
  const at = wrappedStart("ssh", { flags: ["-4", "-6", "-T", "-q"], valued: ["-p", "-l"] }, words);
  if (typeof at !== "number") return at ?? { unread: 'it runs "ssh" without a remote command' };
  if (words[at]!.startsWith("-") || !words[at + 1] || words[at + 1]!.startsWith("-")) {
    return { unread: 'it runs "ssh" without a remote command AMC can identify' };
  }
  return words.slice(at + 1).join(" ");
}

/** The common su forms put a login name before or after -c. Other layouts vary by OS and shell. */
function suString(words: readonly string[]): string | { readonly unread: string } {
  let at = 1;
  if (["-", "-l", "--login"].includes(words[at] ?? "")) at++;
  const userBefore = words[at] !== undefined && !words[at]!.startsWith("-");
  if (userBefore) at++;
  const option = words[at++] ?? "";
  const text = option.startsWith("--command=") ? option.slice("--command=".length)
    : ["-c", "-lc", "--command"].includes(option) ? words[at++] : undefined;
  if (text === undefined || (at < words.length && (userBefore || at + 1 !== words.length || words[at]!.startsWith("-")))) {
    return { unread: 'it runs "su" without a single -c command AMC can identify' };
  }
  return text;
}

function expandText(self: JudgedCommand, name: string, text: string | { readonly unread: string }, context: ReadContext): Expansion {
  let why: string;
  let known: readonly JudgedCommand[] = [];
  if (typeof text !== "string") why = text.unread;
  else if (text.includes("{}")) why = `the command it gives to "${name}" contains "{}", which find replaces with a file name`;
  else if (text.trim() === "") return { commands: [self] };
  else {
    const inner = readAt(text, { ...context, depth: context.depth + 1 });
    if (inner.unread === null) return { commands: [self, ...inner.commands] };
    why = `the command it gives to "${name}" cannot be read: ${inner.unread}`;
    known = inner.denyOnly ?? inner.commands;
  }
  // These two programs were formerly judged as simple commands. Keep them and their siblings visible to deny rules.
  return name === "ssh" || name === "su" ? { commands: [{ ...self, review: { kind: "unknown", why } }, ...known] }
    : { unread: why, commands: [self, ...known] };
}

function supplying(context: ReadContext, assignments: readonly string[]): ReadContext {
  return { ...context, suppliedVariables: [...(context.suppliedVariables ?? []), ...assignments.map(variableName)] };
}

/** Any variable can steer a language, launcher, build or shell; other programs accept only the data variables. */
function variablesLoadCode(names: readonly string[], runsCode: boolean): boolean {
  return names.length > 0 && (runsCode || names.some(name => !DATA_VARIABLE.test(name)));
}

/** One command and every command it runs, or why the line is unreadable. */
function expand(command: JudgedCommand, inherited: ReadContext): Expansion {
  let lead = 0;
  while (lead < command.words.length && LEADING_KEYWORDS.has(command.words[lead]!)) lead += 1;
  let self: JudgedCommand = { words: command.words.slice(lead), judged: command.judged.slice(lead) };
  if (self.words.length === 0) return { commands: [] };
  const start = self.words.findIndex(word => !ASSIGNMENT.test(word));
  if (start === -1) return { commands: [self] };
  const context = start === 0 ? inherited : supplying(inherited, self.words.slice(0, start));
  const words = self.words.slice(start), judged = self.judged.slice(start), name = shellProgramFamily(program(words[0]!), INTERPRETERS);
  if (UNREAD_PROGRAMS.has(name)) return { unread: `it runs "${name}", which AMC does not read` };
  // find replaces {} inside any word with a file name, so a program word holding {} runs whatever file it finds.
  if (words[0]!.includes("{}")) return { unread: 'its program name contains "{}", which find replaces with a file name' };
  const policy = shellProgramPolicy(name);
  const remote = name === "ssh" || name === "su";
  if ((policy || remote) && context.underFind && words.some(word => word.includes("{}"))) {
    return { commands: [{ ...self, review: { kind: "unknown", why: `"find" supplies arguments to "${name}" from file names` } }] };
  }
  if (name === "git" && gitBringsAlias([...(context.suppliedVariables ?? []).map(variable => `${variable}=`), ...words])) return { unread: "it gives Git a command word of its own", commands: [self] };
  const shell = INTERPRETERS.has(name);
  const variables = variablesLoadCode(context.suppliedVariables ?? [], policy !== undefined || shell);
  if (variables || (policy && !ordinaryProgramArgs(policy, words, context.piped)) || (shell && context.piped)) {
    self = { ...self, review: { kind: "code", why: `the arguments or input to "${name}" need review for this call` } };
  }
  // BusyBox can run a shell or another applet. Keep its known words visible to every deny rule.
  const applet = name === "busybox" && words[1] && !words[1].startsWith("-");
  const nested = applet || remote || shell || name === "eval" || Object.hasOwn(WRAPPERS, name);
  if (!nested) return { commands: [self] };
  if (context.depth >= MAX_DEPTH) {
    const why = `it nests commands inside commands more than ${MAX_DEPTH} deep`;
    return remote ? { commands: [{ ...self, review: { kind: "unknown", why } }] } : { unread: why, commands: [self] };
  }
  if (applet) return nestAll(self, [{ words: words.slice(1), judged: judged.slice(1) }], context);
  if (name === "ssh") return expandText(self, name, sshString(words), context);
  if (name === "su") return expandText(self, name, suString(words), context);
  if (name === "eval") return expandText(self, name, words.slice(1).join(" "), context);
  if (shell && context.scripts && context.depth === 0 && self.review === undefined && scriptWords(words) !== null) return { commands: [self] };
  if (shell) return expandText(self, name, interpreterString(name, words), context);
  return expandWrapper(self, words, judged, name, context);
}

function expandWrapper(self: JudgedCommand, words: readonly string[], judged: readonly string[], name: string,
    context: ReadContext): Expansion {
  const rule = WRAPPERS[name]!;
  if (name === "find") {
    const found = findCommands({ words, judged }, 1);
    return "unread" in found ? found : nestAll(self, found, { ...context, underFind: true });
  }
  const at = wrappedStart(name, rule, words);
  if (at === null) return { commands: [self] };
  if (typeof at !== "number") return at;
  // xargs adds words read from its input to the command; if that command runs its own words as a command (env, sudo,
  // sh -c, ...), the input decides what runs.
  const runs = shellProgramFamily(program(words[at]!), INTERPRETERS);
  const child = { words: words.slice(at), judged: judged.slice(at) };
  if (name === "xargs" && (INTERPRETERS.has(runs) || runs === "eval" || Object.hasOwn(WRAPPERS, runs))) {
    return { ...nestAll(self, [child], context), unread: `it runs "xargs ${runs}", where words from the input could become the command` };
  }
  if (context.underFind && words.slice(1, at).some(word => word.includes("{}"))) {
    const review = { kind: "unknown" as const, why: `"find" supplies an argument to "${name}" before the command it starts` };
    return nestAll({ ...self, review }, [child], context);
  }
  const unknown = name === "xargs" && (runs === "ssh" || runs === "su" || shellProgramPolicy(runs));
  const outer = unknown ? { ...self, review: { kind: "unknown" as const, why: `it runs "xargs ${runs}", where words from the input could become the command` } } : self;
  const assignments = name === "env" ? words.slice(1, at).filter(word => ASSIGNMENT.test(word)) : [];
  return nestAll(outer, [child], assignments.length > 0 ? supplying(context, assignments) : context);
}

function nestAll(self: JudgedCommand, inner: readonly JudgedCommand[], context: ReadContext): Expansion {
  const next = { ...context, depth: context.depth + 1 };
  const children = collect(inner.map(command => expand(command, next)));
  return { ...children, commands: [self, ...(children.commands ?? [])] };
}

function collect(expansions: readonly Expansion[]): Expansion {
  const commands: JudgedCommand[] = [];
  let unread: string | undefined;
  for (const expanded of expansions) {
    if ("unread" in expanded) unread ??= expanded.unread;
    commands.push(...(expanded.commands ?? []));
  }
  return unread === undefined ? { commands } : { unread, commands };
}

function expandSegments(segments: readonly ShellCommandSegment[], context: ReadContext): Expansion {
  return collect(segments.map(segment => expand({ words: [segment.binary, ...segment.argv], judged: segmentJudgedWords(segment) },
    { ...context, piped: context.piped || segment.connector === "pipe" })));
}

function readAt(command: string, context: ReadContext): ShellCommandReading {
  const plan = parseShellCommandPlan(command);
  if (plan.status === "invalid") {
    // The shell decides what ~ and * expand to. Keep the refusal, but enforce known destructive options
    // even when their target needs expansion. Other unsupported syntax still stops both readings.
    const segments = plan.reasonCodes[0] === "COMMAND_SYNTAX_UNSUPPORTED" && /[~*]/.test(command)
      ? unexpandedDenySegments(command) : [];
    const possible = expandSegments(segments, context);
    const denyOnly = possible.commands?.filter(found => canonicalDenyTexts(found.judged).length > 0);
    return { plan, unread: unreadCommandReason(plan), commands: [], denyOnly };
  }
  const expanded = expandSegments(plan.segments, context);
  return "unread" in expanded ? { plan: unreadablePlan(expanded.unread), unread: expanded.unread, commands: [], denyOnly: expanded.commands }
    : { plan, unread: null, commands: expanded.commands };
}

/** Commands that set or export shell variables for the commands after them. */
const VARIABLE_SETTERS = new Set(["export", "declare", "typeset", "readonly", "local"]);
/** Builtins that can set or clear a variable by a name AMC does not see exactly (or run code that can). */
const UNKNOWN_SETTERS = new Set(["mapfile", "readarray", "getopts", "unset", "let", "eval", "source", "."]);
const VARIABLE_WORD = /^[A-Za-z_][A-Za-z0-9_]*(?:=|$)/u;
type LineVariables = readonly string[] | "unknown" | null;

/** The variable names a command sets for the rest of the line, "unknown" when AMC cannot name them, or null. */
function setNames(found: JudgedCommand): LineVariables {
  const at = found.words.findIndex(word => !ASSIGNMENT.test(word));
  if (at === -1) return found.words.map(variableName);
  const name = program(found.words[at]!), args = found.words.slice(at + 1);
  if (UNKNOWN_SETTERS.has(name) || (name === "wait" && args.some(word => /^-[a-z]*p/u.test(word)))) return "unknown";
  if (VARIABLE_SETTERS.has(name)) {
    // `-n` (a name reference) and other flags make the name that is set depend on a value.
    return args.every(word => /^-[xrgaAilu]+$/u.test(word) || VARIABLE_WORD.test(word))
      ? args.filter(word => !word.startsWith("-")).map(variableName) : "unknown";
  }
  if (name === "read") {
    const names = args.filter(word => !word.startsWith("-"));
    return args.every(word => /^-[rs]+$/u.test(word) || VARIABLE_WORD.test(word)) ? (names.length > 0 ? names : ["REPLY"]) : "unknown";
  }
  if (name !== "printf" || !args.some(word => word.startsWith("-v"))) return null;
  return args[0] === "-v" && args[1] !== undefined && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(args[1]) ? [args[1]] : "unknown";
}

/** A variable set anywhere in the line (`export NODE_OPTIONS=...; node x.js`) reaches the other commands in it. */
function reviewAfterLineVariables(reading: ShellCommandReading): ShellCommandReading {
  const sets = reading.commands.map(setNames);
  if (sets.every(set => set === null)) return reading;
  const unknown = sets.includes("unknown");
  const names = sets.flatMap(set => Array.isArray(set) ? set : []);
  const loadsCode = (found: JudgedCommand): boolean => {
    const word = found.words.find(item => !ASSIGNMENT.test(item));
    const name = word === undefined ? "" : shellProgramFamily(program(word), INTERPRETERS);
    const runsCode = shellProgramPolicy(name) !== undefined || INTERPRETERS.has(name);
    // An unseen name may be PATH, which changes how even a plain command is found: review every command.
    return unknown || variablesLoadCode(names, runsCode);
  };
  const why = "a variable set in this line can change what this command runs";
  return { ...reading, commands: reading.commands.map((found, index) => found.review === undefined && sets[index] === null
    && loadsCode(found) ? { ...found, review: { kind: "code", why } } : found) };
}

/** Read a native bash line: its plan, why it is unreadable (or null), and every command to judge. */
export const readShellCommand = (command: string): ShellCommandReading => readLine(command, { depth: 0, underFind: false, piped: false });

/** The file and the words of `sh check.sh fast`, or null: a usual shell by its plain name, a file and plain words, none of them an option. */
export const scriptWords = ([shell = "", ...rest]: readonly string[]): readonly string[] | null =>
  ["sh", "bash", "zsh"].includes(shell) && rest.length > 0 && rest.every(word => /^[\w./][\w@%+=:,./-]*$/u.test(word)) ? rest : null;

/**
 * The same line under a yes for all commands of a chat: there `sh check.sh` counts like `./check.sh`. Everywhere else its
 * commands come from a file that AMC cannot read. Whoever asks for this looks at that file, see chatKeepsQuestion.
 */
export const readChatCommand = (command: string): ShellCommandReading => readLine(command, { depth: 0, underFind: false, piped: false, scripts: true });

function readLine(command: string, context: ReadContext): ShellCommandReading {
  const read = readAt(command, context);
  if (read.unread !== null) return read;
  const reading = reviewAfterLineVariables(read);
  const unknown = reading.commands.find(found => found.review?.kind === "unknown")?.review;
  if (unknown) return { ...reading, plan: unreadablePlan(unknown.why), unread: unknown.why };
  return { ...reading, unread: reading.commands.find(found => found.review)?.review?.why ?? null };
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
  return [...variants.flatMap(list => [list.join(" "), [program(list[0]!), ...list.slice(1)].join(" ")]), ...canonicalDenyTexts(words)];
}

/** Whether a deny pattern hits one command. */
function denyPatternHitsCommand(pattern: RegExp, command: JudgedCommand): boolean {
  return commandTexts(command).some(text => pattern.test(text));
}

/** Return a matching command for both example checks and the runtime denial reason. */
export function findDeniedCommand(pattern: RegExp, reading: ShellCommandReading): JudgedCommand | undefined {
  return (reading.denyOnly ?? reading.commands).find(command => denyPatternHitsCommand(pattern, command));
}

/** Whether a deny pattern hits the line: its raw text, or any command read in it. */
export function denyPatternHits(pattern: RegExp, line: string, reading: ShellCommandReading): boolean {
  return pattern.test(line) || findDeniedCommand(pattern, reading) !== undefined;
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
  return rules.some(rule => (command.review === undefined || (command.review.kind === "code" && rule.exact))
    && rule.words.length > 0 && (rule.exact ? rule.words.length === words.length : rule.words.length <= words.length)
    && rule.words.every((word, index) => words[index] === word));
}

/** Whether the signed command list covers the known argv of every command. Approval is checked separately. */
export function commandRulesCover(rules: readonly CommandRule[], reading: ShellCommandReading): boolean {
  return reading.plan.status === "parsed" && reading.commands.every(command => commandRulesCoverCommand(rules, command));
}
