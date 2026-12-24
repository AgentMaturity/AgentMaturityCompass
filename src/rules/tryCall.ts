/**
 * "Would this run?": a command, a file or a web address, judged by the rules of a real call in the same order, and nothing
 * starts, is signed or is written down. The answer never repeats the text, so a key in it goes nowhere.
 */
import { statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { questionOf } from "../governor/agentRules.js";
import { kindOutcomes, rulesInForce, type RulesInForce } from "../governor/yesOutcomes.js";
import { networkToolRefused } from "../residency/checkEgress.js";
import { originForEntry } from "../tools/builtin/nativeToolBreadth/originPolicy.js";
import { actionPolicyMode } from "../tools/guards/actionPolicyGuard.js";
import { governedCallDenial } from "../tools/guards/governedCallDecision.js";
import { commandRuleWords, readShellCommand } from "../enforce/shellCommandJudge.js";
import { commandVerdict, pathAllowedByPatterns, validateToolRequest } from "../toolhub/toolhubValidators.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";
import { approvalRuleForCall } from "./callRule.js";
import { questionFor } from "./commandQuestions.js";
import { commandsRefusal } from "./commandsOn.js";
import { listNotTrusted, ListRefusal } from "./listRefusal.js";
import { byName, closedName, patternWords } from "./ruleWords.js";
import { closedByCompany, COMPANY_CLOSED } from "./toolSwitch.js";

export interface Judged { readonly is: "yes" | "asks" | "never"; readonly sentence: string }
export interface TriedRow extends Judged { readonly what: string }
export interface Tried {
  readonly kind: "command" | "file" | "site" | "tool";
  readonly rows: readonly TriedRow[];
  /** The roles of which somebody can say yes, when AMC asks. */
  readonly roles: readonly string[];
}

/** Why the guards refuse a call, in words. Their own reasons can hold a piece of what somebody typed. */
const REFUSED: Readonly<Record<string, string>> = {
  "compiled-policy": "The signed plan of this workspace does not allow it.", "managed-floor": "Your organisation does not allow this on this computer.",
  "agent-rules": "The rules of this agent do not allow it.", "prompt-injection": "The text reads like an order to an AI, and AMC refuses such calls.",
  "runtime-firewall": "The firewall of AMC refuses it.", budgets: "The limit for today is used up.", freeze: "Work is stopped here now."
};
const CLOSED_FILE = "This file is closed. An AI cannot open it with any tool for files.", CLOSED_FOLDER = "This folder is closed. An AI cannot open a file in it with any tool for files.";
const never = (sentence: string): Judged => ({ is: "never", sentence });

/** Why the signed line itself refuses the call, or null. */
export function lineRefuses(workspace: string, tool: ToolDefinition, args: Readonly<Record<string, unknown>>): string | null {
  if (tool.name === "bash") {
    const verdict = commandVerdict(tool, args);
    if (verdict.ok) return null;
    return verdict.kind === "allowed" ? "Only some commands may run in this folder, and this one is not on the list."
      : verdict.pattern === undefined ? "The list of tools does not allow it." : `A rule says never: ${patternWords(verdict.pattern)}.`;
  }
  // Whether the fence is there is asked on its own. Here only the names, places and sites count.
  const { nativeSandbox: _fence, ...line } = tool, said = validateToolRequest({ workspace, tool: line, args });
  if (!said.ok) {
    if ("url" in args) return "This site is not on the list.";
    const path = resolve(workspace, String(args.path));
    if (/^\.\.(?:[\\/]|$)/.test(relative(workspace, path))) return "This place is outside this folder. An AI does not go there.";
    return pathAllowedByPatterns(workspace, path, [], tool.deny?.paths ?? []).ok ? "This place is not open to an AI here." : CLOSED_FILE;
  }
  if (tool.name === "web_fetch") {
    const { origin } = new URL(String(args.url));
    if (!(tool.allow?.hostAllowlist ?? []).some((entry) => originForEntry(entry) === origin)) return "This site is not on the list.";
  }
  return "url" in args && networkToolRefused(workspace, String(args.url)) ? "The rules about where data may go do not allow this site." : null;
}

/** What happens to one call of one tool. `rules.tools` is the list to judge, also one that nobody signed yet. */
export function judgeCall(rules: RulesInForce, name: string, args: Readonly<Record<string, unknown>>): Judged {
  const { workspace, agentId, tools: list } = rules, tool = list === null ? undefined : byName(list).get(name);
  if (list === null) return never(listNotTrusted(workspace));
  if (tool === undefined) return never(name === "bash" ? "Commands are off in this folder." : "This tool is off.");
  if (closedByCompany(tool)) return never(COMPANY_CLOSED);
  const kind = kindOutcomes(rules, [tool.actionClass], name)[0]!, away = name === "bash" ? commandsRefusal(workspace) : null, line = away ?? lineRefuses(workspace, tool, args);
  if (line !== null) return never(line);
  if (kind.afterYes === "refused") return never(kind.sentence);
  const denied = governedCallDenial(workspace, { name, agentId, actionClass: tool.actionClass, arguments: { ...args }, requestedMode: "EXECUTE" }, ["tool-allowlist", "action-policy", "network-egress"], list);
  if (denied !== null) return never(REFUSED[denied.label] ?? "The rules here do not allow it.");
  const tried = tool.context?.kind === "mcp" && tool.actionClass === "READ_ONLY" && actionPolicyMode(workspace)({ name, agentId, actionClass: tool.actionClass, requestedMode: "EXECUTE", approved: true }) === "SIMULATE";
  if (kind.afterYes !== "runs" || tried) return never(tried ? "AMC only tries it out, also after a yes." : kind.sentence);
  if (kind.outcome === "runs" || kind.peopleNeeded === 0) return { is: "yes", sentence: "It runs without a question." };
  if (name !== "bash") return { is: "asks", sentence: kind.sentence };
  const { is, rule } = questionFor(workspace, list, args);
  if (is === "free" && questionOf(rules.own, tool.actionClass) === null) return { is: "yes", sentence: `In a chat it runs without a question. Rule: ${rule}.` };
  const why = is === "always" ? ` Rule: always ask before ${rule}.` : readShellCommand(String(args.command)).unread === null ? "" : " AMC cannot see everything that this line starts, so read it closely.";
  return { is: "asks", sentence: `${kind.sentence}${why}` };
}

/** `amc enforce check <agentId> <tool> <action>`: the tool is named, so nothing has to be guessed. */
export function tryTool(workspace: string, agentId: string, tool: string, action: string): Judged {
  const name = /^(?:shell|command|bash)$/i.test(tool) ? "bash" : tool;
  return judgeCall(rulesInForce(workspace, agentId), name, name === "bash" ? { command: action } : /^https?:\/\//i.test(action) ? { url: address(action) } : { path: action });
}

/** What somebody typed: an address, the name of a tool, a file of this folder, or a command. */
function kindOf(workspace: string, text: string, tools: ToolsConfig | null): Tried["kind"] {
  if (/^https?:\/\//i.test(text)) return "site";
  if (tools !== null && tools.tools.allowedTools.some(({ name, context }) => name === text && context?.kind === "mcp")) return "tool";
  return standing(workspace, text) !== null || (/[/.]/.test(text) && !/\s/.test(text)) ? "file" : "command";
}
/** What stands in this folder under this name. Only this folder is looked at, so nobody learns here what stands elsewhere on this computer. */
function standing(workspace: string, text: string): "folder" | "program" | "file" | null {
  if (/^[/~]|(?:^|\/)\.\.(?:\/|$)/.test(text)) return null;
  try { const at = statSync(join(workspace, text)); return at.isDirectory() ? "folder" : (at.mode & 0o111) !== 0 ? "program" : "file"; } catch { return null; }
}
/** A file or a folder, and also a program when somebody can start it by this name. A folder is judged by a file in it, as its files are when an agent opens them. */
function fileCalls(workspace: string, text: string, program: boolean, change: string): Call[] {
  const here = standing(workspace, text), folder = here === "folder" || /\/(?:\*\*)?$/.test(text), path = folder ? `${text.replace(/\/(?:\*\*)?$/, "") || "/"}/file` : text;
  const starts = program && !folder && (here === "program" || (here === null && text.startsWith("./"))) && commandRuleWords(text)?.length === 1;
  return [...(starts ? [["Run this command", "bash", { command: text }] as const] : []), [folder ? "Read files in this folder" : "Read this file", "fs.read", { path }], [folder ? "Change files in this folder" : "Change this file", change, { path }]];
}
type Call = readonly [what: string, tool: string, args: Readonly<Record<string, unknown>>];

const LONGEST = 8192;
export function tryCall(workspace: string, input: { readonly text: string; readonly agentId?: string | undefined; readonly tools?: ToolsConfig; readonly kind?: Tried["kind"] }): Tried {
  const text = input.text.trim();
  if (text === "") throw new ListRefusal("NOT_POSSIBLE", "Write a command, a file or a web address first.");
  if (text.length > LONGEST) throw new ListRefusal("NOT_POSSIBLE", "Shorten this. AMC reads up to 8,192 letters.");
  const now = rulesInForce(workspace, input.agentId), rules = input.tools === undefined ? now : { ...now, tools: input.tools }, kind = input.kind ?? kindOf(workspace, text, rules.tools);
  const on = rules.tools === null ? new Map<string, ToolDefinition>() : byName(rules.tools), first = (...names: readonly string[]): string => names.find((name) => on.has(name)) ?? names[0]!;
  const calls: Call[] = kind === "command" ? [["Run this command", "bash", { command: text }]]
    : kind === "tool" ? [["Use this tool", text, {}]]
      : kind === "site" ? [["Open this page", first("web_fetch", "http.fetch"), { url: address(text) }]]
        : fileCalls(workspace, text, input.kind === undefined, first("fs.edit", "fs.write", "apply_patch"));
  const rows = calls.map(([what, tool, args]) => { const { is, sentence } = judgeCall(rules, tool, args); return { what, is, sentence: sentence === CLOSED_FILE && what.endsWith("folder") ? CLOSED_FOLDER : sentence, tool }; });
  const asking = rows.find(({ is }) => is === "asks"), line = asking === undefined ? undefined : on.get(asking.tool);
  return { kind, rows: rows.map(({ tool: _tool, ...row }) => row),
    roles: line === undefined || rules.approvals === null ? [] : approvalRuleForCall(rules.approvals, { toolName: line.name, actionClass: line.actionClass }).rolesAllowed };
}

function address(text: string): string {
  let url: URL;
  try { url = new URL(text); } catch { throw new ListRefusal("NOT_POSSIBLE", "AMC cannot read this address. Write it as in a browser, for example https://example.com."); }
  if (url.username !== "" || url.password !== "") throw new ListRefusal("NOT_POSSIBLE", "Leave out the name and the password in this address.");
  return url.href;
}

/** What happens to a page of a site that its owner puts on the list, under the list that would count then. */
export const siteTried = (workspace: string, site: string, after: ToolsConfig): string =>
  `A page on ${site}: ${tryCall(workspace, { kind: "site", text: `https://${site}/`, tools: after }).rows[0]!.sentence}`;

const SAID = { command: { yes: "runs without a question", asks: "asks", never: "never runs" }, file: { yes: "opens without a question", asks: "asks", never: "stays closed" } } as const;
/** The other names that close this file for reading. */
function closing(workspace: string, text: string, list: ToolsConfig): string[] {
  const path = resolve(workspace, text);
  if (!pathAllowedByPatterns(workspace, path, [], []).ok) return [];
  return [...new Set((byName(list).get("fs.read")?.deny?.paths ?? []).filter((glob) => !pathAllowedByPatterns(workspace, path, [], [glob]).ok).map(closedName))].filter((name) => name !== text && name !== `${text}/`);
}
/** What one change does to one text that its owner wrote: "git push: asks today, and never runs after this change." */
export function changeTried(workspace: string, kind: "command" | "file", text: string, before: ToolsConfig, after: ToolsConfig): string {
  const [now, then] = [before, after].map((tools) => { return SAID[kind][tryCall(workspace, { kind, text, tools }).rows[0]!.is]; });
  const others = kind === "file" && now === then && then === SAID.file.never ? closing(workspace, text, after) : [];
  // A rule for all commands that begin with npm does not cover npm with nothing behind it: such a program takes its orders from somewhere else.
  const alone = kind === "command" && [before, after].map((list) => byName(list).get("bash")?.allow?.commands?.includes(text) === true).join() === "false,true";
  return `${text}${alone ? " with nothing behind it" : ""}: ${now} today, and ${now === then ? "also" : then} after this change.${others.length > 0 ? ` ${others.join(", ")} ${others.length === 1 ? "closes" : "close"} it too.` : ""}`;
}
