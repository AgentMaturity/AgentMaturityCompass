/** "Never this command" and "only these commands": what an owner writes in a field becomes an entry of the signed line for commands, and comes back as the same words. */
import { commandRuleWords } from "../enforce/shellCommandJudge.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";
import { ListRefusal, type ListEdit } from "./listChange.js";
import { proposedDenyPattern } from "./ruleProposal.js";
import { byName, patternWords } from "./ruleWords.js";

/** "never": no command that begins with these words. "starts" and "exact": the two lists of commands that may run at all. */
export type CommandList = "never" | "starts" | "exact";
const PLACE = { never: ["deny", "argvRegexDenylist"], starts: ["allow", "commands"], exact: ["allow", "exactCommands"] } as const;
const LONGEST = 256;

const entries = (tool: ToolDefinition | undefined, list: CommandList): readonly string[] =>
  (list === "never" ? tool?.deny?.argvRegexDenylist : list === "starts" ? tool?.allow?.commands : tool?.allow?.exactCommands) ?? [];

export interface CommandRulesView {
  /** The entry as the list holds it, which goes back to take it out, and its words. */
  readonly never: readonly { readonly entry: string; readonly words: string }[];
  /** Patterns that somebody wrote by hand. AMC shows them as they are. */
  readonly byHand: readonly string[];
  readonly starts: readonly string[];
  readonly exact: readonly string[];
  readonly notes: readonly string[];
}
export function commandRulesView(list: ToolsConfig): CommandRulesView {
  const tool = byName(list).get("bash"), all = entries(tool, "never").map((entry) => ({ entry, words: patternWords(entry) })), plain = all.filter(({ entry, words }) => entry !== words);
  const [starts, exact] = [entries(tool, "starts"), entries(tool, "exact")];
  return { never: plain, byHand: all.filter(({ entry, words }) => entry === words).map(({ entry }) => entry), starts, exact,
    notes: [...(plain.some(({ words }) => [...starts, ...exact].includes(words)) ? ["A command that stands in both lists does not run. Never wins."] : []),
      ...(byName(list).has("terminal_open") ? ["These rules do not hold in an open terminal."] : [])] };
}

/** The entry for these words. A refusal never repeats them, because they may hold a key. */
function entryFor(list: CommandList, text: string): string {
  const refuse = (message: string): never => { throw new ListRefusal("NOT_POSSIBLE", message); }, command = text.trim();
  if (command === "") refuse("Write a command first, for example git push.");
  if (command.length > LONGEST) refuse("Shorten the command.");
  const words = commandRuleWords(command);
  if (words === null) return refuse(/[|&;\n]/.test(command) ? "Write one command, without && or |." : "Write the plain words of one command, without signs such as $ or >.");
  if (!/^[\x20-\x7e]+$/.test(command)) refuse("Use plain letters without accents.");
  const pattern = proposedDenyPattern(words.join(" "));
  if (pattern === null) return refuse("This looks like a key or a password. AMC does not write it into a rule.");
  return list === "never" ? pattern : command.replace(/\s+/g, " ");
}

/** The change for `changeList`: adds these words, or takes an entry out as the list holds it. */
export const editCommandRule = ({ list, text, on }: { readonly list: CommandList; readonly text: string; readonly on: boolean }): ListEdit => (document, now) => {
  const at = now.tools.allowedTools.findIndex(({ name }) => name === "bash"), tool = now.tools.allowedTools[at], [side, key] = PLACE[list], old = entries(tool, list);
  if (tool === undefined) throw new ListRefusal("NOT_POSSIBLE", "Commands are off in this folder. Let agents run commands first.");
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
  const examples = tool.ruleExamples?.filter(({ rule }) => on || rule !== entry), version = on && list !== "never" ? Math.max(now.tools.version, 2) as typeof now.tools.version : now.tools.version;
  if (examples !== undefined && examples.length !== tool.ruleExamples?.length) {
    if (examples.length > 0) document.setIn([...path, "ruleExamples"], examples); else document.deleteIn([...path, "ruleExamples"]);
  }
  if (version !== now.tools.version) document.setIn(["tools", "version"], version);
  const { ruleExamples: _examples, ...line } = tool;
  const changed = { ...line, [side]: { ...others, ...(next.length > 0 ? { [key]: next } : {}) }, ...(examples?.length ? { ruleExamples: examples } : {}) } as ToolDefinition;
  return { tools: { ...now.tools, version, allowedTools: now.tools.allowedTools.map((one, index) => index === at ? changed : one) } };
};
