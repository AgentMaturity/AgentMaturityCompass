import { NATIVE_BUILTIN_CAPABILITIES, NATIVE_DELEGATION_CAPABILITIES } from "../agent/nativeToolCapabilities.js";
import { commandHookMatches, type NativeCommandHookEvent } from "./nativeCommandHookConfig.js";
import { nativeCommandHookInput } from "./nativeCommandHooks.js";

/** The made-up action that a hook is tried with, in the terminal (`hooks test`) and on the page Hooks. */
export function hookExample(event: NativeCommandHookEvent, workspace: string, tool: string): Record<string, unknown> {
  return nativeCommandHookInput(event, { sessionId: null, cwd: workspace }, event === "PreToolUse" || event === "PermissionRequest"
    ? { tool_name: tool, tool_use_id: "hooks-test", action_class: "WRITE_LOW", requested_mode: "SIMULATE", tool_input: { path: "hooks-test.txt", content: "" }, tool_input_truncated: false,
      ...(event === "PermissionRequest" ? { would_ask: true } : {}), synthetic: true }
    : event === "PostToolUse" ? { tool_name: tool, tool_use_id: "hooks-test", tool_response: { ok: true, output_sha256: "0".repeat(64), output_bytes: 0 }, synthetic: true }
    : event === "UserPromptSubmit" ? { prompt: "hooks test", prompt_truncated: false, synthetic: true } : { synthetic: true });
}

/** A tool that this hook listens to: writing a file when it does, else the first one that fits. */
export function toolFor(matcher: string): string {
  const names = ["fs.write", ...[...NATIVE_BUILTIN_CAPABILITIES, ...NATIVE_DELEGATION_CAPABILITIES].map(one => one.name)];
  return names.find(name => commandHookMatches(matcher, name)) ?? matcher.split("|")[0]!.trim().replace(/\*$/, "example");
}
