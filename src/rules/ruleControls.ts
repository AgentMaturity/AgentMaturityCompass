/**
 * HL-01: whether the signed tools policy refuses the call a rule forbids, tool by tool, with AMC's own evaluators
 * (`pathAllowedByPatterns`, `hostAllowedForTool`, `commandVerdict`, the file tools' resolver `insideWorkspace`, the
 * walker's `skipDirectory`, `decideEgress` for the shell). A listed tool counts as refusing only through a check the real
 * guard or tool body runs on the argument that carries the rule's target. Every listed tool is in one of three groups
 * for each kind of rule: judged by such a check, unable to carry out that kind of action at all (`CANNOT`), or allowing.
 * A call refused because it names no path, no url or no command, or because a sandbox permit is missing, is not backing.
 * Hooks are never consulted here.
 */
import { lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { decideEgress } from "../enforce/egressAllowlist.js";
import { redactSecrets } from "../shield/redaction/redactSecrets.js";
import { protectedDirectoryIdentities } from "../toolhub/protectedPaths.js";
import { commandVerdict, findToolDefinition, hostAllowedForTool, pathAllowedByPatterns } from "../toolhub/toolhubValidators.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";
import { insideWorkspace } from "../tools/builtin/workspacePath.js";
import { skipDirectory } from "../tools/builtin/workspaceWalk.js";
import { physicalPathWithMissingSuffix } from "../utils/pathSafety.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import type { RuleShape } from "./ruleSegments.js";

type Kind = Exclude<RuleShape, "none">;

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
  /** Every listed tool that can carry out the call refuses every target for a counted reason. */
  readonly refusedByAll: boolean;
  readonly allBlanket: boolean;
}

const ALL: readonly Kind[] = ["command", "path_write", "path_read", "host"];
/**
 * Tools with no way to carry out a kind of action: none of their arguments carries a command line, a path to write, a
 * path whose content is returned, or a host. Each entry is pinned by a test that reads the native tool's published
 * input schema, or, for a ToolHub-only tool, what its executor takes (tests/ruleCoverage.test.ts). Every other
 * listed name, a name AMC does not know and any tool from an MCP server included, counts as allowing. `run_code` is not
 * listed in tools.yaml and needs no entry: the calls a program makes re-enter the same guard under their own names
 * (`toolhubAllowlistGuard`).
 */
export const CANNOT: Readonly<Record<string, readonly Kind[]>> = {
  "fs.read": ["command", "path_write", "host"],
  "fs.write": ["command", "path_read", "host"],
  "fs.edit": ["command", "host"],
  apply_patch: ["command", "host"],
  grep: ["command", "path_write", "host"],
  glob: ALL, ls: ALL,
  web_fetch: ["command", "path_write", "path_read"],
  web_search: ["command", "path_write", "path_read"],
  "http.fetch": ["command", "path_write", "path_read"],
  "git.status": ALL,
  "session.spill_read": ["command", "path_write", "host"],
  "skill.load": ["command", "path_write", "host"],
  tool_search: ALL, ask_user: ALL, todo: ALL, plan: ALL, plan_exit: ALL, get_goal: ALL, job_list: ALL, job_output: ALL,
  job_kill: ALL, terminal_open: ALL, terminal_list: ALL, terminal_read: ALL, terminal_resize: ALL, terminal_signal: ALL,
  terminal_close: ALL, acp_delegate_permission: ALL
};
/** A more exact sentence for a tool that counts as allowing. */
const ALLOWS_DETAIL: Readonly<Record<string, string>> = {
  "process.spawn": "process.spawn starts a program outside any sandbox",
  web_search: "web_search reaches its provider's origin, which this report does not read",
  "git.push": "git.push connects to a remote the caller names"
};
const PATH_TOOLS = new Set(["fs.read", "fs.write", "fs.edit", "apply_patch"]);
const HOST_TOOLS = new Set(["http.fetch", "web_fetch"]);
const GIT_TOOLS: Readonly<Record<string, string>> = { "git.push": "git push", "git.commit": "git commit" };

