/**
 * What the signed list of tools says, in words a person can use. The page, the signed row of a change and "what changed
 * since this chat began" all take their sentences from here, so they never describe the same list in two ways.
 */
import { choiceLabel } from "../console/assets/a4Choices.js";
import { patternWords } from "../console/assets/aiRules/patternWords.js";
import { compilePathGlob, matchPathGlob } from "../skills/skillPathGlob.js";
import { TOO_FEW_PEOPLE, type KindOutcome } from "../governor/yesOutcomes.js";
import { BACKGROUND_TOOLS } from "../setup/startingRules.js";
import { PROTECTED_DENY_GLOBS, SECRET_PATHS } from "../toolhub/closedPaths.js";
import { defaultToolsConfig, type ToolDefinition, type ToolsConfig } from "../toolhub/toolsSchema.js";
import { canonicalize } from "../utils/json.js";
import { checkChange, checkWeaker } from "./checkWords.js";
import { fenceChange, fenceExtras, fenceWeaker, keysChange, KEYS_OPEN } from "./fenceWords.js";
import { folderChange, folderWeaker } from "./folderWords.js";
import { closedName, closesFiles, LOOKING, LOOKS } from "./keptNames.js";

export { closedName, patternWords };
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

/** What the sites on a tool's line let agents do. Null for a tool that is not AMC's own web tool. */
const siteWords = (name: string, sites: string): string | null => name === "web_fetch" ? `Agents may open pages on: ${sites}.` : name === "web_search" ? `Agents may search with: ${sites}.` : null;
const CARRIES = "An address can carry words out of this folder.";

export const wholeFolder = (paths: readonly string[]): boolean => paths.some((path) => /^(?:\.\/)?\*\*$/.test(path));

type Fence = NonNullable<ToolDefinition["nativeSandbox"]>;
const remoteWords = ({ backend }: NonNullable<Fence["remote"]>): string => backend === "container" ? "They run in a container and not behind the fence of this computer." : `They do not run behind the fence of this computer. ${backend} runs them.`;

/** What runs without a question by this line: all commands that only look as one entry, then each whole command. */
const withoutQuestion = ({ questions }: ToolDefinition): readonly string[] => [...(questions?.looking ? [LOOKS] : []), ...(questions?.skip ?? [])];

/** The limits and notes of one line of the list, a sentence for each. */
export function limitWords(tool: ToolDefinition): string[] {
  const { allow, deny } = tool, lines: string[] = [];
  const say = (start: string, items: readonly string[] | undefined): void => { if (items?.length) lines.push(`${start}: ${items.join(", ")}.`); };
  if (allow?.paths?.length) lines.push(wholeFolder(allow.paths) ? "Works in the whole folder." : `Works only in: ${allow.paths.join(", ")}.`);
  say("Closed", deny?.paths?.map(closedName));
  say("Only these sites", allow?.hostAllowlist);
  say("Only these programs", allow?.binariesAllowlist);
  say("Only commands that begin with", allow?.commands);
  say("Only exactly these commands", allow?.exactCommands);
  say("Never", deny?.argvRegexDenylist?.map(patternWords));
  say("Always asks", tool.questions?.always);
  say("Runs without a question", withoutQuestion(tool));
  say("Commands may not open", tool.nativeSandbox?.hiddenNames?.map(closedName));
  if (tool.nativeSandbox?.remote) lines.push(remoteWords(tool.nativeSandbox.remote));
  else if (tool.nativeSandbox) lines.push(tool.nativeSandbox.egress ? `Runs inside the fence. It reaches: ${tool.nativeSandbox.egress.allowHosts.join(", ")}.` : "Runs inside the fence, without the internet.");
  if (tool.nativeSandbox?.homeReading) lines.push("On a Mac it reads nothing else of the home folder.");
  if (tool.nativeSandbox && fenceExtras(tool.nativeSandbox)) lines.push(fenceExtras(tool.nativeSandbox).trim());
  lines.push(...(tool.folders ?? []).map(({ path, agent }) => `The agent ${agent} reads in: ${path}.`));
  if (tool.maxBytes !== undefined) lines.push(`Reads at most ${tool.maxBytes} bytes at once.`);
  if (tool.requireExecTicket) lines.push("Needs a ticket from an owner each time.");
  if (tool.why) lines.push(`Why: ${tool.why}`);
  return lines;
}

