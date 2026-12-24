/** What an AI may do in this folder: the signed list of tools and what really happens to a call, in rows for the page. */
import { kindOutcomes, rulesInForce } from "../governor/yesOutcomes.js";
import { WHAT } from "../governor/workingRules.js";
import { privateChatsAllowed } from "../ops/policy.js";
import { actionPolicyMode } from "../tools/guards/actionPolicyGuard.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";
import { LIST_NOT_TRUSTED, PLAN_FIXES_LIST, planFixesList } from "./listChange.js";
import { byName, limitWords, secretsClosed, shortOutcome, toolName } from "./ruleWords.js";
import { closedByCompany, COMPANY_CLOSED, earlierLists, IN_CONNECTIONS, lineFor, OWN_TOOLS, type Earlier } from "./toolSwitch.js";

/** What the button of a row does: switch these tools, or open another page. */
export type RowAction = { readonly names: readonly string[]; readonly on: boolean } | { readonly page: "integrations" | "house-rules"; readonly label: string } | null;
export interface RuleRow { readonly id: string; readonly title: string; readonly on: boolean; readonly sentence: string; readonly action: RowAction }
export interface ToolRow {
  readonly name: string; readonly label: string; readonly kind: string;
  readonly on: boolean; readonly now: string; readonly action: RowAction;
  /** Why there is no switch, or null. */
  readonly why: string | null;
  readonly details: readonly string[];
}
export interface RulesView {
  /** Why nothing can be changed here, or null. */
  readonly problem: string | null;
  readonly digest: string | null;
  readonly rows: readonly RuleRow[];
  readonly tools: readonly ToolRow[];
  readonly privateChats: boolean;
}

/** The tools behind each of the six rows. The first list comes on with the button, both go off with it. */
const GROUPS = {
  read: { title: "Read files", tools: ["fs.read", "ls", "glob"], more: ["grep"] },
  change: { title: "Change files", tools: ["fs.write", "fs.edit"], more: ["apply_patch"] },
  commands: { title: "Run commands", tools: ["bash"], more: [] },
  web: { title: "Open web pages", tools: ["web_fetch"], more: ["web_search"] },
  helpers: { title: "Ask helpers", tools: ["delegate"], more: ["workflow", "delegate_continue"] }
} as const satisfies Readonly<Record<string, { title: string; tools: readonly string[]; more: readonly string[] }>>;
type Group = keyof typeof GROUPS;
const OFF: Readonly<Record<Group, string>> = {
  read: "No. An AI cannot open files here.", change: "No. An AI cannot change files here.", commands: "No. Commands are off in this folder.",
  web: "No. An AI cannot open web pages here.", helpers: "No. An AI does its work alone here."
};

const isServerTool = (tool: ToolDefinition): boolean => tool.context?.kind === "mcp";

export function rulesView(workspace: string): RulesView {
  const rules = { ...rulesInForce(workspace), own: { state: "none", digest: null } as const }, { tools: list } = rules, privateChats = privateChatsAllowed(workspace);
  if (list === null) return { problem: LIST_NOT_TRUSTED, digest: null, rows: [], tools: [], privateChats };
  const kinds = new Map(kindOutcomes(rules).map((kind) => [kind.actionClass, kind])), mode = actionPolicyMode(workspace);
  /** What happens to a call of this tool. */
  const now = (tool: ToolDefinition): string => {
    const kind = kinds.get(tool.actionClass)!;
    if (closedByCompany(tool)) return `No. ${COMPANY_CLOSED}`;
    // A reading tool of a server is no reading tool of AMC: the signed rule decides whether it really asks the server.
    const tried = isServerTool(tool) && tool.actionClass === "READ_ONLY" && kind.afterYes === "runs"
      && mode({ name: tool.name, agentId: rules.agentId, actionClass: tool.actionClass, requestedMode: "EXECUTE", approved: true }) === "SIMULATE";
    return shortOutcome(tried ? { ...kind, afterYes: "simulated" } : kind);
  };
  const had = byName(list), earlier = earlierLists(workspace), problem = planFixesList(workspace) ? PLAN_FIXES_LIST : null;
  const change = (names: readonly string[], on: boolean): RowAction => problem === null && names.length > 0 ? { names, on } : null;
  return { problem, digest: rules.toolsDigest, privateChats,
    rows: [...(Object.keys(GROUPS) as Group[]).map((id) => groupRow(id, list, now, change, earlier)), programRow(list, now)],
    tools: [...list.tools.allowedTools.map((tool): ToolRow => ({ ...named(tool.name, tool), on: true, now: now(tool), details: limitWords(tool),
      ...(isServerTool(tool) ? { action: { page: "integrations", label: IN_CONNECTIONS } as const, why: null }
        : { action: change([tool.name], false), why: OWN_TOOLS.has(tool.name) ? null : "Only for programs that work through ToolHub." }) })),
    ...[...OWN_TOOLS.values()].filter(({ name }) => !had.has(name)).map((tool): ToolRow => {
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
  const sentence = now(first), extra: string[] = [];
  if (sentence.startsWith("Yes") && (id === "read" || id === "change")) {
    const files = here.filter((tool) => tool.name.startsWith("fs.") || tool.name === "apply_patch");
    extra.push(files.every(secretsClosed) ? "Secret files stay closed." : "Files that usually hold secrets are not closed.");
    if (had.has("grep") && id === "read" && !secretsClosed(had.get("grep")!)) extra.push("The text search also reads files that are closed.");
  }
  if (sentence.startsWith("Yes") && id === "helpers") extra.push("A helper only reads.");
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
