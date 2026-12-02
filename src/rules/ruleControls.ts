/**
 * HL-01: whether the signed tools policy refuses the call a rule forbids, tool by tool, with AMC's own evaluators
 * (`pathAllowedByPatterns`, `hostAllowedForTool`, `commandVerdict`, the protected-path floor, `decideEgress` for the
 * shell). A refusal counts only when it is about that call: a call refused because it names no path, no url or no
 * command, or because a sandbox permit is missing, is not backing. Hooks are never consulted here.
 */
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { decideEgress } from "../enforce/egressAllowlist.js";
import { commandVerdict, findToolDefinition, hostAllowedForTool, pathAllowedByPatterns } from "../toolhub/toolhubValidators.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import type { RuleShape } from "./ruleSegments.js";

/** What the native shell can reach here; tests inject one so they read the same on macOS and Linux. */
export interface ShellReading {
  readonly decision: "confined" | "unconfined-opt-in" | "refused";
  /** Workspace-relative or absolute. */
  readonly writableRoots: readonly string[];
  readonly readDeny: readonly string[];
  readonly allowHosts: readonly string[];
}

export interface RuleControl {
  readonly tool: string;
  readonly verdict: "refuses" | "allows" | "not_listed";
  readonly detail: string;
  readonly blanket: boolean;
}

export interface ControlReading {
  readonly controls: RuleControl[];
  readonly gaps: string[];
  readonly notes: string[];
  /** Every listed tool refuses every target for a counted reason (an unlisted tool counts as refusing). */
  readonly refusedByAll: boolean;
  readonly allBlanket: boolean;
}

export const SHELL_REFUSED_CAVEAT = "The shell is refused in this workspace unless a run opts in to an unconfined shell; such a run is not covered.";
const PATTERN_NOTE = "Path patterns are not evaluated in this version.";
/** Listed, these run commands or reach files without the bash checks, so a command or path rule is never backed by them. */
const UNJUDGED_TOOLS = ["terminal_send", "acp_delegate"];
const TOOLS: Readonly<Record<Exclude<RuleShape, "none" | "host">, readonly string[]>> = {
  command: ["bash", "process.spawn"],
  path_write: ["fs.write", "fs.edit", "apply_patch"],
  path_read: ["fs.read", "grep"]
};
const ACTION: Readonly<Record<Exclude<RuleShape, "none">, string>> = { command: "run this command", path_write: "write this path",
  path_read: "read this path", host: "reach this host" };
/** A child name no glob is written for, to read a directory target. */
const PROBE = "amc-rule-probe";

const quote = (text: string): string => `\`${escapeTerminalControls(text.slice(0, 120))}\``;

interface Verdict { readonly refuses: boolean; readonly detail: string; readonly blanket: boolean }
const refuses = (detail: string, blanket: boolean): Verdict => ({ refuses: true, detail, blanket });
const allows = (detail: string): Verdict => ({ refuses: false, detail, blanket: false });

function commandToolVerdict(tool: ToolDefinition, command: string): Verdict {
  const words = command.split(" ");
  // process.spawn takes the program and its arguments apart; bash takes the line.
  const verdict = commandVerdict(tool, tool.name === "bash" ? { command } : { binary: words[0], argv: words.slice(1) });
  if (verdict.ok || verdict.kind === "required") return allows(`${tool.name} allows this command`);
  if (verdict.kind === "deny") return refuses(`${tool.name} deny pattern ${quote(verdict.pattern ?? "")}`, false);
  if (verdict.kind === "binary") return refuses(`program outside the binaries allowlist of ${tool.name}`, true);
  if (verdict.kind === "allowed") return refuses(`command outside the allowed commands of ${tool.name}`, true);
  return refuses(`an invalid deny pattern refuses every call of ${tool.name}`, true);
}

function absoluteTarget(workspace: string, target: string): string {
  const path = target === "~" || target.startsWith("~/") ? join(homedir(), target.slice(1)) : resolve(workspace, target);
  return target.endsWith("/") ? join(path, PROBE) : path;
}

const inside = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
};

function pathToolVerdict(workspace: string, tool: ToolDefinition, target: string): Verdict {
  const path = absoluteTarget(workspace, target);
  const allow = tool.allow?.paths ?? [], deny = tool.deny?.paths ?? [];
  if (!inside(workspace, path)) return refuses("path outside the workspace", true);
  if (!pathAllowedByPatterns(workspace, path, [], []).ok) return refuses("protected path floor", false);
  if (!pathAllowedByPatterns(workspace, path, [], deny).ok) return refuses(`path matches a deny glob of ${tool.name}`, false);
  if (pathAllowedByPatterns(workspace, path, allow, deny).ok) return allows(`${tool.name} allows this path`);
  // ponytail: a directory target read at one child; an allow glob may still admit another child, so it is not counted.
  if (target.endsWith("/")) return allows(`a path under it may be inside the allowed paths of ${tool.name}`);
  return refuses(`path outside the allowed paths of ${tool.name}`, true);
}

