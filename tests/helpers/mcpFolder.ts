import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { vi } from "vitest";
import { initBudgets } from "../../src/budgets/budgets.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { registerMcpCommands } from "../../src/mcp/mcpCli.js";
import { writeRuntimeFirewallPolicy } from "../../src/runtime/firewall.js";
import { initWorkspace } from "../../src/workspace.js";
import { clearAgentMarkersForTest } from "./agentMarkers.js";

/** A tool program that a test can break (a file `<name>.broken` beside it) and change (`tools.json`). It writes down its starts, ends and calls. */
const PROGRAM = String.raw`
const fs = require('node:fs'), path = require('node:path'), name = process.argv[2], here = file => path.join(__dirname, file);
const note = line => fs.appendFileSync(here('program.log'), name + ' ' + line + '\n');
note('start'); process.on('exit', () => note('end')); process.on('SIGTERM', () => process.exit(0));
if (fs.existsSync(here(name + '.broken'))) { console.error('Error: the file with the notes is gone'); process.exit(1); }
const tools = () => (fs.existsSync(here('tools.json')) ? JSON.parse(fs.readFileSync(here('tools.json'), 'utf8')) : ['add_note'])
  .map(tool => ({name: tool, description: 'About ' + tool, inputSchema: {type:'object',properties:{text:{type:'string'}},additionalProperties:false}}));
const lines = require('node:readline').createInterface({ input: process.stdin });
lines.on('close', () => process.exit(0));
lines.on('line', line => {
  const request = JSON.parse(line); if (request.id === undefined) return;
  if (request.method === 'tools/call') note('call ' + JSON.stringify(request.params.arguments));
  const result = request.method === 'initialize' ? {protocolVersion:request.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name,version:'1'}}
    : request.method === 'tools/list' ? {tools: tools()} : request.method === 'tools/call' ? {content:[{type:'text',text:'the note is saved'}]} : {};
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\n');
});`;

/** Folders of one person with an AMC home of their own, `amc mcp …` in each, and what the signed record says. Call `end` after each test. */
export function mcpFolders() {
  const cwd = process.cwd(), made: string[] = [], out: string[] = [], err: string[] = [];
  const temp = (name: string) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), `amc-mcp-${name}-`))); made.push(dir); return dir; };
  const home = temp("home"); chmodSync(home, 0o700);
  vi.stubEnv("AMC_HOME", home); vi.stubEnv("HOME", home); clearAgentMarkersForTest();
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
    /** Adds the test's own tool program under this name, with a yes. */
    async add(folder: string, id: string, ...options: string[]) {
      writeFileSync(join(folder, "program.cjs"), PROGRAM);
      const added = await this.amc(folder, "add", id, "--yes", ...options, "--", "node", "program.cjs", id);
      if (added.code !== 0) throw new Error(added.err);
      return added.out;
    },
    log: (folder: string): string[] => readFileSync(join(folder, "program.log"), "utf8").trim().split("\n"),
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

export { PROGRAM as localMcpProgram };
