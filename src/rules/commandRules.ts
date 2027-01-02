/** Which commands never run, always ask, run without a question, or are the only ones: what an owner writes in a field becomes an entry of the signed line for commands, and comes back as the same words. */
import { commandRuleWords } from "../enforce/shellCommandJudge.js";
import type YAML from "yaml";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";
import { askRefusal, keepsQuestion, nobodyAsked } from "./commandQuestions.js";
import { closedNames, editClosedNames } from "./closedNames.js";
import { commandsKeepNames, isName, LOOKING, LOOKS, openForCommands } from "./keptNames.js";
import { ListRefusal, type ListEdit } from "./listChange.js";
import { LOOKING_LINES, LOOKING_PROGRAMS } from "./onlyLooks.js";
import { proposedDenyPattern } from "./ruleProposal.js";
import { byName, patternWords } from "./ruleWords.js";

/** "never" and "always": no command that begins with these words, or none without a question. "skip": exactly this command runs without one. "starts" and "exact": the two lists of commands that may run at all. */
export type CommandList = "never" | "always" | "skip" | "starts" | "exact";
const PLACE = { never: ["deny", "argvRegexDenylist"], always: ["questions", "always"], skip: ["questions", "skip"], starts: ["allow", "commands"], exact: ["allow", "exactCommands"] } as const;
/** The version of the list that an entry needs, so that an AMC which would drop it refuses the list instead. */
const NEEDS = { never: 1, always: 4, skip: 4, starts: 2, exact: 2 } as const;
const LONGEST = 256;
const COMMANDS_OFF = "Commands are off in this folder. Let agents run commands first.";

const entries = (tool: ToolDefinition | undefined, list: CommandList): readonly string[] =>
  (tool?.[PLACE[list][0]] as Readonly<Record<string, readonly string[] | undefined>> | undefined)?.[PLACE[list][1]] ?? [];

export interface CommandRulesView {
  /** The entry as the list holds it, which goes back to take it out, and its words. */
  readonly never: readonly { readonly entry: string; readonly words: string }[];
  /** Patterns that somebody wrote by hand. AMC shows them as they are. */
  readonly byHand: readonly string[];
  readonly always: readonly string[];
  /** These run without a question while `asks` is null. Else it says why each command asks here. The words LOOKS stand for all commands that only look. */
  readonly skip: readonly string[];
  readonly asks: string | null;
  /** A few commands that "Let agents look around without a question" would let run. Empty: it is signed, or it would change nothing. */
  readonly looking: readonly string[];
  readonly starts: readonly string[];
  readonly exact: readonly string[];
  readonly notes: readonly string[];
}
/** What the button shows. Three commands say more than all their names. */
const LOOK_LIKE: readonly string[] = ["ls src", "cat README.md", "git status"];
export function commandRulesView(workspace: string, list: ToolsConfig): CommandRulesView {
  const tool = byName(list).get("bash"), all = entries(tool, "never").map((entry) => ({ entry, words: patternWords(entry) })), plain = all.filter(({ entry, words }) => entry !== words);
  const [starts, exact, always, exactly] = [entries(tool, "starts"), entries(tool, "exact"), entries(tool, "always"), entries(tool, "skip")], asks = askRefusal(workspace, list);
  const looks = tool?.questions?.looking === true, skip = [...(looks ? [LOOKS] : []), ...exactly];
  return { never: plain, byHand: all.filter(({ entry, words }) => entry === words).map(({ entry }) => entry), always, skip, asks, looking: asks === null && !looks ? LOOK_LIKE : [], starts, exact,
    notes: [...(plain.some(({ words }) => [...starts, ...exact, ...always, ...skip].includes(words)) ? ["A command that stands in both lists does not run. Never wins."] : []),
      ...(skip.some((one) => always.includes(one)) ? ["A command that stands under Always asks and under Runs without a question asks."] : []),
      ...(looks ? [`Commands that only look: ${[...LOOKING_PROGRAMS, ...LOOKING.filter((one) => one.startsWith("git ")), ...LOOKING_LINES].join(", ")}. AMC asks when it cannot place one word of such a line.`] : []),
      ...(looks && !byName(list).has("fs.read") ? ["Read files is off, so AMC asks before a command that shows what stands in a file."] : []),
      ...(nobodyAsked(workspace) ? ["Nobody has to say yes to a command here, so Always asks changes nothing."] : []),
      ...(byName(list).has("terminal_open") ? ["These rules do not hold in an open terminal."] : [])] };
}