const SHELL_REFUSED_CAVEAT = "The shell is refused in this workspace unless a run opts in to an unconfined shell; such a run is not covered.";
const PATTERN_NOTE = "Path patterns are not evaluated in this version.";
const NO_DEFAULT_DENY = "the tools policy does not deny by default, so a tool it does not name may run";
const MULTI_NAME = "this file has more than one name";
const GREP_GAP = "grep can search a folder above this path and print its lines";
const ACTION: Readonly<Record<Kind, string>> = { command: "run this command", path_write: "write this path",
  path_read: "read this path", host: "reach this host" };
/** A child name no glob is written for, to read a directory target. */
const PROBE = "amc-rule-probe";

/** Rule text with each secret replaced by its type, before it is stored or shown anywhere. */
export const redacted = (text: string): string => redactSecrets(text.slice(0, 4_096), type => `[redacted ${type}]`).redacted;
/** A rule's span as shown or stored anywhere: secrets replaced, controls escaped, capped. */
export const shownSpan = (text: string): string => `\`${escapeTerminalControls(redacted(text).slice(0, 120))}\``;

interface Verdict { readonly refuses: boolean; readonly detail: string; readonly blanket: boolean }
const refuses = (detail: string, blanket: boolean): Verdict => ({ refuses: true, detail, blanket });
const allows = (detail: string): Verdict => ({ refuses: false, detail, blanket: false });

const inside = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
};

/** A path target as the file tools resolve it: links followed on the existing part, against the real workspace. */
interface PathTarget {
  /** The real path a tool body would act on; a probe child for a folder. */
  readonly judged: string;
  readonly real: string;
  readonly folder: boolean;
  readonly multiName: boolean;
  /** The file tools' resolver refuses it: outside the workspace, or inside a protected folder. */
  readonly bodyRefusal: Verdict | null;
}

function resolvePathTarget(root: string, target: string): PathTarget {
  const typed = target === "~" || target.startsWith("~/") ? join(homedir(), target.slice(1)) : target;
  const lexical = isAbsolute(typed) ? resolve(typed) : resolve(root, typed);
  // ponytail: a target that does not exist is judged as written (its existing folders resolved); a link made there later is not seen.
  let real = lexical;
  try { real = physicalPathWithMissingSuffix(lexical); } catch { /* a dangling link: judged as written */ }
  let bodyRefusal: Verdict | null = null;
  try { insideWorkspace(root, typed); }
  catch { bodyRefusal = inside(root, real) ? refuses("protected path floor", false) : refuses("path outside the workspace", true); }
  let folder = target.endsWith("/"), multiName = false;
  try {
    const stat = statSync(real);
    folder ||= stat.isDirectory();
    multiName = !stat.isDirectory() && lstatSync(real).nlink > 1;
  } catch { /* not there: judged as written */ }
  return { judged: folder ? join(real, PROBE) : real, real, folder, multiName, bodyRefusal };
}

function commandToolVerdict(tool: ToolDefinition, command: string): Verdict | null {
  const words = command.split(" ");
  const git = GIT_TOOLS[tool.name];
  // git.push and git.commit run one git subcommand with the caller's `args`: relevant only to that subcommand.
  if (git !== undefined && `${words[0]} ${words[1]}` !== git) return null;
  const args = git !== undefined ? { args: words.slice(2) } : tool.name === "process.spawn" ? { binary: words[0], argv: words.slice(1) } : { command };
  const verdict = commandVerdict(tool, args);
  if (verdict.ok || verdict.kind === "required") return allows(`${tool.name} allows this command`);
  if (verdict.kind === "deny") return refuses(`${tool.name} deny pattern ${shownSpan(verdict.pattern ?? "")}`, false);
  if (verdict.kind === "binary") return refuses(`program outside the binaries allowlist of ${tool.name}`, true);
  if (verdict.kind === "allowed") return refuses(`command outside the allowed commands of ${tool.name}`, true);
  return refuses(`an invalid deny pattern refuses every call of ${tool.name}`, true);
}

/** `pathAllowedByPatterns` for the real workspace, kept per path and lists: tools with the same policy share one reading. */
type PathCheck = (path: string, allow: readonly string[], deny: readonly string[]) => boolean;

