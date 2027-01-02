import { listScopedMcpConfigs, scopedMcpDirs } from "../mcp/mcpScopes.js";
import type { DoctorCheck } from "./doctorRules.js";

/** Inspect registered configurations only. Never run discovery or print commands, arguments or paths. */
export function localMcpChecks(workspace: string): DoctorCheck[] {
  const checks: DoctorCheck[] = [];
  try {
    const { entries, problems } = listScopedMcpConfigs(workspace, scopedMcpDirs(workspace));
    const local = entries.filter(entry => entry.transport === "stdio").map(entry => `${entry.scope}:${entry.id}`);
    if (local.length) checks.push({ id: "mcp-local-servers", status: "INFO",
      message: `Configured local MCP servers run unconfined with your file and network permissions when started. ${local.join(", ")}` });
    if (!problems.length) return checks;
  } catch { /* Config locations can be unavailable even before a workspace is initialized. */ }
  checks.push({ id: "mcp-inventory", status: "WARN", message: "The scoped MCP server list may be incomplete.",
    fixHint: "Run amc mcp list to check unreadable or invalid configurations." });
  return checks;
}
