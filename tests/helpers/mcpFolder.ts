import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { vi } from "vitest";
import { initBudgets } from "../../src/budgets/budgets.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { registerMcpCommands } from "../../src/mcp/mcpCli.js";
import { writeRuntimeFirewallPolicy } from "../../src/runtime/firewall.js";
import { initWorkspace } from "../../src/workspace.js";

/** Folders of one person with an AMC home of their own, `amc mcp …` in each, and what the signed record says. Call `end` after each test. */
export function mcpFolders() {
  const cwd = process.cwd(), made: string[] = [], out: string[] = [], err: string[] = [];
  const temp = (name: string) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), `amc-mcp-${name}-`))); made.push(dir); return dir; };
  const home = temp("home"); chmodSync(home, 0o700);
  vi.stubEnv("AMC_HOME", home); vi.stubEnv("HOME", home);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", temp("controls")); vi.stubEnv("AMC_VAULT_PASSPHRASE", "mcp-folders-fixture");
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(" ")); });
  const said = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { err.push(a.map(String).join(" ")); });
  return {
    home, temp, said,
    folder(name: string): string {
      const workspace = temp(name);
      initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
      initBudgets(workspace, "default"); writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
      return workspace;
    },
    async amc(folder: string, ...args: string[]) {
      process.chdir(folder); out.length = 0; err.length = 0; process.exitCode = undefined;
      const program = new Command(); program.exitOverride(); registerMcpCommands(program);
      await program.parseAsync(["node", "amc", "mcp", ...args]);
      const code = Number(process.exitCode ?? 0); process.exitCode = undefined;
      return { out: out.join("\n"), err: err.join("\n"), code };
    },
    /** The signed rows about tool programs, and with `text` the whole record as one text. */
    rows(folder: string): { readonly rows: Record<string, unknown>[]; readonly text: string } {
      const ledger = openLedger(folder, { readonly: true });
      try {
        const events = ledger.getAllEvents();
        return { text: JSON.stringify(events), rows: events.map(event => JSON.parse(event.meta_json) as Record<string, unknown>).filter(meta => meta.auditType === "NATIVE_MCP_PIN") };
      } finally { ledger.close(); }
    },
    end(): void {
      process.chdir(cwd); process.exitCode = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs();
      for (const dir of made) rmSync(dir, { recursive: true, force: true });
    }
  };
}
