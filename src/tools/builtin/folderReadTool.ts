/**
 * `folder_read`: reads in a folder outside the workspace that an owner opened for this agent, and changes nothing there.
 * A tool of its own, so the bound of every other file tool stays the workspace. The signed list is read again at every
 * call, and the place that a name really leads to must lie in the open folder.
 */
import { statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { z } from "zod";
import { closedIn } from "../../rules/keptNames.js";
import { isClosedPath } from "../../toolhub/closedPaths.js";
import { FOLDER_TOOL } from "../../toolhub/folderFields.js";
import { closedFolder } from "../../toolhub/openFolders.js";
import { pathPatterns } from "../../toolhub/pathPatterns.js";
import { findToolDefinition, loadVerifiedToolsConfigSnapshot } from "../../toolhub/toolhubValidators.js";
import { defineTool } from "../toolRegistry.js";
import type { ToolBodyResult, ToolDefinition, ToolExecution } from "../toolTypes.js";
import { readPresentation } from "./fsReadPresentation.js";
import { scanRegularFile } from "./fsRegularFile.js";
import { listedEntry } from "./lsTool.js";
import { searchInWorker } from "./searchTools.js";
import { insideWorkspace } from "./workspacePath.js";
import { listDirectory } from "./workspaceWalk.js";

const args = z.strictObject({
  folder: z.string().min(1).max(1024).optional(),
  file: z.string().min(1).max(4096).default("."),
  search: z.string().min(1).max(1024).optional(),
  offset: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).max(20_000).optional()
});
const MAX_ENTRIES = 1_000, MAX_BYTES = 400_000;
const refused = (output: string): ToolBodyResult => ({ ok: false, output, bytes: 0 });

/** What the signed list opens for this agent now, and the names that it closes for every tool for files. */
function openFor(workspace: string, agentId: string): { readonly folders: readonly string[]; readonly closed: readonly string[] } {
  const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace);
  if (!signatureValid || config === null) return { folders: [], closed: [] };
  return { folders: (findToolDefinition(config, FOLDER_TOOL)?.folders ?? []).filter(({ agent }) => agent === agentId).map(({ path }) => path), closed: closedIn(config) };
}

async function body(execution: ToolExecution): Promise<ToolBodyResult> {
  const { folder, file, search, offset, limit } = args.parse(execution.arguments), { folders, closed } = openFor(execution.workspace, execution.agentId);
  if (execution.fileBoundary !== undefined) return refused("This call is kept inside its own folder, so it reads no other one.");
  if (folders.length === 0) return refused("No other folder is open for this agent. An owner opens one on the page What an AI may do.");
  const root = folder === undefined ? folders.length === 1 ? folders[0] : undefined : folders.find((one) => one === resolve(folder));
  if (root === undefined) return refused(`Name one of these as folder: ${folders.join(", ")}`);
  const problem = closedFolder(execution.workspace, root);
  if (problem !== null) return refused(problem);
  let full: string, name: string, isFolder: boolean;
  try {
    ({ full, rel: name } = insideWorkspace(root, file));
    isFolder = statSync(full).isDirectory();
  } catch (error) {
    return refused((error as NodeJS.ErrnoException).code === "ENOENT" ? "There is no such file in this folder." : "AMC does not open this. It leads out of the open folder, or AMC keeps it closed.");
  }
  const denied = pathPatterns([], closed);
  // Asked for a folder with a name behind it too, so that a closed folder is not listed either.
  if (name !== "" && [name, ...(isFolder ? [`${name}/a`] : [])].some((one) => isClosedPath(one) || denied(one) !== null)) return refused("This file is closed. Files like it usually hold keys, or an owner closed it.");
  if (search !== undefined) {
    if (!isFolder) return refused("Leave out file to search in the whole folder, or name a folder in it.");
    return await searchInWorker({ kind: "grep", workspace: root, args: { pattern: search, ...(name === "" ? {} : { path: name }), includeIgnored: false, caseInsensitive: false, fixedStrings: false, multiline: false,
      context: 0, mode: "content", offset: offset === undefined ? 0 : offset - 1, timeoutMs: 10_000, maxScannedBytes: 20_000_000, maxResults: Math.min(limit ?? 100, 2_000), maxBytes: 100_000, rules: [{ allow: [], deny: closed }] } }, execution.signal);
  }
  if (isFolder) {
    const { entries, dropped } = listDirectory(root, full, { includeIgnored: true, maxEntries: MAX_ENTRIES });
    const output = [...entries.map(listedEntry), ...(entries.length === 0 ? ["[amc: nothing to show here]"] : []), ...(dropped > 0 ? [`[amc: ${dropped} more entries not shown; name a folder further inside]`] : [])].join("\n");
    return { ok: true, output, bytes: Buffer.byteLength(output, "utf8") };
  }
  const shown = readPresentation((consume) => scanRegularFile(full, consume), relative(root, full), MAX_BYTES, offset === undefined && limit === undefined ? null : { offset: offset ?? 1, limit: limit ?? 2_000 });
  return { ok: true, output: shown.output, bytes: shown.retainedBytes };
}

export function folderReadTool(folders: readonly string[]): ToolDefinition {
  return defineTool({
    name: FOLDER_TOOL,
    argumentDrift: {},
    actionClass: "READ_ONLY",
    description: `Read outside the workspace, in a folder that an owner opened for you. Nothing there can be changed. Open: ${folders.join(", ")}. Without file it lists the folder; with file it reads that file, or lists that folder; with search it looks for a JavaScript regular expression in the files. Files that usually hold keys stay closed.`,
    parameters: {
      type: "object",
      properties: {
        folder: { type: "string", description: "one of the open folders, by its whole path; may be left out when only one is open" },
        file: { type: "string", description: "a file or folder inside it, for example src/index.ts" },
        search: { type: "string", description: "a regular expression to look for, in the whole folder or in the folder that file names" },
        offset: { type: "integer", minimum: 1, description: "first line to read, or first match to show" },
        limit: { type: "integer", minimum: 1, maximum: 20000, description: "how many lines or matches" }
      },
      additionalProperties: false
    },
    body
  });
}

/** Empty when nothing is open for this agent, so an AI never hears of a tool that it cannot use. */
export function folderTools(workspace: string, agentId: string): readonly ToolDefinition[] {
  const { folders } = openFor(workspace, agentId);
  return folders.length === 0 ? [] : [folderReadTool(folders)];
}
