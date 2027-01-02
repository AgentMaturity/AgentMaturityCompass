/**
 * "Let agents run commands here": one step that writes the line for commands with its fence into the signed list and,
 * when the owner wants it, the rule that the own yes is enough. The list is signed first. If the second step stops,
 * commands still need as many people as before.
 */
import { budgetForAgent, loadVerifiedBudgetsConfig } from "../budgets/budgets.js";
import { kindOutcomes, rulesInForce, type RulesInForce } from "../governor/yesOutcomes.js";
import { nativeShellReadiness } from "../sandbox/nativeShellGate.js";
import { BACKGROUND_TOOLS, fencedCommandTool } from "../setup/startingRules.js";
import { SECRET_PATHS } from "../toolhub/closedPaths.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";
import { sha256Hex } from "../utils/hash.js";
import { commandsFenced } from "./callRule.js";
import { aboutChecks } from "./checkWords.js";
import { commandRulesView, type CommandRulesView } from "./commandRules.js";
import { editCommandSites, PACKAGES_RUN, type SetId } from "./commandSites.js";
import { changeList, ListRefusal, type ListChangeInput, type ListEdit, type ListPreview, type ListSigned } from "./listChange.js";
import { asksForTwoAgain, namedOwnerRefusal, oneIsEnough, ownYesOn, ownYesRefusal, previewOwnYes, signOwnYes, withoutOwnYes, type OwnYesKind } from "./ownYes.js";
import { namesOfToday } from "./closedNames.js";
import { byName, patternWords, readsOutside } from "./ruleWords.js";
import { closedByCompany, earlierLists, lastList, limitsUnknown, type Earlier } from "./toolSwitch.js";

const FENCE = fencedCommandTool().nativeSandbox!;

/** Why commands cannot be switched on here, or null. The way without a fence is never offered. */
export function commandsRefusal(workspace: string): string | null {
  if (closedByCompany(fencedCommandTool())) return "Your organisation does not allow commands on this computer.";
  const { decision, reason } = nativeShellReadiness(workspace);
  if (decision === "confined") return null;
  // Keep the installation steps. The terminal explains its own shell options.
  const detail = reason
    ?.replace("; AMC does not fall back to an unconfined Linux shell.", ".")
    .replace(" AMC never falls back to an unconfined Linux shell.", "");
  return `Commands need a fence here, and AMC found none.${process.platform === "darwin" || !detail ? "" : ` ${detail}`}`;
}

interface CommandLine { readonly tool: ToolDefinition; readonly version: ToolsConfig["tools"]["version"] }
/** The line that commands get: the one that stands here or stood here last, with all its limits, and the fence around this folder without the internet, the closed files and, on a Mac, the rest of the home folder. What ran without a question asks again. */
function commandLine(now: ToolsConfig, earlier: Earlier): CommandLine {
  const here = byName(now).get("bash"), before = here === undefined ? lastList(earlier, "bash").list : undefined;
  const last = here ?? before?.tools.allowedTools.find(({ name }) => name === "bash") ?? fencedCommandTool();
  const { questions, ...line } = last, always = questions?.always === undefined ? {} : { questions: { always: questions.always } };
  const { remote: _remote, egress: _egress, localServers: _servers, afterWeb: _web, ...fence } = last.nativeSandbox ?? FENCE;
  const hiddenNames = [...new Set([...SECRET_PATHS, ...namesOfToday(now)])];
  return { tool: { ...line, ...always, nativeSandbox: { ...fence, homeReading: "closed", hiddenNames } }, version: 4 };
}

const edit = (workspace: string): ListEdit => (document, now) => {
  const list = ["tools", "allowedTools"], at = now.tools.allowedTools.findIndex(({ name }) => name === "bash");
  if (now.tools.allowedTools[at]?.nativeSandbox !== undefined) return now; // nothing to change
  const { tool, version } = commandLine(now, earlierLists(workspace));
  if (at < 0) document.addIn(list, document.createNode(JSON.parse(JSON.stringify(tool))));
  else document.setIn([...list, at, "nativeSandbox"], document.createNode(JSON.parse(JSON.stringify(tool.nativeSandbox))));
  const { skip, looking } = now.tools.allowedTools[at]?.questions ?? {}, free = Object.keys({ ...(skip && { skip }), ...(looking && { looking }) });
  if (free.length > 0) for (const key of tool.questions === undefined ? [null] : free) document.deleteIn([...list, at, "questions", ...(key === null ? [] : [key])]);
  if (version !== now.tools.version) document.setIn(["tools", "version"], version);
  const tools = now.tools.allowedTools, here = byName(now), more = BACKGROUND_TOOLS.filter(({ name }) => !here.has(name));
  for (const one of more) document.addIn(list, document.createNode({ ...one }));
  return { tools: { ...now.tools, version, allowedTools: [...at < 0 ? [...tools, tool] : tools.map((one, index) => index === at ? tool : one), ...more] } };
};