/** The entry for these words. A refusal never repeats them, because they may hold a key. */
export function entryFor(list: CommandList, text: string): string {
  const refuse = (message: string): never => { throw new ListRefusal("NOT_POSSIBLE", message); }, command = text.trim();
  if (command === "") refuse("Write a command first, for example git push.");
  if (command.length > LONGEST) refuse("Shorten the command.");
  const words = commandRuleWords(command);
  if (words === null) return refuse(/[|&;\n]/.test(command) ? "Write one command, without && or |." : "Write the plain words of one command, without signs such as $ or >.");
  if (!/^[\x20-\x7e]+$/.test(command)) refuse("Use plain letters without accents.");
  const pattern = proposedDenyPattern(words.join(" "));
  if (pattern === null) return refuse("This looks like a key or a password. AMC does not write it into a rule.");
  const plain = command.replace(/\s+/g, " "), why = list === "skip" ? keepsQuestion(plain) : null;
  if (why !== null) refuse(why);
  return list === "never" ? pattern : plain;
}

/** The change for `changeList`: adds these words, or takes an entry out as the list holds it. */
export const editCommandRule = (workspace: string, { list, text, on }: { readonly list: CommandList; readonly text: string; readonly on: boolean }): ListEdit => (document, now): ToolsConfig => {
  const at = now.tools.allowedTools.findIndex(({ name }) => name === "bash"), tool = now.tools.allowedTools[at], [side, key] = PLACE[list], old = entries(tool, list);
  if (list === "skip" && text === LOOKS) return letLookAround(workspace, on)(document, now) as ToolsConfig;
  if (tool === undefined) throw new ListRefusal("NOT_POSSIBLE", COMMANDS_OFF);
  const asks = on && list === "skip" ? askRefusal(workspace, now) : null;
  if (asks !== null) throw new ListRefusal("NOT_POSSIBLE", asks);
  const entry = on ? entryFor(list, text) : text, words = list === "never" ? patternWords : (one: string) => one;
  if (on ? old.some((one) => words(one) === words(entry)) : !old.includes(entry)) return now; // nothing to change
  const next = on ? [...old, entry] : old.filter((one) => one !== entry), path = ["tools", "allowedTools", at];
  const { [key]: _old, ...others } = (tool[side] ?? {}) as Record<string, unknown>;
  // An empty list of allowed commands would allow none, so the last entry takes its list along.
  if (next.length === 0) document.deleteIn([...path, side, key]);
  else if (old.length === 0) document.setIn([...path, side, key], document.createNode(next));
  else if (on) document.addIn([...path, side, key], entry);
  else for (let index = old.length - 1; index >= 0; index -= 1) if (old[index] === entry) document.deleteIn([...path, side, key, index]);
  // An example names its rule. Without the rule the file would not check out any more.
  const examples = tool.ruleExamples?.filter(({ rule }) => on || rule !== entry);
  if (examples !== undefined && examples.length !== tool.ruleExamples?.length) {
    if (examples.length > 0) document.setIn([...path, "ruleExamples"], examples); else document.deleteIn([...path, "ruleExamples"]);
  }
  const { ruleExamples: _examples, ...line } = tool;
  const changed = { ...line, [side]: { ...others, ...(next.length > 0 ? { [key]: next } : {}) }, ...(examples?.length ? { ruleExamples: examples } : {}) } as ToolDefinition;
  return withLine(document, now, at, changed, on ? NEEDS[list] : 1);
};
/** The list with another line for commands, and with the version that this line needs. */
function withLine(document: YAML.Document.Parsed, now: ToolsConfig, at: number, line: ToolDefinition, needs: number): ToolsConfig {
  const version = Math.max(now.tools.version, needs) as typeof now.tools.version;
  if (version !== now.tools.version) document.setIn(["tools", "version"], version);
  return { tools: { ...now.tools, version, allowedTools: now.tools.allowedTools.map((one, index) => index === at ? line : one) } };
}

/** The same change for a folder where a command can still open secret files: it closes them first, because only then may a command run without a question. */
export const closingFirst = (workspace: string, edit: ListEdit): ListEdit => (document, now) => edit(document,
  openForCommands(now)?.every(isName) !== false && !commandsKeepNames(now) && closedNames(now)?.commands === "open" ? editClosedNames(workspace, { commands: true })(document, now) as ToolsConfig : now);

/** "Let agents look around without a question": one word of the signed line, for all commands that only look (onlyLooks.ts). `ownYes` as in askRefusal. */
export const letLookAround = (workspace: string, on = true, ownYes = false): ListEdit => (document, now): ToolsConfig => {
  const at = now.tools.allowedTools.findIndex(({ name }) => name === "bash"), tool = now.tools.allowedTools[at], place = ["tools", "allowedTools", at, "questions", "looking"];
  if (tool === undefined) throw new ListRefusal("NOT_POSSIBLE", COMMANDS_OFF);
  const asks = on ? askRefusal(workspace, now, ownYes) : null;
  if (asks !== null) throw new ListRefusal("NOT_POSSIBLE", asks);
  const { looking, ...others } = tool.questions ?? {};
  if ((looking === true) === on) return now; // nothing to change
  if (on) document.setIn(place, true); else document.deleteIn(place);
  return withLine(document, now, at, { ...tool, questions: { ...others, ...(on ? { looking: true } : {}) } }, on ? NEEDS.skip : 1);
};
