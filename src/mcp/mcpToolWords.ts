import { listScopedMcpConfigs, scopedMcpDirs } from "./mcpScopes.js";
import { nativeMcpToolName } from "./nativeMcpClient.js";

/**
 * "delete_note of notes" for the tool that AMC calls mcp_notes_1a2b…, or null. AMC's name holds a fingerprint of the
 * program's own name for the tool, so only a saved program that really offers it can match.
 */
export function mcpToolWords(workspace: string, toolName: string, amcHome?: string): string | null {
  if (!toolName.startsWith("mcp_")) return null;
  try {
    for (const { id, config } of listScopedMcpConfigs(workspace, scopedMcpDirs(workspace, amcHome)).entries) {
      const grant = config.grants?.find(({ name }) => nativeMcpToolName(id, name) === toolName);
      if (grant) return `${grant.name} of ${id}`;
    }
  } catch { /* AMC's own name stands there then */ }
  return null;
}
