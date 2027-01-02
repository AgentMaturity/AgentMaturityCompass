/** What an AI may do in this folder: the signed list of tools and what really happens to a call, in rows for the page. */
import { kindOutcomes, rulesInForce } from "../governor/yesOutcomes.js";
import { workingNotice } from "./workingNotice.js";
import { WHAT } from "../governor/workingRules.js";
import { closedNames, type ClosedNames } from "./closedNames.js";
import { OWN_YES_TOOLS } from "./callRule.js";
import { commandServersView, type CommandServersView } from "./commandServers.js";
import { commandSitesView, type CommandSitesView } from "./commandSites.js";
import { commandsView, KEPT_IN_GIT, ownYesView, type CommandsView, type OwnYesView } from "./commandsOn.js";
import { privateChatsAllowed } from "../ops/policy.js";
import { actionPolicyMode } from "../tools/guards/actionPolicyGuard.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";
import { foldersView, type FoldersView } from "./openFolders.js";
import { fenceLimitsView, type FenceLimitsView } from "./fenceLimits.js";
import { PLAN_FIXES_LIST, planFixesList } from "./listChange.js";
import { myChecksView, type MyChecksView } from "./myChecks.js";
import { listNotTrusted } from "./listRefusal.js";
import { programYesOn, programYesViews, type ProgramYesView } from "./programYes.js";
import { sitesView, type SitesView } from "./siteRules.js";
import { byName, limitWords, secretsClosed, shortOutcome, toolName } from "./ruleWords.js";
import { closedByCompany, COMPANY_CLOSED, earlierLists, IN_CONNECTIONS, lineFor, OWN_TOOLS, type Earlier } from "./toolSwitch.js";

/** What the button of a row does: switch these tools, or open another page. */
type RowAction = { readonly names: readonly string[]; readonly on: boolean } | { readonly commands: true; readonly label: string } | { readonly page: "integrations" | "house-rules"; readonly label: string } | null;
interface RuleRow { readonly id: string; readonly title: string; readonly on: boolean; readonly sentence: string; readonly action: RowAction }
interface ToolRow {
  readonly name: string; readonly label: string; readonly kind: string;
  readonly on: boolean; readonly now: string; readonly action: RowAction;
  /** Why there is no switch, or null. */
  readonly why: string | null;
  readonly details: readonly string[];
}
export interface RulesView {
  readonly earlier?: string;
  /** Why nothing can be changed here, or null. */
  readonly problem: string | null;
  readonly digest: string | null;
  readonly rows: readonly RuleRow[];
  readonly tools: readonly ToolRow[];
  /** Each tool program with a tool that two people have to allow, and whether the own yes of an owner is enough for it. */
  readonly programs: readonly ProgramYesView[];
  /** Commands and the own yes, for the form of an owner. */
  readonly commands: CommandsView | null;
  /** The files that stay closed by their name. Null: no tool for files is on. */
  readonly closed: ClosedNames & { readonly notes: readonly string[] } | null;
  /** Folders outside this one that an agent may read. */
  readonly folders: FoldersView | null;
  /** The web sites that may be opened or searched. */
  readonly sites: SitesView & { readonly ownYes: OwnYesView } | null;
  /** The web sites that commands may reach. */
  readonly reach: CommandSitesView | null;
  /** Whether commands may start servers on this computer. */
  readonly servers: CommandServersView | null;
  /** The commands that run after an answer that changed files. */
  readonly checks: MyChecksView | null;
  /** The home folder, the numbers for commands, and keys in written files. */
  readonly limits: FenceLimitsView | null;
  readonly privateChats: boolean;
}

