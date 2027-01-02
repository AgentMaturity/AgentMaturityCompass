import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { expect, test } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { getVaultSecret, setVaultSecret, deleteVaultSecret } from "../src/vault/vault.js";
import { initActionPolicy, loadActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { runComposedTurn, type ComposedToolSession } from "../src/kernel/agentLoopRunner.js";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL, stubProviderRoute, stubProviderTransport } from "../src/agent/stubProvider.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { activateKillSwitch } from "../src/runtime/killSwitch.js";
import { agentToolset } from "../src/agent/agentToolset.js";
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
  initBudgets(workspace, "default");
  initApprovalPolicy(workspace);
  writeRuntimeFirewallPolicy({ workspace, mode: "block" });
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
      allow: { hostAllowlist: [main.origin, other.origin, "127.0.0.1"], searchCredential: "OFFICE_SEARCH" } });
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
    let withdrawn = false;
    const native = (interrupt = false, id = sessionId, writer?: () => ComposedToolSession) => {
      const provider = searxngSearchProvider(main.origin);
      return agentToolset({ workspace, agentId: "default", sessionId: id,
        ...(writer && { recorder: { recordProjectedEvidence: row => writer().recordProjectedEvidence(row) } }),
        webSearchProvider: { ...provider, async search(request) {
          if (interrupt) withdrawn = true;
          if (interrupt) await activateKillSwitch({ workspace, issuedBy: "fixture-owner",
            scope: { kind: "workspace", id: "workspace" }, mode: "stop_new_effects",
            reason: "Withdraw during search", incidentId: "inc-search" });
          return provider.search(request);
        } } });
    };
    const request = (n: number) => ({ callId: "search-" + n, toolName: "web_search", sessionId, turn: 1, step: n,
      rawArguments: JSON.stringify({ query: "fictional local record" }),
      dispatch: "native" as const, signal: new AbortController().signal, parentToken: null });
    const policy = native();
    try {
      const simulation = await policy.seam.execute(request(0));
      expect(simulation.content.toString()).toContain("SIMULATE");
      expect(hits).toBe(3);
    } finally { policy.close(); }
    // Only this test workspace can trade missing maturity evidence for a per-request human approval.
    const controls = loadActionPolicy(workspace);
    const network = controls.actions.find(r => r.actionClass === "NETWORK_EXTERNAL")!;
    Object.assign(network, { allowExecute: true, executeOnApproval: true, requireExecTicket: false });
    initActionPolicy(workspace, controls);
    const approved = async (id: string, interrupt = false) => {
      let writer: ComposedToolSession | undefined;
      const toolset = native(interrupt, id, () => writer!);
      const asked: string[] = [];
      const onRaised = (event: { approvalRequestId: string; toolName?: string | null }) => {
        asked.push(event.toolName ?? "?");
        setTimeout(() => {
          for (const userId of ["fixture-reviewer-1", "fixture-reviewer-2"]) {
            const vote = decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace, agentId: "default",
              approvalId: event.approvalRequestId, decision: "APPROVED", mode: "EXECUTE",
              reason: "Local search fixture", userId, username: userId, userRoles: ["OWNER"] });
            if (vote.approval.status !== "PENDING") break;
          }
        }, 50);
      };
      try {
        await runComposedTurn({ workspace, agentId: "default", sessionId: id,
          systemPrompt: "Local test", prompt: JSON.stringify({ tool: "web_search", arguments: { query: "fictional record" } }),
          route: { providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL, params: { max_tokens: 256, stream: true } },
          routes: [stubProviderRoute()], transport: stubProviderTransport(), tools: toolset.seam, bindToolSession: selected => { writer = selected; },
          credentials: { homeDir: join(workspace, "operator"), env: {}, watch: false, projectDir: null, workspace: null },
          approvalGate: { actionClass: "NETWORK_EXTERNAL", riskTier: "high", onRaised } });
        expect(asked).toEqual(["web_search"]);
      } finally { toolset.close(); }
    };
    await approved("approved-search");
    expect([hits, matches, recorded]).toEqual([4, 4, 4]);
    expect(JSON.parse(audit()[3]!.meta_json)).toMatchObject({
      authorizationId: expect.any(String), authorizationDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
    const slot = "tool/search/" + createHash("sha256").update(JSON.stringify(["default", "OFFICE_SEARCH"])).digest("hex");
    const current = getVaultSecret(workspace, slot);
    expect(Boolean(current)).toBe(true);
    expect(command(["--revoke"]).status).toBe(0);
    expect(() => setVaultSecret(workspace, slot, current!, current)).toThrow(/entry changed/i);
    expect((await run(sender)).ok).toBe(false);
    expect(hits).toBe(4);
    expect(command().status).toBe(0);
    expect(() => deleteVaultSecret(workspace, slot, null)).toThrow(/entry changed/i);
    await approved("interrupted-search", true);
    expect(withdrawn).toBe(true);
    expect([hits, audit().length]).toEqual([4, 4]);
    expect(JSON.stringify(ledger.getEventsBetween(0, Date.now() + 1000)).includes(token)).toBe(false);
    ledger.sealSession(sessionId);
  } finally { ledger.close(); await Promise.all([main.stop(), other.stop()]); }
}, 120000);