export interface CommandsView {
  /** "folder": commands run, and they can change no file here. */
  readonly state: "off" | "folder" | "on";
  /** Why they cannot be switched on, or null. */
  readonly refusal: string | null;
  /** What the owner reads first. */
  readonly about: readonly string[];
  /** What never runs, and what may run at all. Null: commands are off. */
  readonly rules: CommandRulesView | null;
  /** The rule that the own yes is enough. `refusal` says why it cannot be chosen, `ask` whether AMC asks if it should be two people again. */
  readonly ownYes: OwnYesView;
  /** One yes is enough for every command here already, so the form offers to let the AI look around without that rule. */
  readonly oneYes: boolean;
  /** Commands come on for the first time, in an ordinary folder of one person: the form has the tick for looking around set. */
  readonly lookFirst: boolean;
}
export interface OwnYesView { readonly on: boolean; readonly refusal: string | null; readonly ask: boolean }
export const ownYesView = (rules: RulesInForce, kind: OwnYesKind, fenced = true): OwnYesView => ({ on: ownYesOn(rules.approvals, kind), ask: asksForTwoAgain(rules).includes(kind),
  refusal: oneIsEnough(rules.approvals, kind) ? kind === "commands" ? "One yes is enough here, also for deleting and moving files." : "One yes is enough here, also for the tools of other programs." : ownYesRefusal(rules, kind, fenced) });

export function commandsView(rules: RulesInForce & { readonly tools: ToolsConfig }, earlier: Earlier): CommandsView {
  const { workspace, tools } = rules, here = byName(tools).get("bash");
  const state = here === undefined ? "off" : here.nativeSandbox === undefined ? "folder" : "on", refusal = commandsRefusal(workspace);
  return { state, refusal, about: state === "on" || refusal !== null ? [] : aboutCommands(rules, commandLine(tools, earlier).tool), rules: here === undefined ? null : commandRulesView(workspace, tools),
    ownYes: ownYesView(rules, "commands", state === "on" ? commandsFenced(workspace) : refusal === null), oneYes: oneIsEnough(rules.approvals, "commands"),
    lookFirst: state === "off" && refusal === null && namedOwnerRefusal(workspace, rules) === null && lastList(earlier, "bash").list === undefined };
}

/** What a person reads first about commands, on the page and at the terminal. */
export const FENCED = "Commands run inside a fence. They can change files in this folder, and they reach no web site that you do not open. AMC asks before each one.";
const CLOSED_FOR_COMMANDS = "A command cannot open secret files such as .env. Programs that read .env when they start, for example tests, then fail.";
/** `git show` reads an old .env out of Git's own store, and no name closes that. */
export const KEPT_IN_GIT = "What Git has kept can still be read, for example an older .env.";
/** The sentences for the form. The last two are true today and stop people who do not know them. */
function aboutCommands({ workspace }: RulesInForce, tool: ToolDefinition): string[] {
  const never = (tool.deny?.argvRegexDenylist ?? []).map(patternWords);
  let perDay: number | undefined;
  try { perDay = budgetForAgent(loadVerifiedBudgetsConfig(workspace), "default")?.daily.maxToolExecutes.WRITE_HIGH; } catch { perDay = 0; }
  return [FENCED,
    `${CLOSED_FOR_COMMANDS} ${KEPT_IN_GIT}${readsOutside("it", tool)}`,
    ...(never.length > 0 ? [`These never run: ${never.join(", ")}.`] : []),
    ...(perDay === undefined ? [] : [perDay === 1 ? "1 command may run here in a day." : `${perDay} commands may run here in a day.`])];
}

export const rulesNow = (workspace: string): RulesInForce => ({ ...rulesInForce(workspace), own: { state: "none", digest: null } });
/** The same without an own yes for commands from before, which ends when commands come back. */
function rulesAfterwards(workspace: string): RulesInForce {
  const rules = rulesNow(workspace), { approvals } = rules;
  return approvals !== null && ownYesOn(approvals, "commands") && !oneIsEnough(approvals, "commands") ? { ...rules, approvals: withoutOwnYes(approvals, ["commands"]) } : rules;
}
/** `confirmOwner` asks for the password of the owner once more, and throws without the right one. A person at the local terminal (`terminal`) confirms there, so nobody asks for a password. */
type Change = Omit<ListChangeInput, "edit"> & { readonly confirmOwner: () => Promise<void> };

/** Where the own yes is not enough, or a yes opens no page: the owner reads it before signing. */
const ownYesNotes = (workspace: string, kinds: readonly OwnYesKind[]): string[] => [...(kinds.length > 0 ? ["Your own yes does not count for work that goes on after you leave."] : []), ...(kinds.includes("web") && kindOutcomes(rulesNow(workspace), ["NETWORK_EXTERNAL"], "web_fetch")[0]!.afterYes === "simulated"
  ? ["AMC only simulates opening a web page here for now, also after your yes."] : [])];

