/**
 * HL-01: whether the signed tools policy refuses a command or a host AMC read from a code span, tool by tool, with
 * AMC's own evaluators (`hostAllowedForTool`, `commandVerdict`). A listed tool counts as refusing only through a check
 * the real guard runs on the argument that carries that command or host; a deny pattern counts only on the native `bash`
 * entry. Every listed tool is in one of three groups for each kind of target: judged by such a check, unable to carry
 * out that kind of action at all (`CANNOT`), or allowing. A call refused because it names no url or no command, or
 * because a sandbox permit is missing, does not count as refusing. Paths are not judged here. Hooks are never consulted
 * here.
 */
import { redactSecrets } from "../shield/redaction/redactSecrets.js";
import { commandVerdict, findToolDefinition, hostAllowedForTool } from "../toolhub/toolhubValidators.js";
import { nativeBash, type ToolDefinition, type ToolsConfig } from "../toolhub/toolsSchema.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";

type Judged = "command" | "host";

/** What the native shell can reach here; tests inject one so they read the same on macOS and Linux. */
export interface ShellReading {
  readonly decision: "confined" | "unconfined-opt-in" | "refused";
  /** The hosts the confined shell may reach through the egress proxy; empty when it has no network. */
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

const BOTH: readonly Judged[] = ["command", "host"];
/**
 * Tools with no way to carry out a kind of action: none of their arguments carries a command line or a host. Each
 * entry is pinned by a test that reads the native tool's published input schema, or, for a ToolHub-only tool, what its
 * executor takes (tests/ruleCoverage.test.ts). `toolVerdict` judges these listed tools: for a command, `bash` (by its
 * deny patterns and its allowed commands; a binaries allowlist on the native `bash` entry is not counted: a call that
 * names an allowed program in `binary` passes it while the shell runs `command`, so it counts as allowing, HL-83),
 * `process.spawn` (by its binaries allowlist), and
 * `git.push` and `git.commit` (only for their own subcommand; their deny patterns, like every deny pattern outside the
 * native `bash` entry, count as allowing); for a host, `bash` (by its sandbox) and `http.fetch` and `web_fetch` (by their
 * host allowlist). Every other listed name, a name AMC does not know, and any tool from an MCP server whatever its
 * name, counts as allowing. `run_code` (Code Mode) is not listed in tools.yaml and has no entry: only
 * the calls its program makes through the `tools` binding re-enter the guard; Node's own file, process and socket
 * functions do not (src/codemode/codeModeRunner.ts), so the printed report says a Code Mode run is not checked.
 */
export const CANNOT: Readonly<Record<string, readonly Judged[]>> = {
  "fs.read": BOTH, "fs.write": BOTH, "fs.edit": BOTH, apply_patch: BOTH, grep: BOTH, glob: BOTH, ls: BOTH,
  web_fetch: ["command"], web_search: ["command"], "http.fetch": ["command"], "git.status": BOTH,
  "session.spill_read": BOTH, "session.spill_inspect": BOTH, "session.spill_query": BOTH, "skill.load": BOTH,
  tool_search: BOTH, ask_user: BOTH, todo: BOTH, plan: BOTH, plan_exit: BOTH, get_goal: BOTH, job_list: BOTH, job_output: BOTH,
  job_kill: BOTH, terminal_open: BOTH, terminal_list: BOTH, terminal_read: BOTH, terminal_resize: BOTH, terminal_signal: BOTH,
  terminal_close: BOTH, acp_delegate_permission: BOTH
};
/** A more exact sentence for a tool that counts as allowing. */
const ALLOWS_DETAIL: Readonly<Record<string, string>> = {
  "process.spawn": "process.spawn starts a program outside any sandbox",
  web_search: "web_search reaches its provider's origin, which this report does not read",
  "git.push": "git.push connects to a remote the caller names"
};
export const HOST_TOOLS = new Set(["http.fetch", "web_fetch"]);
const GIT_TOOLS: Readonly<Record<string, string>> = { "git.push": "git push", "git.commit": "git commit" };

const SHELL_REFUSED_CAVEAT = "The shell is refused in this workspace unless a run opts in to an unconfined shell; AMC did not check such a run.";
/** HL-83: the binaries allowlist is checked against the `binary` or `executable` argument, and the shell runs `command`. */
const BINARIES_GAP = "bash has a binaries allowlist, which AMC does not count: a call passes it by naming an allowed program";
const NO_DEFAULT_DENY = "the tools policy does not deny by default, so a tool it does not name may run";
const ACTION: Readonly<Record<Judged, string>> = { command: "run this command", host: "reach this host" };

const REDACT_CAP = 4_096, SPAN_CAP = 120;
/** Text with each secret replaced by its type, before it is stored or shown anywhere. Only the first 4,096 characters are read and kept. */
export const redacted = (text: string): string => redactSecrets(text.slice(0, REDACT_CAP), type => `[redacted ${type}]`).redacted;
/** The one way text is cut for display: the first `max` characters and ` ... (cut)`, or the text whole. */
export const cut = (text: string, max: number): string => text.length <= max ? text : `${text.slice(0, max)} ... (cut)`;
/** A command or host as stored: redacted, whole up to 4,096 characters, else the first 4,096 and `cutAt`. */
export const storedTarget = (text: string): { readonly target: string; readonly cutAt?: 4096 } =>
  text.length > REDACT_CAP ? { target: redacted(text), cutAt: REDACT_CAP } : { target: redacted(text) };
/**
 * A code span as shown anywhere: secrets replaced, controls escaped, and over 120 characters the first 120 with a mark
 * outside the backticks. `cutAt` says the text is already the first 4,096 characters of a longer one.
 */
export function shownSpan(text: string, cutAt?: number): string {
  const whole = redacted(text), longer = cutAt !== undefined || text.length > REDACT_CAP;
  if (!longer && whole.length <= SPAN_CAP) return `\`${escapeTerminalControls(whole)}\``;
  return `\`${escapeTerminalControls(whole.slice(0, SPAN_CAP))}\` (cut: ${SPAN_CAP} of ${longer ? `more than ${REDACT_CAP}` : whole.length} characters)`;
}

/** `gap`: the words for a tool that counts as allowing, when "<tool> can still ..." would not say why. */
interface Verdict { readonly refuses: boolean; readonly detail: string; readonly blanket: boolean; readonly gap?: string }
const refuses = (detail: string, blanket: boolean): Verdict => ({ refuses: true, detail, blanket });
const allows = (detail: string): Verdict => ({ refuses: false, detail, blanket: false });

function commandToolVerdict(tool: ToolDefinition, command: string): Verdict | null {
  const words = command.split(" ");
  const git = GIT_TOOLS[tool.name];
  // git.push and git.commit run one git subcommand with the caller's `args`: relevant only to that subcommand.
  if (git !== undefined && `${words[0]} ${words[1]}` !== git) return null;
  const args = git !== undefined ? { args: words.slice(2) } : tool.name === "process.spawn" ? { binary: words[0], argv: words.slice(1) } : { command };
  const verdict = commandVerdict(tool, args);
  if (!verdict.ok && verdict.kind === "required" && nativeBash(tool)) return { refuses: false, detail: BINARIES_GAP, blanket: false, gap: BINARIES_GAP };
  if (verdict.ok || verdict.kind === "required") return allows(`${tool.name} allows this command`);
  // ToolHub matches a deny pattern on command, argv, args and binary joined, and the process.spawn, git.push and git.commit
  // executors each ignore some of them: an anchored pattern is passed by a call that adds an ignored argument (HL-77).
  // Only the native bash entry, whose shell reader also judges the command line itself, counts by its deny patterns.
  // The binaries allowlist of process.spawn holds.
  if (verdict.kind === "deny" && !nativeBash(tool)) return allows(`${tool.name} deny patterns are not counted in this version`);
  if (verdict.kind === "deny") return refuses(`${tool.name} deny pattern ${shownSpan(verdict.pattern ?? "")}`, false);
  if (verdict.kind === "binary") return refuses(`program outside the binaries allowlist of ${tool.name}`, true);
  if (verdict.kind === "allowed") return refuses(`command outside the allowed commands of ${tool.name}`, true);
  return refuses(`an invalid deny pattern refuses every call of ${tool.name}`, true);
}

/**
 * The shell and a host. Its reach through the egress proxy is not read here. The shell counts as refusing a host in two
 * cases: the workspace refuses the shell (the entry then carries the caveat about a run that opts in to an unconfined
 * shell), or the shell is confined and neither the signed sandbox nor the reading grants an egress list, so it has no
 * network. Otherwise it counts as allowing.
 */
function shellHostVerdict(bash: ToolDefinition, shell: ShellReading | null): Verdict {
  if (bash.nativeSandbox?.remote !== undefined) return allows("the shell runs on a remote execution backend this report does not read");
  if (shell === null) return allows("the shell's sandbox could not be read");
  if (shell.decision === "refused") return refuses("the shell is refused in this workspace", true);
  if (shell.decision !== "confined") return allows("the shell runs unconfined");
  if (bash.nativeSandbox?.egress !== undefined || shell.allowHosts.length > 0) {
    return allows("the shell may reach hosts on its egress list, which this report does not read");
  }
  return refuses("the shell has no network access", true);
}

/** One listed tool against one target: a verdict, or null when it cannot carry out this call. */
function toolVerdict(tool: ToolDefinition, kind: Judged, target: string, shell: () => ShellReading | null): Verdict | null {
  if (tool.context?.kind === "mcp") return allows(`AMC does not judge ${tool.name}, a tool from an MCP server`);
  if (CANNOT[tool.name]?.includes(kind)) return null;
  if (kind === "command" && (tool.name === "bash" || tool.name === "process.spawn" || tool.name in GIT_TOOLS)) return commandToolVerdict(tool, target);
  if (kind === "host" && tool.name === "bash") return shellHostVerdict(tool, shell());
  if (kind === "host" && HOST_TOOLS.has(tool.name)) {
    // An allowlist entry written with a trailing dot admits only that spelling: refused only when both spellings are.
    return hostAllowedForTool(tool, target) || hostAllowedForTool(tool, `${target}.`) ? allows(`${tool.name} allows this host`)
      : refuses(`host outside the host allowlist of ${tool.name}`, true);
  }
  return allows(ALLOWS_DETAIL[tool.name] ?? `AMC does not judge ${tool.name}`);
}

/** The evaluator for one report: verdicts are kept per kind, tool and target, so a file that repeats a target costs one evaluation. */
export function ruleTargetEvaluator(input: { readonly config: ToolsConfig; readonly shell: () => ShellReading | null }):
  (kind: Judged, targets: readonly string[]) => ControlReading {
  const { config } = input;
  const verdicts = new Map<string, Verdict | null>();
  const verdictOf = (tool: ToolDefinition, kind: Judged, target: string): Verdict | null => {
    const key = `${kind}\0${tool.name}\0${target}`;
    if (!verdicts.has(key)) verdicts.set(key, toolVerdict(tool, kind, target, input.shell));
    return verdicts.get(key)!;
  };
  return (kind, targets) => {
    const controls: RuleControl[] = [], gaps = new Set<string>(), notes = new Set<string>();
    const bashListed = findToolDefinition(config, "bash") !== null;
    for (const target of targets) {
      const prefix = targets.length > 1 ? `${shownSpan(target)}: ` : "";
      for (const tool of config.tools.allowedTools) {
        const verdict = verdictOf(tool, kind, target);
        if (verdict === null) continue;
        if (tool.name === "bash" && kind === "host" && input.shell()?.decision === "refused") notes.add(SHELL_REFUSED_CAVEAT);
        controls.push({ tool: tool.name, verdict: verdict.refuses ? "refuses" : "allows", detail: `${prefix}${verdict.detail}`, blanket: verdict.refuses && verdict.blanket });
        if (!verdict.refuses) gaps.add(verdict.gap ?? `${tool.name} can still ${ACTION[kind]}`);
      }
      if (!bashListed) controls.push({ tool: "bash", verdict: "not_listed", detail: `${prefix}bash is not in the signed tools policy`, blanket: true });
    }
    // A file that does not deny by default lets a run use a tool it does not name, so no target counts as refused.
    if (!config.tools.denyByDefault) gaps.add(NO_DEFAULT_DENY);
    const counted = controls.filter(control => control.verdict !== "allows");
    return { controls, gaps: [...gaps], notes: [...notes],
      refusedByAll: config.tools.denyByDefault && controls.length > 0 && counted.length === controls.length,
      allBlanket: counted.every(control => control.blanket) };
  };
}
