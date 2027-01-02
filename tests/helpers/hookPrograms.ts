import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { installHookIntegration } from "../../src/adapters/hookIntegration.js";
import { evaluateProviderHookControl } from "../../src/bridge/hookControl.js";
import { handleHookControlRequest } from "../../src/bridge/hookControlRoute.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { agentId, claudeWorkspace, controlRequest, lease, recorded } from "./claudeCodeHookFixtures.js";
import { controlledWorkspace, fakePiPackage, piEnvelope } from "./piHookFixtures.js";

type HookToolCall = readonly [tool: string, input: Record<string, unknown>];

/** Another company's program that asks AMC before each of its own tools, with the names it has for them. */
export interface HookProgram {
  readonly workspace: () => string;
  /** The same `id` again is the same call, tried once more. */
  readonly ask: (workspace: string, call: HookToolCall, id?: string, agent?: string) => ReturnType<typeof evaluateProviderHookControl>;
  readonly search: (folder: string) => HookToolCall;
  readonly names: (folder: string) => readonly HookToolCall[];
  readonly read: (file: string) => HookToolCall;
  readonly write: (file: string, content: string) => HookToolCall;
}

let calls = 0;
const fresh = (): string => `call-${++calls}`;

export const HOOK_PROGRAMS: Readonly<Record<"Claude Code" | "Gemini CLI" | "Pi", HookProgram>> = {
  "Claude Code": {
    workspace: () => claudeWorkspace(),
    ask: (workspace, [tool, input], id = fresh(), agent = agentId) => evaluateProviderHookControl({ workspace, authenticatedAgentId: agent, provider: "claude-code", lease,
      rawInput: controlRequest({ ...recorded("PreToolUse-bash", workspace), tool_name: tool, tool_input: input, tool_use_id: `toolu_${id}` }) }),
    search: (path) => ["Grep", { pattern: "KEY", path }],
    names: (path) => [["Glob", { pattern: "**/*", path }]],
    read: (file_path) => ["Read", { file_path }],
    write: (file_path, content) => ["Write", { file_path, content }],
  },
  "Gemini CLI": {
    workspace: () => controlledWorkspace(agentId),
    ask: (workspace, [tool, input], id = fresh(), agent = agentId) => evaluateProviderHookControl({ workspace, authenticatedAgentId: agent, provider: "gemini-cli", lease,
      rawInput: JSON.stringify({ hook_event_name: "BeforeTool", tool_name: tool, tool_input: input, nonce: id }) }),
    search: (path) => ["search_file_content", { pattern: "KEY", path }],
    names: (path) => [["glob", { pattern: "**/*", path }], ["list_directory", { path }]],
    read: (file_path) => ["read_file", { file_path }],
    write: (file_path, content) => ["write_file", { file_path, content }],
  },
  Pi: {
    workspace: () => {
      const dir = controlledWorkspace(agentId);
      installHookIntegration({ workspace: dir, provider: "pi", agentId, mode: "control", piPackageDir: fakePiPackage() });
      handleHookControlRequest({ workspace: dir, authenticatedAgentId: agentId, provider: "pi", lease, rawInput: JSON.stringify({ hook_event_name: "session_start",
        pi: { version: "1.0.4", mode: "print", sessionId: "pi-session", extensionSha256: sha256Hex(readFileSync(resolve("dist", "adapters", "pi", "amcPiExtension.js"))) } }) });
      return dir;
    },
    ask: (workspace, [tool, input], id = fresh(), agent = agentId) => evaluateProviderHookControl({ workspace, authenticatedAgentId: agent, provider: "pi", lease,
      rawInput: piEnvelope(tool, input, { toolCallId: `toolu_${id}`, nonce: `nonce-${id.padStart(16, "0")}` }) }),
    search: (path) => ["grep", { pattern: "KEY", path }],
    names: (path) => [["find", { pattern: "*", path }], ["ls", { path }]],
    read: (path) => ["read", { path }],
    write: (path, content) => ["write", { path, content }],
  },
};
