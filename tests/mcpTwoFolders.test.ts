import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initBudgets } from "../src/budgets/budgets.js";
import { workspaceScope } from "../src/keys/highWater.js";
import { openLedger } from "../src/ledger/ledger.js";
import { registerMcpCommands } from "../src/mcp/mcpCli.js";
import { resolveScopedMcpSelection, scopedMcpDirs, writeScopedMcpConfig } from "../src/mcp/mcpScopes.js";
import { nativeMcpToolName } from "../src/mcp/nativeMcpClient.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { loadNativeMcpConfiguration, requireReviewedNativeMcpGrants, resolveNativeMcpServer } from "../src/setup/nativeMcpConfig.js";
import { loadToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { isGovernancePath } from "../src/vault/operatorContext.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { initWorkspace } from "../src/workspace.js";

/** A tool program that is saved "only for me" works in every folder of this person, with one yes in each. */
const directories: string[] = [], cwd = process.cwd(), terminal = process.stdin.isTTY;
const temp = (prefix: string) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix))); directories.push(dir); return dir; };
let out: string[] = [], err: string[] = [];
beforeEach(() => {
  Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { err.push(a.map(String).join(" ")); });
});
afterEach(() => {
  Object.defineProperty(process.stdin, "isTTY", { value: terminal, configurable: true });
  process.chdir(cwd); process.exitCode = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

async function amc(folder: string, ...args: string[]) {
  process.chdir(folder); out = []; err = []; process.exitCode = undefined;
  const program = new Command(); program.exitOverride(); registerMcpCommands(program);
  await program.parseAsync(["node", "amc", "mcp", ...args]);
  const code = Number(process.exitCode ?? 0); process.exitCode = undefined;
  return { out: out.join("\n"), err: err.join("\n"), code };
}

const SERVER = String.raw`
const fs = require('node:fs'), path = require('node:path');
const tools = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'tools.json'), 'utf8')).map(name => ({name, description: 'About ' + name, inputSchema: {type:'object',properties:{},additionalProperties:false}}));
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line); if (request.id === undefined) return;
  const result = request.method === 'initialize' ? {protocolVersion:request.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'notes',version:'1'}}
    : request.method === 'tools/list' ? {tools: tools()} : {};
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\n');
});`;

function twoFolders() {
  const home = temp("amc-two-home-"); chmodSync(home, 0o700);
  vi.stubEnv("AMC_HOME", home); vi.stubEnv("HOME", home);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", temp("amc-two-controls-")); vi.stubEnv("AMC_VAULT_PASSPHRASE", "two-folders-fixture");
  const folder = (name: string) => {
    const workspace = temp(`amc-two-${name}-`);
    initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
    initBudgets(workspace, "default"); writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
    return workspace;
  };
  const a = folder("a"), b = folder("b"), tools = (names: string[]) => writeFileSync(join(a, "tools.json"), JSON.stringify(names));
  writeFileSync(join(a, "server.cjs"), SERVER); tools(["find_note", "delete_note"]);
  const user = scopedMcpDirs(a).user;
  return { a, b, tools, path: join(user, "notes.json"), user, signatures: () => readdirSync(user).filter(name => name.endsWith(".sig")).sort() };
}
/** What a chat in this folder gets: the server, or the sentence that says why not. */
const chat = (workspace: string) => resolveScopedMcpSelection(workspace, ["notes"], scopedMcpDirs(workspace));
const addInA = (f: ReturnType<typeof twoFolders>, ...more: string[]) => amc(f.a, "add", "notes", "--scope", "user", "--yes", ...more, "--", "node", "server.cjs");

it("asks once in each folder, and a yes in the second one leaves the first one's alone", async () => {
  clearAgentMarkersForTest();
  const f = twoFolders();
  const added = await addInA(f);
  expect(added.code, added.err).toBe(0);
  expect(added.out).toContain("Allowed in this folder. In another folder AMC asks you once more.");
  // The program and its start file stand with their full place, so another folder starts the same ones.
  const saved = JSON.parse(readFileSync(f.path, "utf8"));
  expect(saved.server.command).toMatch(/^\/.*\/node$/);
  expect(saved.server.args).toEqual([join(f.a, "server.cjs")]);
  expect(added.out).toContain(`${saved.server.command} ${saved.server.args[0]}`);
  expect(chat(f.a).entries).toHaveLength(1);

  const early = await amc(f.b, "list");
  expect(early.out).toContain("notes · only for you · not allowed in this folder yet: amc mcp review notes");
  expect(early.out).not.toMatch(/changed since/i);
  expect(JSON.parse((await amc(f.b, "list", "--json")).out).servers).toMatchObject([{ id: "notes", here: "not-yet", mountable: false }]);
  expect(() => chat(f.b)).toThrow("notes is not allowed in this folder yet. Look at its tools first: amc mcp review notes");
  // The two engines behind a chat refuse too, however the file reaches them.
  expect(() => requireReviewedNativeMcpGrants(loadNativeMcpConfiguration(f.path), f.b, "WRITE_HIGH")).toThrow(/not allowed in this folder yet/);
  await expect(resolveNativeMcpServer(loadNativeMcpConfiguration(f.path).config, { workspace: f.b })).rejects.toThrow(/not allowed in this folder yet/);

  const before = readFileSync(f.path, "utf8");
  const reviewed = await amc(f.b, "review", "notes", "--yes");
  expect(reviewed.code, reviewed.err).toBe(0);
  expect(reviewed.out).toContain("find_note");
  expect(readFileSync(f.path, "utf8")).toBe(before);
  for (const folder of [f.a, f.b]) {
    expect(chat(folder).entries).toHaveLength(1);
    expect((await amc(folder, "list")).out).toContain("notes · only for you · allowed in this folder");
    await resolveNativeMcpServer(loadNativeMcpConfiguration(f.path).config, { workspace: folder });
  }
  expect(f.signatures()).toEqual([f.a, f.b].map(folder => `notes.json.${workspaceScope(folder)}.sig`).sort());
  expect(loadToolsConfig(f.b).tools.allowedTools.map(tool => tool.name)).toContain(nativeMcpToolName("notes", "delete_note"));
  const ledger = openLedger(f.b, { readonly: true });
  try {
    expect(ledger.getAllEvents().map(event => JSON.parse(event.meta_json) as Record<string, unknown>).filter(meta => meta.auditType === "NATIVE_MCP_PIN"))
      .toMatchObject([{ serverId: "notes", status: "tools-read" }, { serverId: "notes", status: "created" }, { serverId: "notes", status: "switched-on" }]);
  } finally { ledger.close(); }

  const again = await amc(f.b, "review", "notes", "--yes");
  expect(again.out).toContain("notes is allowed in this folder already, and nothing changed since your yes.");
  expect((await amc(f.a, "remove", "notes", "--scope", "user")).code).toBe(0);
  expect(f.signatures()).toEqual([]);
}, 180_000);

it("asks again in both folders when the program has other tools, and keeps out what the person left out", async () => {
  const f = twoFolders();
  expect((await addInA(f, "--tool", "find_note")).code).toBe(0);
  expect((await amc(f.b, "review", "notes", "--yes")).code).toBe(0);
  const other = await amc(f.b, "review", "notes", "--tool", "delete_note", "--yes");
  expect(other.code).toBe(1);
  expect(other.err).toContain("notes is saved only for you, with 1 tool. To allow other tools here, add it for this folder under another name.");

  f.tools(["find_note", "delete_note", "share_note"]);
  const looked = await amc(f.b, "review", "notes", "--yes");
  expect(looked.code, looked.err).toBe(0);
  expect(looked.out).toContain("New since your last yes: share_note.");
  expect(JSON.parse(readFileSync(f.path, "utf8")).grants.map((grant: { name: string }) => grant.name)).toEqual(["find_note", "share_note"]);
  expect((await amc(f.a, "list")).out).toContain("notes · only for you · changed since your yes: amc mcp review notes");
  expect(() => chat(f.a)).toThrow();
  expect(chat(f.b).entries).toHaveLength(1);
  expect((await amc(f.a, "review", "notes", "--yes")).code).toBe(0);
  for (const folder of [f.a, f.b]) expect(chat(folder).entries).toHaveLength(1);
}, 180_000);

it("still takes the one signature that an older AMC wrote, and never an older copy without a pin", async () => {
  const f = twoFolders();
  expect((await addInA(f)).code).toBe(0);
  const own = join(f.user, `notes.json.${workspaceScope(f.a)}.sig`), signature = readFileSync(own), bytes = readFileSync(f.path, "utf8");
  rmSync(own); writeFileSync(`${f.path}.sig`, signature, { mode: 0o600 });
  expect(chat(f.a).entries).toHaveLength(1);
  expect((await amc(f.b, "list")).out).toContain("not allowed in this folder yet");
  expect((await amc(f.b, "review", "notes", "--yes")).code).toBe(0);
  for (const folder of [f.a, f.b]) expect(chat(folder).entries).toHaveLength(1);

  const { pin: _pin, ...older } = JSON.parse(bytes);
  writeScopedMcpConfig(scopedMcpDirs(f.a), "user", older, true);
  expect(existsSync(`${f.path}.sig`)).toBe(false);
  expect(f.signatures()).toEqual([]);
  for (const folder of [f.a, f.b]) expect(() => chat(folder)).toThrow();
  const c = temp("amc-two-c-");
  initWorkspace({ workspacePath: c, agentId: "default", trustBoundaryMode: "isolated" });
  expect(() => chat(c)).toThrow(/rollback/i);
}, 180_000);

it("looks at a copied program that nobody looked at yet, without its settings being typed again", async () => {
  const f = twoFolders();
  writeScopedMcpConfig(scopedMcpDirs(f.a), "user", { schemaVersion: 1, server: { id: "notes", command: process.execPath, args: [join(f.a, "server.cjs")] } });
  expect((await amc(f.b, "list")).out).toContain("notes · only for you · not allowed in this folder yet: amc mcp review notes");
  expect((await amc(f.b, "review", "notes", "--yes")).code).toBe(0);
  expect(chat(f.b).entries).toHaveLength(1);
  const missing = await amc(f.b, "review", "nothing", "--yes");
  expect(missing.code).toBe(1);
  expect(missing.err).toContain("nothing");
}, 120_000);

it("without a yes nothing is allowed, and an agent's shell cannot use the remembered unlock for a look", async () => {
  const f = twoFolders();
  expect((await addInA(f)).code).toBe(0);
  const silent = await amc(f.b, "review", "notes"); // no terminal here, so nobody can answer
  expect(silent.code).toBe(1);
  expect(silent.err).toContain("Nothing was allowed.");
  expect(() => chat(f.b)).toThrow(/not allowed in this folder yet/);
  expect(isGovernancePath("mcp review")).toBe(true);
}, 120_000);