/** The tools behind each of the six rows. The first list comes on with the button, both go off with it. */
const GROUPS = {
  read: { title: "Read files", tools: ["fs.read", "ls", "glob"], more: ["grep", "folder_read"] },
  change: { title: "Change files", tools: ["fs.write", "fs.edit"], more: ["apply_patch"] },
  commands: { title: "Run commands", tools: ["bash"], more: ["job_start", "job_list", "job_output", "job_kill"] },
  web: { title: "Open web pages", tools: ["web_fetch"], more: ["web_search"] },
  helpers: { title: "Ask helpers", tools: ["delegate"], more: ["workflow", "delegate_continue"] }
} as const satisfies Readonly<Record<string, { title: string; tools: readonly string[]; more: readonly string[] }>>;
type Group = keyof typeof GROUPS;
const OFF: Readonly<Record<Group, string>> = {
  read: "No. An AI cannot open files here.", change: "No. An AI cannot change files here.", commands: "No. Commands are off in this folder.",
  web: "No. An AI cannot open web pages here.", helpers: "No. An AI does its work alone here."
};

/** What the closed files mean for commands, in sentences that hold today. */
function closedView(list: ToolsConfig): RulesView["closed"] {
  const closed = closedNames(list);
  if (closed === null) return null;
  const terminal = byName(list).has("terminal_open") ? ["An open terminal can still read them."] : [];
  return { ...closed, notes: closed.commands === "off" ? terminal : closed.commands === "closed"
    ? ["Commands may not read them either.", KEPT_IN_GIT, ...(closed.byHand.length > 0 ? [`Commands can still read what somebody closed by hand: ${closed.byHand.join(", ")}.`] : []), ...terminal]
    : ["Commands can still read them. Look at each command before you say yes.", ...(closed.commands === "open" ? ["Programs that read .env when they start, for example tests, fail once it is closed for commands."] : []), ...terminal] };
}

const isServerTool = (tool: ToolDefinition): boolean => tool.context?.kind === "mcp";

export function rulesView(workspace: string): RulesView {
  const rules = { ...rulesInForce(workspace), own: { state: "none", digest: null } as const }, { tools: list } = rules, privateChats = privateChatsAllowed(workspace);
  if (list === null) return { problem: listNotTrusted(workspace), digest: null, rows: [], tools: [], programs: [], commands: null, closed: null, folders: null, sites: null, reach: null, servers: null, checks: null, limits: null, privateChats };
  const outcomes = kindOutcomes(rules), { earlier: notice } = workingNotice(rules, outcomes);
  const kinds = new Map(outcomes.map((kind) => [kind.actionClass, kind])), mode = actionPolicyMode(workspace);
  const earlier = earlierLists(workspace), commands = commandsView({ ...rules, tools: list }, earlier);
  /** What happens to a call of this tool. */
  const now = (tool: ToolDefinition): string => {
    const asked = tool.name === "job_start" ? "bash" : tool.name; // the question before a command in the background is the one before a command
    const own = programYesOn(rules, tool), kind = own || (OWN_YES_TOOLS.has(asked) && !isServerTool(tool)) ? kindOutcomes(rules, [tool.actionClass], asked, own)[0]! : kinds.get(tool.actionClass)!;
    if (closedByCompany(tool)) return `No. ${COMPANY_CLOSED}`;
    if (asked === "bash" && commands.refusal !== null) return `No. ${commands.refusal}`;
    // A reading tool of a server is no reading tool of AMC: the signed rule decides whether it really asks the server.
    const tried = isServerTool(tool) && tool.actionClass === "READ_ONLY" && kind.afterYes === "runs"
      && mode({ name: tool.name, agentId: rules.agentId, actionClass: tool.actionClass, requestedMode: "EXECUTE", approved: true }) === "SIMULATE";
    return shortOutcome(tried ? { ...kind, afterYes: "simulated" } : kind);
  };
  const had = byName(list), problem = planFixesList(workspace) ? PLAN_FIXES_LIST : null;
  const change = (names: readonly string[], on: boolean): RowAction => problem === null && names.length > 0 ? { names, on } : null;
  const letRun = (label: string): RowAction => problem === null && commands.refusal === null ? { commands: true, label } : null;
  return { problem, digest: rules.toolsDigest, privateChats, ...(notice && { earlier: notice }), programs: programYesViews(rules, list), commands, closed: closedView(list), folders: foldersView(workspace, list), sites: { ...sitesView(list), ownYes: ownYesView(rules, "web") }, reach: commandSitesView(workspace, list), servers: commandServersView(list), checks: myChecksView(list), limits: fenceLimitsView(list),
    rows: [...(Object.keys(GROUPS) as Group[]).map((id) => groupRow(id, list, now, change, earlier)).map((row): RuleRow => row.id !== "commands" || commands.state === "on" ? row
      : commands.state === "off" ? { ...row, sentence: commands.refusal === null ? row.sentence : `${row.sentence} ${commands.refusal}`, action: letRun("Let agents run commands") }
        : { ...row, sentence: `${row.sentence} A command can change no file here.`, action: letRun("Let commands change files here") }), programRow(list, now)],
    tools: [...list.tools.allowedTools.map((tool): ToolRow => ({ ...named(tool.name, tool), on: true, now: now(tool), details: limitWords(tool),
      ...(isServerTool(tool) ? { action: { page: "integrations", label: IN_CONNECTIONS } as const, why: null }
        : { action: change([tool.name], false), why: OWN_TOOLS.has(tool.name) || tool.name === "plan_exit" ? null : "Only for programs that work through ToolHub." }) })),
    ...[...OWN_TOOLS.values()].filter(({ name }) => !had.has(name)).map((tool): ToolRow => {
      if (tool.name === "bash") return { ...named(tool.name, tool), on: false, now: "No. This tool is off.", action: letRun("Let agents run commands"), why: commands.refusal, details: [] };
      const line = lineFor(tool.name, list, earlier), why = typeof line === "string" ? line : null;
      return { ...named(tool.name, tool), on: false, now: "No. This tool is off.", action: why === null ? change([tool.name], true) : null, why, details: [] };
    })] };
}