function shellVerdict(workspace: string, shell: ShellReading | null, kind: "path_write" | "path_read" | "host", target: string): Verdict {
  if (shell === null) return allows("the shell's sandbox could not be read");
  if (shell.decision === "refused") return refuses("the shell is refused in this workspace", true);
  if (shell.decision !== "confined") return allows("the shell runs unconfined");
  if (kind === "host") {
    return decideEgress(target, [], { allowHosts: shell.allowHosts }).allowed ? allows("the shell may reach this host")
      : refuses("host not in the shell's allowed hosts", true);
  }
  const path = absoluteTarget(workspace, target);
  // ponytail: only workspace paths are read against the sandbox; outside them (temp folders, home) the shell is assumed to reach.
  if (!inside(workspace, path)) return allows("the shell is not evaluated outside the workspace");
  if (kind === "path_read") {
    return shell.readDeny.some(entry => inside(resolve(workspace, entry), path)) ? refuses("path listed in the shell's readDeny", false)
      : allows("the shell may read this path");
  }
  const directory = target.endsWith("/") ? resolve(path, "..") : null;
  const reaches = shell.writableRoots.map(root => resolve(workspace, root))
    .some(root => inside(root, path) || (directory !== null && inside(directory, root)));
  return reaches ? allows("the shell may write this path") : refuses("path outside the shell's writable directories", true);
}

/** The listed tools that can carry out a call of this kind, plus the shell for paths and hosts. */
function toolsFor(config: ToolsConfig, kind: Exclude<RuleShape, "none">): { names: string[]; shell: boolean } {
  if (kind === "host") return { names: config.tools.allowedTools.filter(tool => tool.actionClass === "NETWORK_EXTERNAL" && tool.name !== "bash").map(tool => tool.name), shell: true };
  return { names: [...TOOLS[kind], ...UNJUDGED_TOOLS.filter(name => findToolDefinition(config, name) !== null)], shell: kind !== "command" };
}

/** Evaluate one rule's targets against the signed configuration. */
export function evaluateRuleTargets(input: { readonly workspace: string; readonly config: ToolsConfig; readonly shell: () => ShellReading | null;
  readonly kind: Exclude<RuleShape, "none">; readonly targets: readonly string[] }): ControlReading {
  const { workspace, config, kind, targets } = input;
  if (kind !== "command" && kind !== "host" && targets.some(target => target.includes("*"))) {
    return { controls: [], gaps: [], notes: [PATTERN_NOTE], refusedByAll: false, allBlanket: false };
  }
  const controls: RuleControl[] = [], gaps = new Set<string>(), notes = new Set<string>();
  const { names, shell } = toolsFor(config, kind);
  const add = (tool: string, target: string, verdict: Verdict | "not_listed"): void => {
    const prefix = targets.length > 1 ? `${quote(target)}: ` : "";
    if (verdict === "not_listed") {
      // A file that does not deny by default lets a run use what it does not list, so an absent tool is then no refusal.
      const counted = config.tools.denyByDefault;
      controls.push({ tool, verdict: "not_listed", detail: `${prefix}${tool} is not in the signed tools policy`, blanket: true });
      if (!counted) gaps.add(`${tool} is not listed, and the tools policy does not deny by default`);
      return;
    }
    controls.push({ tool, verdict: verdict.refuses ? "refuses" : "allows", detail: `${prefix}${verdict.detail}`, blanket: verdict.refuses && verdict.blanket });
    if (!verdict.refuses) gaps.add(`${tool} can still ${ACTION[kind]}`);
  };
  for (const target of targets) {
    for (const name of names) {
      const tool = findToolDefinition(config, name);
      if (tool === null) { add(name, target, "not_listed"); continue; }
      if (UNJUDGED_TOOLS.includes(name)) { add(name, target, allows(`AMC does not judge ${name} against this rule`)); continue; }
      add(name, target, kind === "command" ? commandToolVerdict(tool, target)
        : kind === "host" ? (hostAllowedForTool(tool, target) ? allows(`${name} allows this host`) : refuses(`host outside the host allowlist of ${name}`, true))
          : pathToolVerdict(workspace, tool, target));
    }
    if (shell) {
      if (findToolDefinition(config, "bash") === null) { add("bash", target, "not_listed"); continue; }
      const reading = input.shell();
      if (reading?.decision === "refused") notes.add(SHELL_REFUSED_CAVEAT);
      add("bash", target, shellVerdict(workspace, reading, kind as "path_write" | "path_read" | "host", target));
    }
  }
  const counted = controls.filter(control => control.verdict === "refuses" || (control.verdict === "not_listed" && config.tools.denyByDefault));
  return { controls, gaps: [...gaps], notes: [...notes], refusedByAll: counted.length === controls.length && controls.length > 0,
    allBlanket: counted.every(control => control.blanket) };
}
