import { resolve } from "node:path";
import { commandArgumentError, commandInputs, toolhubGitWords } from "./commandArguments.js";
import type { ToolDefinition } from "./toolsSchema.js";
import { validateToolRequest } from "./toolhubValidators.js";
import { checkFsTarget, executeFsRead, executeFsWrite, type CheckedFile } from "./toolhubExecutors/fs.js";
import { executeGit } from "./toolhubExecutors/git.js";
import { executeHttpFetch } from "./toolhubExecutors/http.js";
import { TOOLHUB_SPAWN_TIMEOUT_MS, executeProcessSpawn } from "./toolhubExecutors/process.js";

/** Called only after ToolHub has checked the request. Keep validation and the words passed to each executor together. */
export async function runBuiltIn(workspace: string, toolName: string, args: Record<string, unknown>, simulate: boolean,
  checked: CheckedFile | undefined, key?: { idempotencyKey: string; header: string | null }): Promise<Record<string, unknown>> {
  const cwd = resolve(workspace, typeof args.cwd === "string" ? args.cwd : workspace);
  if (toolName === "fs.read" || toolName === "fs.write") {
    const path = resolve(workspace, typeof args.path === "string" ? args.path : "");
    if (!simulate && !checked) throw new Error("Missing checked ToolHub file path.");
    const file = { path, checkedPath: checked?.path ?? path, simulate };
    return toolName === "fs.read"
      ? executeFsRead({ ...file, identity: checked?.identity ?? null, root: checked?.root, folders: checked?.folders, maxBytes: Number(args.maxBytes ?? 200000) })
      : executeFsWrite({ ...file, root: checked?.root, content: String(args.content ?? "") });
  }

  if (toolName === "git.status") {
    const out = executeGit({ subcommand: "status", args: toolhubGitWords(toolName, args), cwd, simulate, timeoutMs: TOOLHUB_SPAWN_TIMEOUT_MS });
    return out;
  }

  if (toolName === "git.commit") {
    const commitArgs = toolhubGitWords(toolName, args);
    const out = executeGit({ subcommand: "commit", args: commitArgs, cwd, simulate, timeoutMs: TOOLHUB_SPAWN_TIMEOUT_MS });
    return out;
  }

  if (toolName === "git.push") {
    const pushArgs = toolhubGitWords(toolName, args);
    const out = executeGit({ subcommand: "push", args: pushArgs, cwd, simulate, timeoutMs: TOOLHUB_SPAWN_TIMEOUT_MS });
    return out;
  }

  if (toolName === "http.fetch") {
    const url = typeof args.url === "string" ? args.url : "";
    const method = args.method ? String(args.method) : "GET";
    const headers: Record<string, string> = {};
    if (args.headers && typeof args.headers === "object") {
      for (const [key, value] of Object.entries(args.headers as Record<string, unknown>)) {
        headers[key] = String(value);
      }
    }
    const body = typeof args.body === "string" ? args.body : undefined;
    const out = await executeHttpFetch({
      workspace,
      url,
      method,
      headers,
      body,
      simulate,
      ...(key?.header ? { idempotency: { header: key.header, key: key.idempotencyKey } } : {})
    });
    return out;
  }

  if (toolName === "process.spawn") {
    const { binary, argv, env } = commandInputs[toolName].parse(args);
    const out = executeProcessSpawn({
      binary,
      argv,
      cwd,
      env,
      simulate,
      timeoutMs: TOOLHUB_SPAWN_TIMEOUT_MS
    });
    return out;
  }

  throw new Error(`Unsupported tool implementation: ${toolName}`);
}

export function settingsRefusal(workspace: string, tool: ToolDefinition, args: Record<string, unknown>, trusted: boolean): string | null {
  if (!trusted) return "Signed tool or action settings could not be verified";
  if (!Object.hasOwn(commandInputs, tool.name)) return null;
  const shape = commandArgumentError(tool.name, args, "toolhub");
  if (shape) return shape;
  const checked = validateToolArgs(workspace, tool, args, true, true);
  return checked.ok ? null : (checked.reason ?? "The command is outside the signed tool rules");
}

export function validateToolArgs(workspace: string, tool: ToolDefinition, args: Record<string, unknown>, simulate: boolean, commandIntent = false):
  { ok: boolean; reason?: string; file?: CheckedFile } {
  // Both paths check the submitted shape before reaching here. The native
  // Git surface supplies its own arguments and does not use these defaults.
  const effective = (tool.name === "git.status" || tool.name === "git.commit") && args.args === undefined && args.message === undefined
    ? { ...args, args: toolhubGitWords(tool.name, args) } : args;
  const verdict = validateToolRequest({ workspace, tool, args: effective, commandIntent });
  if (!verdict.ok || simulate || (tool.name !== "fs.read" && tool.name !== "fs.write")) return verdict;
  return checkFsTarget(workspace, resolve(workspace, typeof args.path === "string" ? args.path : ""), tool);
}
