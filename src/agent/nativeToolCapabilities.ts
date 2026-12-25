import type { ToolDefinition } from "../toolhub/toolsSchema.js";
import type { VerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";

/** Supported implementation identity, supplied by composition rather than policy alone. */
export interface NativeToolCapability {
  readonly name: string;
  readonly actionClass: ToolDefinition["actionClass"];
  readonly context?: ToolDefinition["context"];
  /** Its result may change with no call in between (a job's output, a terminal's screen): repeating it is polling, not a loop. */
  readonly polls?: true;
  /** Its result is only what it read from the workspace, so a different result means the workspace changed: the turn guards start its repeat count again (HL-28). */
  readonly readsWorkspace?: true;
  /** It gives work to somebody else (a helper, a run of helpers, an outside agent), who does not know what a skill closed here: closed with any tool a skill closes (`toolsClosedWith`). */
  readonly handsWorkOn?: true;
}

export const NATIVE_BUILTIN_CAPABILITIES: readonly NativeToolCapability[] = Object.freeze([
  { name: "fs.read", actionClass: "READ_ONLY", readsWorkspace: true },
  { name: "fs.write", actionClass: "WRITE_LOW" },
  { name: "fs.edit", actionClass: "WRITE_LOW" },
  // SH-TOOLS: the Codex patch editor and the directory listing, bounded like their fs.* and glob siblings.
  { name: "apply_patch", actionClass: "WRITE_LOW" },
  { name: "ls", actionClass: "READ_ONLY", readsWorkspace: true },
  { name: "glob", actionClass: "READ_ONLY", readsWorkspace: true },
  { name: "grep", actionClass: "READ_ONLY", readsWorkspace: true },
  // Reads in a folder outside the workspace that an owner opened for one agent. Defined only for that agent.
  { name: "folder_read", actionClass: "READ_ONLY", readsWorkspace: true },
  { name: "tool_search", actionClass: "READ_ONLY" },
  { name: "amc_look", actionClass: "READ_ONLY", readsWorkspace: true },
  { name: "memory_search", actionClass: "READ_ONLY", readsWorkspace: true },
  { name: "session.spill_read", actionClass: "READ_ONLY" },
  // HL-21: describe and query retained output, under session.spill_read's gates.
  { name: "session.spill_inspect", actionClass: "READ_ONLY" },
  { name: "session.spill_query", actionClass: "READ_ONLY" },
  { name: "bash", actionClass: "WRITE_HIGH" },
  // P1-43 (AMC-1549). Listing here is identity, not permission: each is denied
  // until a signed tools policy lists it, and each body still refuses until
  // that policy grants origins (web_*) or the caller composes its dependency
  // (ask_user: an answerer; web_search: a provider).
  { name: "web_fetch", actionClass: "NETWORK_EXTERNAL" },
  { name: "web_search", actionClass: "NETWORK_EXTERNAL" },
  { name: "ask_user", actionClass: "READ_ONLY" },
  { name: "todo", actionClass: "READ_ONLY" },
  { name: "plan", actionClass: "READ_ONLY" },
  // HP-08: defined only in a plan-mode turn (src/tools/builtin/planExitTool.ts).
  { name: "plan_exit", actionClass: "READ_ONLY" },
  // DXC-29: loads an attributed skill body; denied until the signed tools policy lists it.
  { name: "skill.load", actionClass: "READ_ONLY" },
  { name: "get_goal", actionClass: "READ_ONLY" },
  { name: "job_start", actionClass: "WRITE_HIGH" },
  { name: "job_list", actionClass: "READ_ONLY", polls: true },
  { name: "job_output", actionClass: "READ_ONLY", polls: true },
  { name: "job_kill", actionClass: "READ_ONLY" },
  { name: "terminal_open", actionClass: "WRITE_HIGH" },
  { name: "terminal_list", actionClass: "READ_ONLY", polls: true },
  { name: "terminal_read", actionClass: "READ_ONLY", polls: true },
  { name: "terminal_send", actionClass: "WRITE_HIGH" },
  { name: "terminal_signal", actionClass: "WRITE_HIGH" },
  { name: "terminal_resize", actionClass: "WRITE_HIGH" },
  { name: "terminal_close", actionClass: "WRITE_HIGH" },
  // HP-26: an external ACP agent; each of its permission requests is put to a person as acp_delegate_permission.
  { name: "acp_delegate", actionClass: "DATA_EXPORT", handsWorkOn: true },
  { name: "acp_delegate_permission", actionClass: "WRITE_HIGH", handsWorkOn: true }
].map(capability => Object.freeze(capability as NativeToolCapability)));

/** Whether a built-in tool is polling-shaped (the turn guards do not count its repeats). */
export function isPollingNativeTool(name: string): boolean {
  return NATIVE_BUILTIN_CAPABILITIES.some(capability => capability.name === name && capability.polls === true);
}

/** Whether a built-in tool's result is only a workspace reading (the turn guards start its repeat count again when it changes). */
export function readsWorkspaceNativeTool(name: string): boolean {
  return NATIVE_BUILTIN_CAPABILITIES.some(capability => capability.name === name && capability.readsWorkspace === true);
}

/** These become executable only when a caller also supplies the delegation capability. */
export const NATIVE_DELEGATION_CAPABILITIES: readonly NativeToolCapability[] = Object.freeze([
  Object.freeze({ name: "delegate", actionClass: "READ_ONLY" as const, handsWorkOn: true as const }),
  Object.freeze({ name: "workflow", actionClass: "READ_ONLY" as const, handsWorkOn: true as const }),
  // SH-ORCH-05: no weaker than `delegate`; each continuation is one more governed turn of a child `delegate` admitted.
  Object.freeze({ name: "delegate_continue", actionClass: "READ_ONLY" as const, handsWorkOn: true as const })
]);

/** A terminal takes the shell's commands under another name. A background job needs no line here: it runs through `bash`. */
const SHELL_TERMINALS = ["terminal_open", "terminal_send"] as const;

/**
 * What a skill with these `disallowed-tools` closes: them, and the ways around them (S8). Work that is handed on reaches
 * somebody who still has them: a helper composes its own toolset without the skill, an outside agent brings its own
 * programs. The one list for `/name`, `skill.load`, the record and the page.
 */
export function toolsClosedWith(names: readonly string[]): readonly string[] {
  if (names.length === 0) return [];
  const handsOn = [...NATIVE_BUILTIN_CAPABILITIES, ...NATIVE_DELEGATION_CAPABILITIES].filter(capability => capability.handsWorkOn === true);
  return [...new Set([...names, ...handsOn.map(capability => capability.name), ...(names.includes("bash") ? SHELL_TERMINALS : [])])];
}

function nativeToolMatchesCapability(tool: ToolDefinition, capability: NativeToolCapability): boolean {
  if (tool.name !== capability.name || tool.actionClass !== capability.actionClass) return false;
  const actual = tool.context;
  const expected = capability.context;
  if (expected?.kind !== "mcp") return actual === undefined || actual.kind === "native";
  return actual?.kind === "mcp" && actual.server.id === expected.server.id
    && actual.server.name === expected.server.name && actual.server.version === expected.server.version
    && actual.server.transport === expected.server.transport && actual.server.configSha256 === expected.server.configSha256;
}

/**
 * Readiness and scope presentation share ONE authenticated snapshot. A policy
 * name alone cannot claim an implementation exists. Additional capabilities
 * must come from an explicitly reviewed composition (for example pinned MCP).
 */
export function selectSupportedNativeTools(snapshot: VerifiedToolsConfigSnapshot,
  additionalCapabilities: readonly NativeToolCapability[] = []): readonly ToolDefinition[] {
  if (!snapshot.signatureValid || !snapshot.config) return [];
  const tools = snapshot.config.tools.allowedTools;
  const names = tools.map(tool => tool.name.trim().toLowerCase());
  if (new Set(names).size !== names.length) return [];
  const supported = new Map(NATIVE_BUILTIN_CAPABILITIES.map(capability => [capability.name, capability]));
  for (const capability of additionalCapabilities) {
    // A caller cannot redefine the identity of a built-in implementation.
    if (!supported.has(capability.name)) supported.set(capability.name, capability);
  }
  return tools.filter(tool => {
    const capability = supported.get(tool.name);
    return capability !== undefined && nativeToolMatchesCapability(tool, capability);
  });
}
