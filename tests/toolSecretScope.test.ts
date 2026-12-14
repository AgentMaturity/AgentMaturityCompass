import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { expect, test } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { openLedger } from "../src/ledger/ledger.js";
import { signToolsConfig, toolsConfigPath } from "../src/toolhub/toolhubValidators.js";
import { ToolPipeline } from "../src/tools/toolPipeline.js";
import { ToolRegistry } from "../src/tools/toolRegistry.js";
import { searxngSearchProvider } from "../src/tools/builtin/webSearchProviders.js";
import { webSearchTool } from "../src/tools/builtin/webSearchTool.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

async function service(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>(ok => server.listen(0, "127.0.0.1", ok));
  return { origin: "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    stop: () => new Promise<void>(ok => server.close(() => ok())) };
}

test("a search token goes to one authorized service only after a non-secret ledger record", async () => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-bound-tool-")));
  const token = randomBytes(30).toString("base64url");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  trustFolderForTest(workspace);
  const ledger = openLedger(workspace);
  const sessionId = "scope-check";
  ledger.startSession({ sessionId, runtime: "amc", binaryPath: "test", binarySha256: "test" });
  const audit = () => ledger.getEventsBetween(0, Date.now() + 1000).filter(e => e.meta_json.includes("TOOL_SECRET_USE"));
  let otherHits = 0, hits = 0, matches = 0, recorded = 0;
  const other = await service((_req, res) => { otherHits++; res.end(); });
  const main = await service((req, res) => {
    hits++;
    if (req.headers.authorization === "Bearer " + token) matches++;
    if (audit().length === hits) recorded++;
    const query = new URL(req.url ?? "/", "http://localhost").searchParams.get("q");
    if (query === "move") { res.writeHead(302, { location: other.origin + "/search" }).end(); return; }
    res.end(JSON.stringify({ results: [{ title: "Record", url: "https://example.org", content: query === "echo" ? token : "No issue" }] }));
  });
  const command = (args: string[] = []) => spawnSync(process.execPath,
    [resolve("dist/cli.js"), "credentials", "bind-search", "OFFICE_SEARCH", "--agent", "default", "--origin", main.origin, "--json", ...args],
    { cwd: workspace, input: token + "\n", timeout: 30000, encoding: "utf8", env: { PATH: process.env.PATH, HOME: workspace,
      AMC_HOME: join(workspace, "operator"), AMC_VAULT_PASSPHRASE: process.env.AMC_VAULT_PASSPHRASE } });
  try {
    const installed = command();
    expect((installed.stdout + installed.stderr).includes(token)).toBe(false);
    expect(installed.status, installed.stderr).toBe(0);
    const tools = YAML.parse(readFileSync(toolsConfigPath(workspace), "utf8"));
    tools.tools.allowedTools.push({ name: "web_search", actionClass: "NETWORK_EXTERNAL",
      allow: { hostAllowlist: [main.origin, other.origin], searchCredential: "OFFICE_SEARCH" } });
    writeFileSync(toolsConfigPath(workspace), YAML.stringify(tools));
    signToolsConfig(workspace);
    const pipeline = (origin: string, allowAudit = true) => {
      const registry = new ToolRegistry();
      registry.define(webSearchTool({ provider: searxngSearchProvider(origin), record: (exec, detail) => {
        if (detail.auditType === "TOOL_SECRET_USE" && !allowAudit) throw new Error("audit unavailable");
        const meta = { ...detail, callId: exec.callId, agentId: exec.agentId, tool: exec.name };
        return ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "audit", payload: JSON.stringify(meta), meta, payloadExt: "json" });
      } }));
      return new ToolPipeline({ registry, workspace });
    };
    const run = (pipe: ToolPipeline, query = "hello", agentId = "default", simulate = false) =>
      pipe.execute({ name: "web_search", arguments: { query }, agentId, requestedMode: simulate ? "SIMULATE" : "EXECUTE" });
    const sender = pipeline(main.origin);
    expect((await run(sender, "hello", "default", true)).ok).toBe(true);
    await run(sender, "hello", "other");
    await run(pipeline(other.origin));
    await run(pipeline(main.origin, false));
    expect([otherHits, hits, audit().length]).toEqual([0, 0, 0]);
    const answer = await run(sender);
    expect(answer.ok, answer.output).toBe(true);
    expect(answer.output).toContain("No issue");
    const echoed = await run(sender, "echo");
    expect(JSON.stringify(echoed).includes(token)).toBe(false);
    expect((await run(sender, "move")).ok).toBe(false);
    expect([otherHits, hits, recorded, matches]).toEqual([0, 3, 3, 3]);
    const rows = audit();
    expect(rows).toHaveLength(3);
    expect(JSON.parse(rows[0]!.meta_json)).toMatchObject({ agentId: "default", tool: "web_search", origin: main.origin, method: "GET" });
    expect(JSON.stringify(ledger.getEventsBetween(0, Date.now() + 1000)).includes(token)).toBe(false);
    expect(command(["--revoke"]).status).toBe(0);
    expect((await run(sender)).ok).toBe(false);
    expect(hits).toBe(3);
    ledger.sealSession(sessionId);
  } finally { ledger.close(); await Promise.all([main.stop(), other.stop()]); }
}, 120000);
