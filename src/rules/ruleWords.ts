/**
 * What the signed list of tools says, in words a person can use. The page, the signed row of a change and "what changed
 * since this chat began" all take their sentences from here, so they never describe the same list in two ways.
 */
import { choiceLabel } from "../console/assets/a4Choices.js";
import { patternWords } from "../console/assets/aiRules/patternWords.js";
import { compilePathGlob, matchPathGlob } from "../skills/skillPathGlob.js";
import { TOO_FEW_PEOPLE, type KindOutcome } from "../governor/yesOutcomes.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";
import { canonicalize } from "../utils/json.js";

export { patternWords };
export const toolName = (name: string): string => choiceLabel("tools", name, true);
export const byName = ({ tools }: ToolsConfig): ReadonlyMap<string, ToolDefinition> => new Map(tools.allowedTools.map((tool) => [tool.name, tool]));

const COUNT = ["nobody", "one person", "two people", "three people"];
/** One kind of action in a few words: "Yes, after a yes from one person." */
export function shortOutcome({ outcome, afterYes, peopleNeeded, sentence }: Pick<KindOutcome, "outcome" | "afterYes" | "peopleNeeded" | "sentence">): string {
  if (afterYes === "runs") return outcome === "runs" || peopleNeeded === 0 ? "Yes, without a question."
    : `Yes, after a yes from ${COUNT[peopleNeeded ?? 1] ?? `${peopleNeeded} people`}.${sentence.includes(TOO_FEW_PEOPLE) ? ` ${TOO_FEW_PEOPLE}` : ""}`;
  return afterYes === "simulated" ? "Only tried out in this folder, also after a yes." : `No. ${sentence}`;
}