/** The limits that a tool brings along when it comes back, without those that every new line of this tool has. */
function broughtWords(tool: ToolDefinition): string[] {
  const own = ({ allow, deny, nativeSandbox: _fence, folders: _folders, ...line }: ToolDefinition): string[] => limitWords({ ...line,
    allow: { ...allow, ...(allow?.paths && wholeFolder(allow.paths) ? { paths: undefined } : {}), ...(siteWords(line.name, "") === null ? {} : { hostAllowlist: undefined }) },
    deny: { ...deny, paths: deny?.paths?.filter((glob) => !SECRET_PATHS.includes(glob) && !PROTECTED_DENY_GLOBS.includes(glob)) } });
  const plain = defaultToolsConfig().tools.allowedTools.find(({ name }) => name === tool.name), usual = plain === undefined ? [] : own(plain);
  return [...own(tool).filter((line) => !usual.includes(line)), ...(closesFiles(tool) && !secretsClosed(tool) ? ["Files that usually hold secrets are not closed for it."] : [])];
}

const LISTS = [["allow", "paths", "may work in"], ["deny", "paths", "stays out of"], ["allow", "hostAllowlist", "may reach"], ["allow", "binariesAllowlist", "may start"],
  ["allow", "commands", "may run what begins with"], ["allow", "exactCommands", "may run exactly"], ["deny", "argvRegexDenylist", "never runs"],
  ["nativeSandbox", "hiddenNames", "may not open"], ["nativeSandbox", "egress", "may reach"], ["questions", "always", "always asks before"], ["questions", "skip", "runs without a question"]] as const;
type Side = typeof LISTS[number][0];
const listed = (tool: ToolDefinition, side: Side, key: string): readonly string[] => key === "egress" ? tool.nativeSandbox?.egress?.allowHosts ?? [] : key === "skip" ? withoutQuestion(tool) : (tool[side] as Readonly<Record<string, readonly string[] | undefined>> | undefined)?.[key] ?? [];
const shown = (key: string, items: readonly string[]): string => [...new Set(items.map((item) => key === "argvRegexDenylist" ? patternWords(item) : closedName(item)))]
  .filter((item, _at, all) => !(item.endsWith("/") && all.includes(item.slice(0, -1)))).join(", ");
/** One tool's line without its lists and without the examples and notes, which decide nothing. */
const rest = ({ allow, deny, nativeSandbox, folders: _folders, questions: _questions, ruleExamples: _examples, why: _why, source: _source, removeWhen: _until, reviewBy: _review, ...tool }: ToolDefinition, fenced = true): string => canonicalize({ ...tool,
  fence: fenced && nativeSandbox ? { ...nativeSandbox, hiddenNames: null, egress: null, localServers: null, homeReading: null, environmentNames: null, times: null, maxProcesses: null, afterWeb: null, sitesAfterWeb: null } : null, other: [allow, deny].map((side) => Object.fromEntries(Object.entries(side ?? {}).filter(([key]) => !LISTS.some(([, name]) => name === key)))) });

