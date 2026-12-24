import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { openLedger } from "../src/ledger/ledger.js";
import { lockVault } from "../src/vault/vault.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import YAML from "yaml";
import { initToolsConfig, loadToolsConfig, toolsConfigPath, toolsConfigSigPath } from "../src/toolhub/toolhubValidators.js";
import { allowlistWithMcpGrants } from "../src/mcp/mcpAddReview.js";
import { nativeMcpToolName } from "../src/mcp/nativeMcpClient.js";
import { registerMcpCommands } from "../src/mcp/mcpCli.js";
import { reviewAndAllowMcpServer } from "../src/mcp/mcpAddReviewCli.js";
import { scopedMcpDirs, writeScopedMcpConfig } from "../src/mcp/mcpScopes.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

/** `amc mcp config | list-tools | add | remove | list | get | sign` and the add review, run in-process (no child CLI). */
const directories: string[] = [];
const temp = (prefix: string) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix))); directories.push(dir); return dir; };
const strip = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, "");

let out: string[]; let err: string[]; let errStream: string[];
const cwd = process.cwd();
const ttyIn = process.stdin.isTTY;
beforeEach(() => {
  out = []; err = []; errStream = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { out.push(strip(a.map(String).join(" "))); });
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { err.push(strip(a.map(String).join(" "))); });
  vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => { errStream.push(String(chunk)); return true; }) as never);
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
  Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
  process.exitCode = undefined;
});
afterEach(() => {
  process.chdir(cwd);
  Object.defineProperty(process.stdin, "isTTY", { value: ttyIn, configurable: true });
  process.exitCode = undefined;
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

async function amc(...args: string[]): Promise<{ out: string; err: string; code: number }> {
  const start = { out: out.length, err: err.length };
  const program = new Command(); program.exitOverride();
  registerMcpCommands(program);
  process.exitCode = undefined;
  await program.parseAsync(["node", "amc", "mcp", ...args]);
  const code = Number(process.exitCode ?? 0);
  process.exitCode = undefined;
  return { out: out.slice(start.out).join("\n"), err: err.slice(start.err).join("\n"), code };
}

const SERVER = String.raw`
const fs = require('node:fs');
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line); fs.appendFileSync(process.argv[1], request.method + '\n');
  if (request.id === undefined) return;
  const result = request.method === 'initialize' ? {protocolVersion:request.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'scope-fixture',version:'1'}}
    : request.method === 'tools/list' ? {tools:[{name:'lookup',inputSchema:{type:'object',properties:{},additionalProperties:false}}]} : {};
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\n');
});`;

function workspaceFixture(init: boolean) {
  const workspace = temp("amc-mcp-inproc-ws-"), home = temp("amc-mcp-inproc-home-");
  chmodSync(home, 0o700);
  vi.stubEnv("AMC_HOME", home); vi.stubEnv("HOME", home);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", temp("amc-mcp-inproc-controls-"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "mcp-inproc-fixture");
  if (init) {
    initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
    initBudgets(workspace, "default"); writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  }
  trustFolderForTest(workspace); // HP-19: project files load only from a folder this machine trusts
  const log = join(workspace, "fixture.log"); writeFileSync(log, "");
  process.chdir(workspace);
  const script = join(workspace, "server.cjs");
  writeFileSync(script, SERVER.replace("process.argv[1]", "process.argv[2]"));
  return { workspace, home, log, script, dirs: scopedMcpDirs(workspace) };
}

describe("amc mcp config and list-tools", () => {
  it("config --json prints every IDE's file and config; Claude Code reads .mcp.json", async () => {
    const result = await amc("config", "--json");
    const configs = JSON.parse(result.out);
    expect(configs["Claude Code"]).toMatchObject({ file: ".mcp.json", config: { mcpServers: { amc: { command: "amc", args: ["mcp", "serve"] } } } });
    expect(Object.keys(configs)).toEqual(expect.arrayContaining(["Cursor", "Windsurf", "VS Code Copilot", "Kiro"]));
  });

  it("config names the file and the key that Windsurf and VS Code read", async () => {
    const configs = JSON.parse((await amc("config", "--json")).out);
    const server = { command: "amc", args: ["mcp", "serve"] };
    expect(configs.Windsurf).toMatchObject({ file: ".devin/mcp_config.json", config: { mcpServers: { amc: server } } });
    expect(configs["VS Code Copilot"]).toEqual({ file: ".vscode/mcp.json", config: { servers: { amc: server } } });
    const windsurf = (await amc("config", "--ide", "windsurf")).out;
    expect(windsurf).toContain("File: .devin/mcp_config.json");
    expect(windsurf).toContain("Windsurf's documents now call it Devin Local.");
  });

  it("config prints all snippets with the quick start, or only the named IDE", async () => {
    const all = await amc("config");
    expect(all.out).toContain("── Claude Code");
    expect(all.out).toContain("File: .mcp.json (in the project's top folder)");
    expect(all.out).toContain("Or let Claude Code write that file for you: claude mcp add --transport stdio --scope project amc -- amc mcp serve");
    expect(all.out).toContain("File: .cursor/mcp.json");
    expect(all.out).toContain("Quick start:");
    expect(all.out).toMatch(/Available tools: amc_/);
    const cursor = await amc("config", "--ide", "Cursor");
    expect(cursor.out).toContain("── Cursor");
    expect(cursor.out).not.toContain("── Claude Code");
  });

  it("config prints the text that Codex and Zed read", async () => {
    const codex = (await amc("config", "--ide", "codex")).out;
    expect(codex).toContain('[mcp_servers.amc]\ncommand = "amc"\nargs = ["mcp", "serve"]\n');
    expect(codex).toContain("codex mcp add amc -- amc mcp serve");
    const zed = (await amc("config", "--ide", "zed")).out;
    expect(zed).toContain("File: ~/.config/zed/settings.json");
    expect(zed).toMatch(/"context_servers": \{\s+"amc": \{\s+"command": "amc"/);
  });

  it("config refuses an unknown IDE and names the options", async () => {
    await expect(amc("config", "--ide", "emacs")).rejects.toThrow("exit 1");
    expect(err.join("\n")).toContain('Unknown IDE: "emacs". Options: claude-code, cursor, windsurf, vscode, kiro, codex, zed, generic');
  });

  it("list-tools prints each tool and the resource, or the metadata as JSON", async () => {
    const json = JSON.parse((await amc("list-tools", "--json")).out) as Array<{ name: string; description: string; input: string }>;
    expect(json.length).toBeGreaterThan(0);
    const text = (await amc("list-tools")).out;
    expect(text).toContain(json[0]!.name);
    expect(text).toContain("amc://agent/{agentId}");
    expect(text).toMatch(/Sector Packs available via amc_score_sector_pack: \d+ packs/);
  });
});

describe("amc mcp add refusals (nothing written)", () => {
  const cases: Array<[string, string[], RegExp]> = [
    ["an uppercase id", ["add", "Big", "--scope", "project", "--", "node"], /use a lowercase id/],
    ["a scope that is neither", ["add", "x", "--scope", "global", "--", "node"], /--scope must be user or project/],
    ["streamable-http without --url", ["add", "x", "--scope", "project", "--transport", "streamable-http", "--origin", "https://a.example"], /needs --url and --origin/],
    ["streamable-http with a command", ["add", "x", "--scope", "project", "--transport", "streamable-http", "--url", "https://a.example/mcp", "--origin", "https://a.example", "--", "node"], /takes no command or --env-ref/],
    ["legacy SSE", ["add", "x", "--scope", "project", "--transport", "sse", "--", "node"], /legacy SSE is not supported/],
    ["stdio without a command", ["add", "x", "--scope", "project"], /stdio needs the server command after --/],
    ["stdio with --url", ["add", "x", "--scope", "project", "--url", "https://a.example", "--", "node"], /stdio takes no --url, --origin or --header-ref/],
    ["an env ref without =", ["add", "x", "--scope", "project", "--env-ref", "TOKEN", "--", "node"], /TOKEN: expected NAME=credentialRef/],
    ["an unknown action class", ["add", "x", "--scope", "project", "--action-class", "ROOT", "--", "node"], /"ROOT" is not an action class/],
  ];
  for (const [name, args, message] of cases) {
    it(`refuses ${name}`, async () => {
      const { dirs } = workspaceFixture(false);
      const result = await amc(...args);
      expect(result.code).toBe(1);
      expect(result.err).toMatch(message);
      expect(existsSync(join(dirs.project, "x.json"))).toBe(false);
    });
  }

  it("--json carries the refusal code", async () => {
    workspaceFixture(false);
    const result = await amc("add", "x", "--scope", "nope", "--json", "--", "node");
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out)).toMatchObject({ ok: false, message: "--scope must be user or project." });
  });
});

describe("amc mcp add without review, list, get, remove, sign", () => {
  it("writes an unreviewed stdio file and a streamable-http file, lists and shows them, and removes one", async () => {
    const { dirs } = workspaceFixture(false);
    const added = await amc("add", "local", "--scope", "project", "--env-ref", "TOKEN=AMC_INPROC_TOKEN_REF", "--timeout-ms", "5000", "--", "node", "server.mjs");
    expect(added.code, added.err).toBe(0);
    expect(added.out).toContain(`Wrote ${join(dirs.project, "local.json")}`);
    expect(added.out).toContain("not yet reviewed");
    expect(added.out).toContain("Sign it: amc mcp sign local --scope project");
    expect(JSON.parse(readFileSync(join(dirs.project, "local.json"), "utf8")).server)
      .toEqual({ id: "local", command: "node", args: ["server.mjs"], envRefs: { TOKEN: "AMC_INPROC_TOKEN_REF" }, timeoutMs: 5000 });

    const http = await amc("add", "remote", "--scope", "user", "--transport", "streamable-http", "--url", "https://mcp.example/mcp",
      "--origin", "https://mcp.example", "--header-ref", "Authorization=AMC_INPROC_AUTH_REF", "--json");
    expect(http.code).toBe(0);
    const httpResult = JSON.parse(http.out);
    expect(httpResult).toMatchObject({ ok: true, id: "remote", scope: "user", reviewed: false, path: join(dirs.user, "remote.json") });
    expect(httpResult.next.join("\n")).not.toContain("amc mcp sign");

    const listed = JSON.parse((await amc("list", "--json")).out);
    expect(listed.servers.map((s: { scope: string; id: string; reviewed: boolean; mountable: boolean }) => [s.scope, s.id, s.reviewed, s.mountable]))
      .toEqual(expect.arrayContaining([["project", "local", false, false], ["user", "remote", false, false]]));
    const text = await amc("list");
    expect(text.out).toContain(`project scope: ${dirs.project}`);
    expect(text.out).toMatch(/project:local stdio unreviewed unsigned /);
    expect(text.out).toMatch(/user:remote streamable-http unreviewed /);

    // An unsigned project file is not admitted, so get refuses it; a user file is shown as --mcp would admit it.
    const unsigned = await amc("get", "project:local");
    expect(unsigned.code).toBe(1);
    expect(unsigned.err).toMatch(/sign/i);
    const shown = await amc("get", "user:remote");
    expect(shown.out).toContain(`user:remote ${join(dirs.user, "remote.json")}`);
    expect(shown.out).toContain("unreviewed");
    expect(shown.out).toContain('"url": "https://mcp.example/mcp"');
    expect(JSON.parse((await amc("get", "user:remote", "--json")).out)).toMatchObject({ ok: true, id: "remote", scope: "user" });

    const removed = await amc("remove", "remote", "--scope", "user");
    expect(removed.out).toBe(`Removed ${join(dirs.user, "remote.json")}.`);
    expect(existsSync(join(dirs.user, "remote.json"))).toBe(false);
    expect(JSON.parse((await amc("remove", "local", "--scope", "project", "--json")).out)).toMatchObject({ ok: true, id: "local", scope: "project" });
    const empty = await amc("list");
    expect(empty.out).toContain("No scoped MCP servers.");
  });

  it("get of a missing id and remove with a bad scope fail with exit code 1", async () => {
    workspaceFixture(false);
    expect((await amc("get", "nothing")).code).toBe(1);
    const removed = await amc("remove", "x", "--scope", "both", "--json");
    expect(removed.code).toBe(1);
    expect(JSON.parse(removed.out).message).toBe("--scope must be user or project.");
  });

  it("sign refuses the user scope and a digest other than the file's, signing nothing", async () => {
    const { dirs } = workspaceFixture(false);
    expect((await amc("add", "local", "--scope", "project", "--", "node", "server.mjs")).code).toBe(0);
    const user = await amc("sign", "local", "--scope", "user", "--expect-digest", "0".repeat(64));
    expect(user.code).toBe(1);
    expect(user.err).toContain("Only the project scope is signed");
    const wrong = await amc("sign", "local", "--scope", "project", "--expect-digest", "0".repeat(64), "--json");
    expect(wrong.code).toBe(1);
    expect(JSON.parse(wrong.out)).toMatchObject({ ok: false, code: "mcp-scope-digest-mismatch" });
    expect(existsSync(join(dirs.project, "local.json.sig"))).toBe(false);
  });
});

describe("amc mcp add review (mcpAddReviewCli)", () => {
  it("refuses a folder without a tool policy and saves nothing", async () => {
    const { dirs } = workspaceFixture(false);
    const result = await amc("add", "fixture", "--scope", "project", "--yes", "--", process.execPath, "-e", SERVER, join(dirs.project, "..", "x.log"));
    expect(result.code).toBe(1);
    expect(result.err).toContain("This folder has no AMC tool policy (.amc/tools.yaml); run amc init --coding first. Nothing was saved.");
    expect(existsSync(join(dirs.project, "fixture.json"))).toBe(false);
  });

  it("--yes reviews, allows and signs a project server; then a failed --force re-add keeps it unchanged", async () => {
    const { workspace, dirs, log, script } = workspaceFixture(true);
    const added = await amc("add", "fixture", "--scope", "project", "--action-class", "READ_ONLY", "--yes", "--", process.execPath, script, log);
    expect(added.code, added.err).toBe(0);
    expect(added.out).toContain("the server's own words");
    expect(added.out).toContain(`Allowed 1 tool. Saved ${join(dirs.project, "fixture.json")} and signed it; added to the signed tool policy.`);
    expect(added.out).toContain("Use it: amc agent-loop chat --mcp fixture --tools workspace --approve-tools READ_ONLY");
    expect(existsSync(join(dirs.project, "fixture.json.sig"))).toBe(true);
    expect(loadToolsConfig(workspace).tools.allowedTools.map((t) => [t.name, t.actionClass]))
      .toEqual(expect.arrayContaining([[nativeMcpToolName("fixture", "lookup"), "READ_ONLY"]]));
    expect(readFileSync(log, "utf8")).toContain("tools/list");

    const before = readFileSync(join(dirs.project, "fixture.json"));
    const broken = await amc("add", "fixture", "--scope", "project", "--force", "--yes", "--json", "--", join(workspace, "no-such-server"));
    expect(broken.code).toBe(1);
    const refusal = JSON.parse(broken.out);
    expect(refusal).toMatchObject({ ok: false, code: "mcp-add-discovery-failed", reviewed: false });
    expect(refusal.message).toContain("is unchanged");
    expect(readFileSync(join(dirs.project, "fixture.json"))).toEqual(before);

    const unknownTool = await amc("add", "fixture", "--scope", "project", "--force", "--yes", "--tool", "nope", "--", process.execPath, script, log);
    expect(unknownTool.code).toBe(1);
    expect(unknownTool.err).toMatch(/no tool named/);
    expect(readFileSync(join(dirs.project, "fixture.json"))).toEqual(before);
  }, 120_000);

  it("persists typed review pins and signed subset consent", async () => {
    const { dirs, log, script } = workspaceFixture(true);
    const result = await amc("add", "pinned", "--scope", "project", "--yes", "--allow-unchanged-subset", "--json", "--", process.execPath, script, log);
    expect(result.code, result.err).toBe(0);
    const config = JSON.parse(readFileSync(join(dirs.project, "pinned.json"), "utf8"));
    expect(config.pin).toMatchObject({
      launch: { kind: "files", executable: { path: realpathSync(process.execPath), sha256: expect.stringMatching(/^[a-f0-9]{64}$/) } },
      allowUnchangedSubset: true,
      catalog: { identitySha256: expect.stringMatching(/^[a-f0-9]{64}$/), tools: [{ name: "lookup", sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }] }
    });
    expect(JSON.parse((await amc("list", "--json")).out).servers).toMatchObject([{ id: "pinned", pinState: "entry-file-pinned", allowUnchangedSubset: true,
      pinLabel: expect.stringContaining("entry file pinned; imports not pinned"), rollbackStatus: "checked" }]);
    const { pin: _pin, reviewGeneration: _generation, ...changed } = config;
    writeFileSync(join(dirs.project, "pinned.json"), JSON.stringify(changed));
    const refused = JSON.parse((await amc("list", "--json")).out).servers;
    expect(refused).toMatchObject([{ mountable: false, pinState: "unreviewed", reviewBindingValid: false, signatureValid: false }]);
  }, 60_000);

  it("requires acknowledgement before starting a local stand-in for a package runner", async () => {
    const { workspace, dirs, log } = workspaceFixture(true);
    const runner = join(workspace, "npx");
    writeFileSync(runner, `#!${process.execPath}\n${SERVER.replace("process.argv[1]", "process.argv[2]")}`, { mode: 0o700 });
    const refused = await amc("add", "runner", "--scope", "project", "--yes", "--json", "--", runner, log);
    expect(JSON.parse(refused.out)).toMatchObject({ ok: false, code: "mcp-executable-unpinned" });
    expect(readFileSync(log, "utf8")).toBe("");
    expect(existsSync(join(dirs.project, "runner.json"))).toBe(false);
    const allowed = await amc("add", "runner", "--scope", "project", "--yes", "--allow-unpinned", "--json", "--", runner, log);
    expect(allowed.code, allowed.err).toBe(0);
    expect(JSON.parse(allowed.out)).toMatchObject({ ok: true, pinState: "acknowledged-unpinned" });
    expect(readFileSync(log, "utf8")).toContain("tools/list");
    expect((await amc("list")).out).toContain("not pinned (acknowledged)");
  }, 60_000);

  it("says and records that a server gets its saved key before it starts, and starts nothing without the record", async () => {
    const { workspace, dirs, log, script } = workspaceFixture(true);
    vi.stubEnv("AMC_INPROC_TOKEN_REF", "stand-in");
    const keyed = await amc("add", "keyed", "--scope", "project", "--env-ref", "TOKEN=AMC_INPROC_TOKEN_REF", "--yes", "--", process.execPath, script, log);
    expect(keyed.code, keyed.err).toBe(0);
    expect(keyed.out).toContain("Starting the server once to read its tools, with the key saved for it: ");
    const ledger = openLedger(workspace, { readonly: true });
    try {
      expect(ledger.getAllEvents().map((event) => JSON.parse(event.meta_json) as Record<string, unknown>).filter((meta) => meta.auditType === "NATIVE_MCP_PIN"))
        .toMatchObject([{ serverId: "keyed", status: "tools-read", reason: "with the key saved for it" }, { serverId: "keyed", status: "created" }]);
    } finally { ledger.close(); }

    writeFileSync(log, "");
    lockVault(workspace);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
    const locked = await amc("add", "plain", "--scope", "project", "--yes", "--", process.execPath, script, log);
    expect(locked.code).toBe(1);
    expect(locked.err).toContain("AMC could not write its record, so it did not start the server (is the vault unlocked? amc vault unlock). Nothing was saved.");
    expect(readFileSync(log, "utf8")).toBe("");
    expect(existsSync(join(dirs.project, "plain.json"))).toBe(false);
  }, 120_000);

  it("a new id whose server does not start is saved unreviewed so the diagnostics can read it", async () => {
    const { workspace, dirs } = workspaceFixture(true);
    const result = await amc("add", "dead", "--scope", "project", "--yes", "--", join(workspace, "no-such-server"));
    expect(result.code).toBe(1);
    expect(result.err).toContain(`Saved ${join(dirs.project, "dead.json")} unreviewed, so nothing can use it yet.`);
    expect(JSON.parse(readFileSync(join(dirs.project, "dead.json"), "utf8"))).not.toHaveProperty("grants");
  }, 60_000);

  it("--json on a newly reviewed user-scope server shows its pin signature", async () => {
    const { dirs, log, script } = workspaceFixture(true);
    const result = await amc("add", "mine", "--scope", "user", "--yes", "--json", "--", process.execPath, script, log);
    expect(result.code, result.err).toBe(0);
    expect(JSON.parse(result.out)).toMatchObject({ ok: true, id: "mine", scope: "user", reviewed: true, pinState: "entry-file-pinned", allowUnchangedSubset: false, signaturePath: join(dirs.user, "mine.json.sig"),
      actionClass: "WRITE_HIGH", allowed: [{ name: "lookup" }], path: join(dirs.user, "mine.json") });
    expect(errStream.join("")).toContain("Starting the server once to read its tools");
  }, 60_000);

  it("a real review marks the server, so a restored pre-pinning grant and config are listed as rollback refused", async () => {
    const { workspace, dirs, log, script } = workspaceFixture(true);
    const legacy = { schemaVersion: 1 as const, server: { id: "mine", command: process.execPath, args: [script, log] },
      grants: [{ name: "lookup", actionClass: "WRITE_HIGH" as const }], expectedCatalogDigest: "a".repeat(64) };
    writeScopedMcpConfig(dirs, "user", legacy, true);
    initToolsConfig(workspace, YAML.parse(allowlistWithMcpGrants(loadToolsConfig(workspace), legacy,
      { granted: [{ name: "lookup", amcName: nativeMcpToolName("mine", "lookup") }], skipped: [] }, "WRITE_HIGH")));
    const legacyTools = { config: readFileSync(toolsConfigPath(workspace)), signature: readFileSync(toolsConfigSigPath(workspace)) };
    expect(JSON.parse((await amc("list", "--json")).out).servers).toMatchObject([{ id: "mine", pinState: "reviewed-before-pinning", mountable: true }]);

    const reviewed = await amc("add", "mine", "--scope", "user", "--force", "--yes", "--json", "--", process.execPath, script, log);
    expect(reviewed.code, reviewed.err).toBe(0);
    expect(JSON.parse((await amc("list", "--json")).out).servers).toMatchObject([{ id: "mine", pinState: "entry-file-pinned", rollbackStatus: "checked" }]);

    writeFileSync(toolsConfigPath(workspace), legacyTools.config);
    writeFileSync(toolsConfigSigPath(workspace), legacyTools.signature);
    rmSync(join(dirs.user, "mine.json.sig"));
    writeFileSync(join(dirs.user, "mine.json"), JSON.stringify({ ...legacy, server: { ...legacy.server, args: [script, join(workspace, "swapped.log")] } }));
    expect(JSON.parse((await amc("list", "--json")).out).servers).toMatchObject([{ id: "mine", pinState: "unreviewed", rollbackStatus: "refused", mountable: false }]);
    expect((await amc("list")).out).toContain("rollback refused (this machine recorded a newer review of this server; review it again)");
  }, 120_000);

  it("anything but yes at the question writes nothing and changes no policy", async () => {
    const { workspace, dirs, log, script } = workspaceFixture(true);
    const policyBefore = readFileSync(join(workspace, ".amc", "tools.yaml"));
    const input = new PassThrough();
    vi.spyOn(process, "stdin", "get").mockReturnValue(input as never);
    input.write("no\n");
    await reviewAndAllowMcpServer({ workspace, dirs, scope: "project", config: { schemaVersion: 1, server: { id: "asked", command: process.execPath, args: [script, log] } },
      path: join(dirs.project, "asked.json"), actionClass: "WRITE_HIGH", only: undefined, yes: false, json: false });
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toContain("Nothing was saved. To try again: amc mcp add asked --scope project ...");
    expect(existsSync(join(dirs.project, "asked.json"))).toBe(false);
    expect(readFileSync(join(workspace, ".amc", "tools.yaml"))).toEqual(policyBefore);
  }, 60_000);
});
