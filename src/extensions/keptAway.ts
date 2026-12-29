import { statSync } from "node:fs";
import { relative } from "node:path";
import { FOLDER_TOOL } from "../toolhub/folderFields.js";
import { openFolderAround } from "../tools/builtin/folderReadTool.js";
import type { ToolExecution } from "../tools/toolTypes.js";
import { workspaceNativeHooks } from "./nativeHookRuntime.js";

/**
 * Which of these files a hook keeps away from the AI. The words of a file that a person names with `@` go along with the
 * question. No tool reads them, so no hook would look. AMC asks the hooks here as it does before the AI reads the file.
 */
export async function keptAwayByHooks(workspace: string, agentId: string, paths: readonly string[]): Promise<ReadonlySet<string>> {
  const away = new Set<string>(), hooks = paths.length === 0 ? undefined : workspaceNativeHooks(workspace, () => null);
  if (hooks?.handles?.("PreToolUse") !== true) return away;
  for (const [index, path] of paths.entries()) {
    const folder = openFolderAround(workspace, agentId, path), callId = `named-file-${index + 1}`;
    const call: ToolExecution = { token: callId, callId, rootCallId: callId, parentToken: null, agentId, workspace, actionClass: "READ_ONLY", requestedMode: "EXECUTE", effectiveMode: "EXECUTE",
      ...(folder === null ? { name: statSync(path).isDirectory() ? "ls" : "fs.read", arguments: { path: relative(workspace, path) || "." } } : { name: FOLDER_TOOL, arguments: { folder: folder.root, file: relative(folder.root, folder.real) || "." } }) };
    await hooks.prepare(call);
    if (hooks.guard(call) !== undefined) away.add(path);
  }
  return away;
}