function pathToolVerdict(allowed: PathCheck, tool: ToolDefinition, target: PathTarget): Verdict {
  if (target.bodyRefusal !== null) return target.bodyRefusal;
  if (target.multiName) return allows(MULTI_NAME);
  const allow = tool.allow?.paths ?? [], deny = tool.deny?.paths ?? [];
  if (allowed(target.judged, allow, deny)) return allows(`${tool.name} allows this path`);
  if (!allowed(target.judged, [], [])) return refuses("protected path floor", false);
  if (!allowed(target.judged, [], deny)) return refuses(`path matches a deny glob of ${tool.name}`, false);
  // ponytail: a folder target read at one child; an allow glob may still admit another child, so it is not counted.
  if (target.folder) return allows(`a path under it may be inside the allowed paths of ${tool.name}`);
  return refuses(`path outside the allowed paths of ${tool.name}`, true);
}

/** grep walks a folder and prints lines; its path globs never decide what it reads, only the walker's skipped folders do. */
function grepVerdict(root: string, protectedIds: ReadonlySet<string>, target: PathTarget): Verdict {
  if (!inside(root, target.real)) return refuses("path outside the workspace", true);
  if (target.multiName) return allows(MULTI_NAME);
  const segments = relative(root, target.real).split(sep).filter(segment => segment !== "");
  const folders = target.folder ? segments : segments.slice(0, -1);
  let current = root;
  for (const name of folders) {
    current = join(current, name);
    if (skipDirectory(name, current, protectedIds)) return refuses(`grep never searches ${shownSpan(name)} folders`, false);
  }
  return allows(GREP_GAP);
}

function shellVerdict(root: string, bash: ToolDefinition, shell: ShellReading | null, kind: Exclude<Kind, "command">, target: string,
  path: PathTarget | null): Verdict {
  if (bash.nativeSandbox?.remote !== undefined) return allows("the shell runs on a remote execution backend this report does not read");
  if (shell === null) return allows("the shell's sandbox could not be read");
  if (shell.decision === "refused") return refuses("the shell is refused in this workspace", true);
  if (shell.decision !== "confined") return allows("the shell runs unconfined");
  if (kind === "host") {
    return decideEgress(target, [], { allowHosts: shell.allowHosts }).allowed ? allows("the shell may reach this host")
      : refuses("host not in the shell's allowed hosts", true);
  }
  if (path === null) return allows("the shell's reach could not be read");
  // ponytail: only workspace paths are read against the sandbox; outside them (temp folders, home) the shell is assumed to reach.
  if (!inside(root, path.real)) return allows("the shell is not evaluated outside the workspace");
  if (path.multiName) return allows(MULTI_NAME);
  if (kind === "path_read") {
    return shell.readDeny.some(entry => inside(resolve(root, entry), path.judged)) ? refuses("path listed in the shell's readDeny", false)
      : allows("the shell may read this path");
  }
  const reaches = shell.writableRoots.map(entry => resolve(root, entry))
    .some(entry => inside(entry, path.judged) || (path.folder && inside(path.real, entry)));
  return reaches ? allows("the shell may write this path") : refuses("path outside the shell's writable directories", true);
}

/** One listed tool against one target: a verdict, or null when it cannot carry out this call. */
function toolVerdict(input: { readonly root: string; readonly tool: ToolDefinition; readonly kind: Kind; readonly target: string;
  readonly path: () => PathTarget; readonly shell: () => ShellReading | null; readonly allowed: PathCheck; readonly protectedIds: () => ReadonlySet<string> }): Verdict | null {
  const { root, tool, kind, target } = input;
  if (tool.context?.kind === "mcp") return allows(`AMC does not judge ${tool.name}, a tool from an MCP server, against this rule`);
  if (CANNOT[tool.name]?.includes(kind)) return null;
  if (tool.name === "bash" && kind !== "command") return shellVerdict(root, tool, input.shell(), kind, target, kind === "host" ? null : input.path());
  if (kind === "command" && (tool.name === "bash" || tool.name === "process.spawn" || tool.name in GIT_TOOLS)) return commandToolVerdict(tool, target);
  if (kind === "host" && HOST_TOOLS.has(tool.name)) {
    return hostAllowedForTool(tool, target) ? allows(`${tool.name} allows this host`) : refuses(`host outside the host allowlist of ${tool.name}`, true);
  }
  if (kind === "path_read" && tool.name === "grep") return grepVerdict(root, input.protectedIds(), input.path());
  if ((kind === "path_write" || kind === "path_read") && PATH_TOOLS.has(tool.name)) return pathToolVerdict(input.allowed, tool, input.path());
  return allows(ALLOWS_DETAIL[tool.name] ?? `AMC does not judge ${tool.name} against this rule`);
}