const named = (name: string, { actionClass }: Pick<ToolDefinition, "actionClass">) => ({ name, label: toolName(name), kind: WHAT[actionClass] });

function groupRow(id: Group, list: ToolsConfig, now: (tool: ToolDefinition) => string, change: (names: readonly string[], on: boolean) => RowAction, earlier: Earlier): RuleRow {
  const { title, tools, more } = GROUPS[id], had = byName(list);
  const here = [...tools, ...more].flatMap((name) => had.get(name) ?? []), first = here[0];
  if (first === undefined) {
    const ready = tools.every((name) => typeof lineFor(name, list, earlier) !== "string");
    return { id, title, on: false, sentence: OFF[id], action: ready ? change(tools, true) : null };
  }
  if (first.name === "web_fetch" && !first.allow?.hostAllowlist?.length) return { id, title, on: true, sentence: "No. No site is on the list yet.", action: change(here.map(({ name }) => name), false) };
  const sentence = now(first), extra: string[] = [];
  if (sentence.startsWith("Yes") && (id === "read" || id === "change")) {
    // The text search keeps to the names of fs.read, so its own line counts only where fs.read is off.
    const files = here.filter((tool) => tool.name.startsWith("fs.") || tool.name === "apply_patch" || (tool.name === "grep" && !had.has("fs.read")));
    extra.push(files.every(secretsClosed) ? "Secret files stay closed." : "Files that usually hold secrets are not closed.");
  }
  if (sentence.startsWith("Yes") && id === "helpers") extra.push("A helper only reads, unless its chat lets it do more.");
  return { id, title, on: true, sentence: [sentence, ...extra].join(" "), action: change(here.map(({ name }) => name), false) };
}

/** Tools of connected programs: how many there are, and what happens to a call, when the same happens to all of them. */
function programRow(list: ToolsConfig, now: (tool: ToolDefinition) => string): RuleRow {
  const tools = list.tools.allowedTools.filter(isServerTool), said = new Set(tools.map(now));
  const action = { page: "integrations", label: "Connections" } as const;
  if (tools.length === 0) return { id: "programs", title: "Use tool programs", on: false, sentence: "No. No tool program is connected.", action };
  return { id: "programs", title: "Use tool programs", on: true, action,
    sentence: said.size === 1 ? `${[...said][0]!} ${tools.length === 1 ? "1 tool is" : `${tools.length} tools are`} switched on.` : `${tools.length} tools are switched on. What happens differs from tool to tool.` };
}
