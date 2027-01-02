import { statSync } from "node:fs";
import { z } from "zod";
import { defineTool } from "../toolRegistry.js";
import type { ToolDefinition } from "../toolTypes.js";
import { lookIn } from "../chatCopy.js";
import { listDirectory, type DirectoryListing } from "./workspaceWalk.js";

/**
 * `ls` (SH-TOOLS-02): one directory level, bounded and honest about what it left out.
 *
 * READ_ONLY with no path policy, like `glob` and `grep`: the workspace bound and the protected-directory identities
 * are the limits, and they are checked in the body (`insideWorkspace`), not only by a guard. Symlinks are listed as
 * links and never followed. Repository ignore rules apply as `glob` applies them unless `includeIgnored` is set, and
 * an ignored directory lists nothing but the notice saying so;
 * `node_modules` and `dist` are listed when present, since they exist, although `glob` and `grep` do not descend into
 * them.
 */

const args = z.object({
  path: z.string().min(1).default("."),
  includeIgnored: z.boolean().default(false),
  maxEntries: z.number().int().positive().max(2_000).default(500)
}).strict();

/** One entry as a line. `folder_read` lists in the same way. */
export const listedEntry = (entry: DirectoryListing["entries"][number]): string => entry.kind === "directory" ? `d ${entry.name}/`
  : entry.kind === "symlink" ? `l ${entry.name}`
    : entry.kind === "file" ? `f ${entry.name}  ${entry.size ?? "?"}` : `? ${entry.name}`;

/** `copy`: the copy of the folder that the chat works in (../chatCopy.ts). */
export function lsTool(copy?: string): ToolDefinition {
  return defineTool({
    name: "ls",
    argumentDrift: {},
    actionClass: "READ_ONLY",
    description: "List one directory level of the workspace: d name/ for directories, f name <bytes> for files, l name for symlinks (not followed). Sorted by name, capped, and repository ignore rules apply unless includeIgnored.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "workspace-relative directory (default the workspace root)" },
        includeIgnored: { type: "boolean", description: "include entries hidden by repository ignore rules" },
        maxEntries: { type: "integer", minimum: 1, maximum: 2000, description: "entries to return (default 500)" }
      },
      additionalProperties: false
    },
    body: (execution) => {
      const parsed = args.parse(execution.arguments);
      const { folder, full, rel } = lookIn(execution.workspace, parsed.path, copy);
      if (!statSync(full).isDirectory()) throw new Error(`"${parsed.path}" is not a directory`);
      const listing = listDirectory(folder, full, { includeIgnored: parsed.includeIgnored, maxEntries: parsed.maxEntries });
      const lines = listing.entries.map(listedEntry);
      if (listing.directoryIgnored) lines.push(`[amc: ${rel} is hidden by ignore rules, as glob and grep hide it; pass includeIgnored to list it]`);
      else if (lines.length === 0) lines.push(`[amc: ${rel === "" ? "the workspace root" : rel} has no entries to show]`);
      if (listing.dropped > 0) lines.push(`[amc: ${listing.dropped} more entries not shown; raise maxEntries or list a subdirectory]`);
      if (listing.ignored > 0) lines.push(`[amc: ${listing.ignored} entries hidden by ignore rules; pass includeIgnored to see them]`);
      const output = lines.join("\n");
      return { ok: true, output, bytes: Buffer.byteLength(output, "utf8") };
    }
  });
}