/** Files that usually hold a key or a password. A list that closes all of these closes "secret files". */
const SECRET_FILES = [".env", "app/.env.local", "certs/server.pem", "certs/server.key", ".ssh/id_rsa", ".npmrc", "secrets/list.txt"];
export function secretsClosed(tool: ToolDefinition): boolean {
  try {
    const globs = (tool.deny?.paths ?? []).map((glob) => compilePathGlob(glob.replace(/^\.\//, "")));
    return SECRET_FILES.every((file) => globs.some((glob) => matchPathGlob(glob, file)));
  } catch { return false; } // AMC cannot read a pattern, so it does not say that the files are closed
}

const wholeFolder = (paths: readonly string[]): boolean => paths.some((path) => /^(?:\.\/)?\*\*$/.test(path));

/** The limits and notes of one line of the list, a sentence for each. */
export function limitWords(tool: ToolDefinition): string[] {
  const { allow, deny } = tool, lines: string[] = [];
  const say = (start: string, items: readonly string[] | undefined): void => { if (items?.length) lines.push(`${start}: ${items.join(", ")}.`); };
  if (allow?.paths?.length) lines.push(wholeFolder(allow.paths) ? "Works in the whole folder." : `Works only in: ${allow.paths.join(", ")}.`);
  say("Closed", deny?.paths);
  say("Only these sites", allow?.hostAllowlist);
  say("Only these programs", allow?.binariesAllowlist);
  say("Only commands that begin with", allow?.commands);
  say("Only exactly these commands", allow?.exactCommands);
  say("Never", deny?.argvRegexDenylist?.map(patternWords));
  if (tool.nativeSandbox) lines.push(tool.nativeSandbox.egress ? `Runs inside the fence. It reaches: ${tool.nativeSandbox.egress.allowHosts.join(", ")}.` : "Runs inside the fence, without the internet.");
  if (tool.maxBytes !== undefined) lines.push(`Reads at most ${tool.maxBytes} bytes at once.`);
  if (tool.requireExecTicket) lines.push("Needs a ticket from an owner each time.");
  if (tool.why) lines.push(`Why: ${tool.why}`);
  return lines;
}

const LISTS = [["allow", "paths", "may work in"], ["deny", "paths", "stays out of"], ["allow", "hostAllowlist", "may reach"], ["allow", "binariesAllowlist", "may start"],
  ["allow", "commands", "may run what begins with"], ["allow", "exactCommands", "may run exactly"], ["deny", "argvRegexDenylist", "never runs"]] as const;
const listed = (tool: ToolDefinition, side: "allow" | "deny", key: string): readonly string[] => (tool[side] as Readonly<Record<string, readonly string[] | undefined>> | undefined)?.[key] ?? [];
const shown = (key: string, items: readonly string[]): string => items.map((item) => key === "argvRegexDenylist" ? patternWords(item) : item).join(", ");
/** One tool's line without its lists and without the examples and notes, which decide nothing. */
const rest = ({ allow, deny, ruleExamples: _examples, why: _why, source: _source, removeWhen: _until, reviewBy: _review, ...tool }: ToolDefinition): string => canonicalize({ ...tool,
  other: [allow, deny].map((side) => Object.fromEntries(Object.entries(side ?? {}).filter(([key]) => !LISTS.some(([, name]) => name === key)))) });

function toolChange(before: ToolDefinition, after: ToolDefinition): string[] {
  const name = toolName(after.name);
  const lines = LISTS.flatMap(([side, key, does]) => {
    const old = listed(before, side, key), now = listed(after, side, key);
    const more = now.filter((item) => !old.includes(item)), less = old.filter((item) => !now.includes(item));
    return [...(more.length > 0 ? [`${name}: from now on it ${does} ${shown(key, more)}.`] : []), ...(less.length > 0 ? [key === "argvRegexDenylist" ? `${name}: Never no longer holds for ${shown(key, less)}.` : `${name}: this is taken out of what it ${does}: ${shown(key, less)}.`] : [])];
  });
  return rest(before) === rest(after) ? lines : [...lines, `${name}: its other limits change.`];
}

export interface ListChange { readonly came: readonly string[]; readonly gone: readonly string[]; readonly words: readonly string[] }
/** What one list does that the other does not. `what` says what happens to a call of a tool that is new. */
export function changeWords(before: ToolsConfig, after: ToolsConfig, what: (tool: ToolDefinition) => string = () => ""): ListChange {
  const old = byName(before), now = byName(after);
  const came = [...now.values()].filter(({ name }) => !old.has(name)), gone = [...old.keys()].filter((name) => !now.has(name));
  const words = [...came.map((tool) => `Switched on: ${toolName(tool.name)}. ${what(tool)}`.trim()), ...gone.map((name) => `Switched off: ${toolName(name)}. No agent can use it here.`),
    ...[...now.values()].flatMap((tool) => { const was = old.get(tool.name); return was === undefined ? [] : toolChange(was, tool); })];
  const others = ({ tools: { version: _version, allowedTools: _tools, ...more } }: ToolsConfig): string => canonicalize(more);
  if (others(before) !== others(after)) words.push("The rules for the whole list change, for example the checks after an edit.");
  return { came: came.map(({ name }) => name), gone, words };
}

const POINT = /^tools: allowedTools\[([^\]]+)\](?:\.(allow|deny)\.(\w+))? /;
/** One point of `configWeakenings.tools` as a sentence. A point without a sentence is shown as it is, never left out. */
export function weakerWords(point: string, before: ToolsConfig, after: ToolsConfig): string {
  const [, id, side, key] = POINT.exec(point) ?? [], name = (id ?? "").replace(/^mcp:[^/]+\//, "");
  const old = byName(before).get(name), now = byName(after).get(name);
  if (now === undefined) return point;
  if (old === undefined) return `Agents may use one more tool: ${toolName(now.name)}.${now.nativeSandbox?.egress ? ` It reaches: ${now.nativeSandbox.egress.allowHosts.join(", ")}.` : ""}`;
  if (side === undefined || key === undefined) return point;
  const does = LISTS.find(([one, list]) => one === side && list === key)?.[2];
  if (does === undefined) return point;
  if ((key === "commands" || key === "exactCommands") && now.allow?.commands === undefined && now.allow?.exactCommands === undefined) return `${toolName(now.name)}: every command may run again, except those under Never.`;
  const [was, is] = [listed(old, side as "allow" | "deny", key), listed(now, side as "allow" | "deny", key)];
  if (side === "deny") return `${toolName(now.name)}: no longer closed: ${shown(key, was.filter((item) => !is.includes(item)))}.`;
  const more = is.filter((item) => !was.includes(item));
  return more.length > 0 ? `${toolName(now.name)}: it ${does} more: ${shown(key, more)}.` : `${toolName(now.name)}: a limit ends.`;
}