/** Without `approve` it says what would change. The digest covers both files, so the owner signs what stood on the page. `sets`: the groups of web sites that commands may reach from the start. `more`: what else goes on the list with them. */
export async function letCommandsRun(input: Change & { readonly terminal?: true }, kinds: readonly OwnYesKind[], sets: readonly SetId[] = [], more: ListEdit = (_document, now) => now): Promise<ListPreview | ListSigned> {
  const { workspace, approve } = input, refusal = commandsRefusal(workspace);
  if (refusal !== null) throw new ListRefusal("NOT_POSSIBLE", refusal);
  const list = (approved: Pick<ListChangeInput, "approve"> = {}) => changeList({ ...input, approve: undefined, edit: (document, now) => {
    const running = edit(workspace)(document, now) as ToolsConfig;
    return more(document, sets.length === 0 ? running : editCommandSites(workspace, { sets, on: true })(document, running) as ToolsConfig);
  }, tried: (before, after) => [limitsUnknown(workspace, before, after), sets.some((id) => id !== "github") ? PACKAGES_RUN : null, aboutChecks(before, after)].filter(Boolean).join(" ") || null, signsNext: kinds,
  outcomeOf: kinds.includes("commands") ? ({ name }) => name === "bash" || BACKGROUND_TOOLS.some((one) => one.name === name) ? "It runs inside the fence." : undefined : undefined, ...approved });
  const again = () => ({ rules: rulesAfterwards(workspace), kinds, on: true, fenced: true, terminal: input.terminal });
  let seen: ListPreview;
  const own = kinds.length > 0 ? previewOwnYes(again()) : null;
  try { seen = await list() as ListPreview; }
  catch (error) {
    // Somebody was faster, or the owner signs an old page.
    if (approve !== undefined && error instanceof ListRefusal && error.code === "NOTHING_TO_CHANGE") throw new ListRefusal("RULES_CHANGED", "It changed while you were reading. Open it again.", error);
    throw error;
  }
  const both: ListPreview = { ...seen, ...(!input.terminal && { password: true }), ...(own !== null && { also: [...seen.also, ...ownYesNotes(workspace, kinds)], words: [...seen.words, ...own.words], weaker: [...seen.weaker, ...own.weaker], digest: sha256Hex(`${seen.digest}:${own.digest}`) }) };
  if (approve === undefined) return both;
  if (approve !== both.digest) throw new ListRefusal("RULES_CHANGED", "It changed while you were reading. Open it again.");
  const open = both.weaker.filter((point) => input.confirmed?.includes(point) !== true);
  if (open.length > 0) throw new ListRefusal("CONFIRM_WEAKER", `This makes AMC less strict. Confirm each point first: ${open.join(" ")}`);
  if (both.password) await input.confirmOwner();
  const signed = await list({ approve: seen.digest }) as ListSigned;
  if (own !== null) {
    try { await signOwnYes(input, own, again); }
    catch (error) {
      if (error instanceof ListRefusal && error.code === "CHANGE_STOPPED") throw error; // that step may count already
      throw new ListRefusal("CHANGE_STOPPED", "Commands are on now, but your own yes is not enough yet: that step stopped. Open the page again to see which rules count now.", error);
    }
  }
  return { ...signed, ...both, signed: true };
}

/** The own yes alone: on, or two people again. */
export async function changeOwnYes(input: Change & { readonly terminal?: true }, kind: OwnYesKind, on: boolean): Promise<ListPreview | { readonly signed: true; readonly digest: string; readonly words: readonly string[]; readonly weaker: readonly string[]; readonly also: readonly string[]; readonly eventId: string }> {
  const { workspace, approve } = input, again = () => ({ rules: rulesNow(workspace), kinds: [kind], on, fenced: commandsFenced(workspace), terminal: input.terminal });
  input.checkOwner();
  const seen = previewOwnYes(again()), also = [...(on ? ownYesNotes(workspace, [kind]) : []), on && kind.startsWith("mcp:") ? "A question about this program that is open now comes again, and then your own yes is enough." : "A question that is open now keeps the number it was asked with."];
  if (approve === undefined) return { signed: false, ...seen, also, ...(on && !input.terminal ? { password: true as const } : {}) };
  if (approve !== seen.digest) throw new ListRefusal("RULES_CHANGED", "It changed while you were reading. Open it again.");
  if (seen.weaker.some((point) => input.confirmed?.includes(point) !== true)) throw new ListRefusal("CONFIRM_WEAKER", "This makes AMC less strict. Confirm each point first.");
  if (on && !input.terminal) await input.confirmOwner();
  return { signed: true, ...seen, also, eventId: await signOwnYes(input, seen, again) };
}