/** AMC's filter sees the name of a site and not what goes there, so the owner reads this with every site. */
const SENDS_TOO = "A command can also send something to a site that is open, not only load from it.";
/** What it means that a command may listen on this computer. */
const serverWords = (reach: readonly number[]): string => `Commands may start servers on this computer, for example for a test, and use them. Other programs here stay closed${reach.length > 0 ? `, except on ${reach.length === 1 ? "port" : "the ports"} ${reach.join(", ")}` : ""}. AMC does not see what a command sends to such a server.`;
const FROM_NETWORK = "Such a server may also be reached from other devices in your network when it listens on every address of this Mac.";
/** What a fence lets commands do that ran without files to change before. Whatever is not usual in it has its own words. */
const fenceWords = (fence: Fence): string => wordsOfFence(fence, fenceExtras(fence));
function wordsOfFence({ egress, writableDirectories, kind: _kind, hiddenNames: _hidden, homeReading: _home, environmentNames: _given, remote, readDeny, maxProcesses: _programs, times: _times, afterWeb: _web, sitesAfterWeb: _sites, localServers, ...others }: Fence, extras: string): string {
  const wide = writableDirectories.filter((place) => place !== "."), whole = wide.length < writableDirectories.length, more = Object.keys(others);
  const change = whole ? `Commands can change files in this folder.${wide.length > 0 ? ` They can also change files in: ${wide.join(", ")}.` : ""}` : wide.length > 0 ? `Commands can change files in: ${wide.join(", ")}.` : "Commands can change no file here.";
  return `${change}${remote ? ` ${remoteWords(remote)}` : ""}${readDeny?.length ? ` They may not open: ${readDeny.join(", ")}.` : ""}${extras}${egress ? ` They can reach: ${egress.allowHosts.join(", ")}. ${SENDS_TOO}` : ""}${localServers ? ` ${serverWords(localServers.reach)}` : ""}${more.length > 0 ? ` The list also sets ${more.join(", ")} for them.` : ""}`;
}
function serverChange({ nativeSandbox: was }: ToolDefinition, { nativeSandbox: is }: ToolDefinition): string[] {
  if (was?.localServers === undefined && is?.localServers === undefined) return [];
  if (is?.localServers === undefined) return ["Commands can no longer start servers on this computer."];
  if (was?.localServers === undefined) return [serverWords(is.localServers.reach)];
  const more = is.localServers.reach.filter((port) => !was.localServers!.reach.includes(port)), less = was.localServers.reach.filter((port) => !is.localServers!.reach.includes(port));
  return [...(more.length > 0 ? [portWords(more)] : []), ...(less.length > 0 ? [`Commands can no longer use the programs on these ports: ${less.join(", ")}.`] : [])];
}
const portWords = (ports: readonly number[]): string => `Commands can use the program that listens on this computer on port ${ports.join(", ")}, with everything that it lets anybody do there.`;
function toolChange(before: ToolDefinition, after: ToolDefinition, files: readonly ToolDefinition[]): string[] {
  const name = toolName(after.name), fence = before.nativeSandbox === undefined && after.nativeSandbox !== undefined;
  const lines = LISTS.flatMap(([side, key, does]) => {
    const old = listed(before, side, key), now = listed(after, side, key);
    const more = now.filter((item) => !old.includes(item)), less = old.filter((item) => !now.includes(item));
    if (key === "egress") return fence ? [] : [...(more.length > 0 ? [`Commands can reach: ${shown(key, more)}.`] : []), ...(less.length > 0 ? [`Commands can no longer reach: ${shown(key, less)}.`] : [])];
    if (key === "hiddenNames") return [...(more.length > 0 ? [`Commands may not read or change these files: ${shown(key, more)}.`] : []), ...(less.length > 0 ? [`Commands may read and change these files again: ${shown(key, less)}.`] : [])];
    if (key === "skip") return [...(more.length > 0 ? [`Runs without a question from now on: ${shown(key, more)}.`] : []), ...(less.length > 0 ? [`Asks again: ${shown(key, less)}.`] : [])];
    if (key === "hostAllowlist" && siteWords(after.name, "") !== null) return [...(more.length > 0 ? [siteWords(after.name, shown(key, more))!] : []), ...(less.length > 0 ? [`Agents can no longer ${after.name === "web_fetch" ? "open pages on" : "search with"}: ${shown(key, less)}.`] : [])];
    if (key === "always") return [...(more.length > 0 ? [`Always asks from now on: ${shown(key, more)}.`] : []), ...(less.length > 0 ? [`No longer always asks: ${shown(key, less)}.`] : [])];
    // The same names for every file tool are one sentence, not one for each tool.
    if (side === "deny" && key === "paths" && closesFiles(after) && files.every((tool) => more.every((glob) => listed(tool, side, key).includes(glob)) && !less.some((glob) => listed(tool, side, key).includes(glob)))) {
      return [...(more.length > 0 ? [`Closed from now on: ${shown(key, more)}.`] : []), ...(less.length > 0 ? [`No longer closed: ${shown(key, less)}.`] : [])];
    }
    // The first command on one of these two lists closes every other command, and without the last one every command may run again.
    if (key === "commands" || key === "exactCommands") {
      const [none, all] = [before, after].map(({ allow }) => allow?.commands === undefined && allow?.exactCommands === undefined), these = key === "commands" ? "what begins with" : "exactly";
      return [...(more.length > 0 ? [`${name}: from now on it may ${none ? "run only" : "also run"} ${these} ${shown(key, more)}.`] : []),
        ...(less.length > 0 ? [all ? `${name}: from now on it may run every command again, not only ${these} ${shown(key, less)}.` : `${name}: it may no longer run ${these} ${shown(key, less)}.`] : [])];
    }
    return [...(more.length > 0 ? [`${name}: from now on it ${does} ${shown(key, more)}.`] : []), ...(less.length > 0 ? [key === "argvRegexDenylist" ? `${name}: Never no longer holds for ${shown(key, less)}.` : `${name}: this is taken out of what it ${does}: ${shown(key, less)}.`] : [])];
  });
  return [...(fence ? [fenceWords(after.nativeSandbox!)] : [...fenceChange(before, after), ...serverChange(before, after)]), ...lines, ...folderChange(before, after), ...(rest(before, !fence) === rest(after, !fence) ? [] : [`${name}: its other limits change.`])];
}