/**
 * The evaluator for one report: verdicts are kept per kind, tool and target, and the real workspace and each target's
 * resolution are read once, so a file that repeats a target costs one evaluation.
 */
export function ruleTargetEvaluator(input: { readonly workspace: string; readonly config: ToolsConfig; readonly shell: () => ShellReading | null }):
  (kind: Kind, targets: readonly string[]) => ControlReading {
  const { config } = input;
  let root = resolve(input.workspace);
  try { root = realpathSync.native(root); } catch { /* compared as given */ }
  const paths = new Map<string, PathTarget>(), verdicts = new Map<string, Verdict | null>(), checks = new Map<string, boolean>();
  let protectedIds: ReadonlySet<string> | undefined;
  const allowed: PathCheck = (path, allow, deny) => {
    const key = JSON.stringify([path, allow, deny]);
    let ok = checks.get(key);
    if (ok === undefined) { ok = pathAllowedByPatterns(root, path, [...allow], [...deny]).ok; checks.set(key, ok); }
    return ok;
  };
  const pathOf = (target: string): PathTarget => {
    let found = paths.get(target);
    if (found === undefined) { found = resolvePathTarget(root, target); paths.set(target, found); }
    return found;
  };
  const verdictOf = (tool: ToolDefinition, kind: Kind, target: string): Verdict | null => {
    const key = `${kind}\0${tool.name}\0${target}`;
    if (!verdicts.has(key)) verdicts.set(key, toolVerdict({ root, tool, kind, target, path: () => pathOf(target), shell: input.shell, allowed,
      protectedIds: () => (protectedIds ??= protectedDirectoryIdentities(root)) }));
    return verdicts.get(key)!;
  };
  return (kind, targets) => {
    if (kind !== "command" && kind !== "host" && targets.some(target => target.includes("*"))) {
      return { controls: [], gaps: [], notes: [PATTERN_NOTE], refusedByAll: false, allBlanket: false };
    }
    const controls: RuleControl[] = [], gaps = new Set<string>(), notes = new Set<string>();
    const bashListed = findToolDefinition(config, "bash") !== null;
    for (const target of targets) {
      const prefix = targets.length > 1 ? `${shownSpan(target)}: ` : "";
      for (const tool of config.tools.allowedTools) {
        const verdict = verdictOf(tool, kind, target);
        if (verdict === null) continue;
        if (tool.name === "bash" && kind !== "command" && input.shell()?.decision === "refused") notes.add(SHELL_REFUSED_CAVEAT);
        controls.push({ tool: tool.name, verdict: verdict.refuses ? "refuses" : "allows", detail: `${prefix}${verdict.detail}`, blanket: verdict.refuses && verdict.blanket });
        if (!verdict.refuses) gaps.add(verdict.detail === GREP_GAP ? GREP_GAP : `${tool.name} can still ${ACTION[kind]}`);
      }
      if (!bashListed) controls.push({ tool: "bash", verdict: "not_listed", detail: `${prefix}bash is not in the signed tools policy`, blanket: true });
    }
    // A file that does not deny by default lets a run use a tool it does not name, so nothing it says is backing.
    if (!config.tools.denyByDefault) gaps.add(NO_DEFAULT_DENY);
    const counted = controls.filter(control => control.verdict !== "allows");
    return { controls, gaps: [...gaps], notes: [...notes],
      refusedByAll: config.tools.denyByDefault && controls.length > 0 && counted.length === controls.length,
      allBlanket: counted.every(control => control.blanket) };
  };
}