/** A command in the background is four tools and one thing to a person, who reads one sentence when all four come or go. */
const BACKGROUND = "a command in the background, such as a server", [START] = BACKGROUND_TOOLS;
const isBackground = (name: string): boolean => BACKGROUND_TOOLS.some((tool) => tool.name === name);
const allFour = (names: readonly string[]): boolean => BACKGROUND_TOOLS.every(({ name }) => names.includes(name));
const inWords = (names: readonly string[]): (readonly [name: string, title: string])[] => allFour(names)
  ? names.flatMap((name) => !isBackground(name) ? [[name, toolName(name)] as const] : name === START!.name ? [[name, `Run ${BACKGROUND}`] as const] : []) : names.map((name) => [name, toolName(name)] as const);

export interface ListChange { readonly came: readonly string[]; readonly gone: readonly string[]; readonly words: readonly string[] }
/** What one list does that the other does not. `what` says what happens to a call of a tool that is new. */
export function changeWords(before: ToolsConfig, after: ToolsConfig, what: (tool: ToolDefinition) => string = () => ""): ListChange {
  const old = byName(before), now = byName(after);
  const came = [...now.values()].filter(({ name }) => !old.has(name)), gone = [...old.keys()].filter((name) => !now.has(name));
  const files = [...now.values()].filter(closesFiles);
  const words = [...new Set([...inWords(came.map(({ name }) => name)).map(([name, title]) => [now.get(name)!, title] as const).map(([tool, title]) => [`Switched on: ${title}.`, what(tool), siteWords(tool.name, (tool.allow?.hostAllowlist ?? []).join(", ")), ...folderChange(undefined, tool), ...broughtWords(tool)].filter(Boolean).join(" ")), ...inWords(gone).map(([, title]) => `Switched off: ${title}. No agent can use it here.`),
    ...[...now.values()].flatMap((tool) => { const was = old.get(tool.name); return was === undefined ? [] : toolChange(was, tool, files); })])];
  words.push(...checkChange(before, after), ...keysChange(before, after));
  const others = ({ tools: { version: _version, allowedTools: _tools, afterEdits: _checks, contentGuard: _keys, ...more } }: ToolsConfig): string => canonicalize(more);
  if (others(before) !== others(after)) words.push("The rules for the whole list change.");
  return { came: came.map(({ name }) => name), gone, words };
}

/** On a Mac the fence leaves reading open outside this folder, or outside the home folders. */
export const readsOutside = (who: "it" | "they", tool: ToolDefinition): string => process.platform !== "darwin" ? "" : tool.nativeSandbox?.homeReading === undefined
  ? ` On a Mac ${who} can also read files outside this folder, except the places where programs keep keys.` : ` On a Mac ${who} can read nothing else of your home folder, except your tools.`;
/** What the owner reads before a command loses its question. */
function skipWords(tool: ToolDefinition, all: readonly string[]): string {
  const looks = all.includes(LOOKS) ? "Commands that only look run without asking you, for example ls src, cat README.md and git status. They also show the AI what stands in files that are not closed." : "";
  const commands = all.filter((command) => command !== LOOKS);
  if (commands.length === 0) return looks;
  return `${looks}${looks && " "}${exactWords(tool, commands)}`;
}
function exactWords(tool: ToolDefinition, commands: readonly string[]): string {
  const sites = tool.nativeSandbox?.egress?.allowHosts, one = commands.length === 1, they = one ? "it" : "they", start = `${commands.join(", ")} ${one ? "runs" : "run"} without asking you.`;
  if (commands.every((command) => LOOKING.includes(command))) return `${start} ${one ? "It only shows" : "They only show"} names, for example of files and branches, not what is in the files.`;
  return `${start} An agent can change what ${one ? "it does" : "they do"}, for example the tests behind npm test. `
    + `${one ? "It" : "They"} can change files in this folder, and ${sites ? `${they} can reach: ${sites.join(", ")}` : `${they} cannot reach the network`}.${readsOutside(they, tool)}`;
}

const POINT = /^tools: allowedTools\[([^\]]+)\](?:\.(allow|deny|nativeSandbox|questions|folders)(?:\.(\w+)(?:\.\w+)?)?)? /;
/** One point of `configWeakenings.tools` as a sentence. A point without a sentence is shown as it is, never left out. */
export function weakerWords(point: string, before: ToolsConfig, after: ToolsConfig): string {
  if (point.startsWith("tools: afterEdits")) return checkWeaker(point, before, after);
  if (point.startsWith("tools: contentGuard")) return KEYS_OPEN;
  const [, id, side, key] = POINT.exec(point) ?? [], name = (id ?? "").replace(/^mcp:[^/]+\//, "");
  const old = byName(before).get(name), now = byName(after).get(name);
  if (now === undefined) return point;
  if (now.folders !== undefined && (old === undefined || point.startsWith(`tools: allowedTools[${now.name}].folders `))) return folderWeaker(old, now);
  if (old === undefined && isBackground(now.name) && allFour([...byName(after).keys()])) return `Agents may also run ${BACKGROUND}.`;
  if (old === undefined) return `Agents may use one more tool: ${toolName(now.name)}.${now.nativeSandbox ? ` ${fenceWords(now.nativeSandbox)}` : ""}${siteWords(now.name, "") === null ? "" : ` ${siteWords(now.name, (now.allow?.hostAllowlist ?? []).join(", "))} ${CARRIES}`}${now.questions ? ` ${skipWords(now, withoutQuestion(now))}`.trimEnd() : ""}`;
  if (side === "nativeSandbox" && key === undefined && old.nativeSandbox === undefined && now.nativeSandbox !== undefined) return fenceWords(now.nativeSandbox);
  if (side === undefined || key === undefined) return point;
  if (key === "localServers") return old.nativeSandbox?.localServers === undefined ? `${serverWords(now.nativeSandbox?.localServers?.reach ?? [])} ${FROM_NETWORK}` : portWords((now.nativeSandbox?.localServers?.reach ?? []).filter((port) => !old.nativeSandbox!.localServers!.reach.includes(port)));
  const limit = side === "nativeSandbox" ? fenceWeaker(key, old, now) : null;
  if (limit) return limit;
  if (key === "looking") return skipWords(now, [LOOKS]);
  const does = LISTS.find(([one, list]) => one === side && list === key)?.[2];
  if (does === undefined) return point;
  if ((key === "commands" || key === "exactCommands") && now.allow?.commands === undefined && now.allow?.exactCommands === undefined) return `${toolName(now.name)}: every command may run again, except those under Never.`;
  const [was, is] = [listed(old, side as Side, key), listed(now, side as Side, key)], less = was.filter((item) => !is.includes(item));
  if (key === "egress") return `Commands can reach more web sites: ${shown(key, is.filter((item) => !was.includes(item)))}. ${SENDS_TOO}${now.questions?.skip ? ` This also counts for commands that run without a question.` : ""}`;
  if (key === "hiddenNames") return `Commands may read and change these files again: ${shown(key, less)}.`;
  if (key === "always") return `AMC no longer always asks before: ${shown(key, less)}.`;
  if (key === "skip") return skipWords(now, is.filter((item) => item !== LOOKS && !was.includes(item)));
  if (side === "deny" && key === "paths" && closesFiles(now) && ![...byName(after).values()].some((tool) => closesFiles(tool) && less.some((glob) => listed(tool, "deny", key).includes(glob)))) return `These files are no longer closed: ${shown(key, less)}.`;
  if (side === "deny") return `${toolName(now.name)}: no longer closed: ${shown(key, less)}.`;
  const more = is.filter((item) => !was.includes(item));
  if (key === "hostAllowlist" && more.length > 0 && siteWords(now.name, "") !== null) return `${siteWords(now.name, shown(key, more))} ${CARRIES}`;
  return more.length > 0 ? `${toolName(now.name)}: it ${does} more: ${shown(key, more)}.` : `${toolName(now.name)}: a limit ends.`;
}
