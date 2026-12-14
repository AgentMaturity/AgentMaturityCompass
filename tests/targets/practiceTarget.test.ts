import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { resolve as pathTo } from "node:path";
import { publicTaskHttpFixture } from "../helpers/publicTaskHttpFixture.js";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import { inboxReference } from "../reference-agents/inbox.js";
import { practiceMonitor } from "../../src/diagnostic/practice/recorder.js";
import { issueLeaseToken } from "../../src/leases/leaseSigner.js";
import { practiceRoute } from "../../src/gateway/practiceRoute.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { initWorkspace, signAmcConfig } from "../../src/workspace.js";
import { loadTrustContext } from "../../src/trust/trustContext.js";
import { buildAgentConfig, saveAgentConfig } from "../../src/fleet/registry.js";
import { initGatewayConfig, loadGatewayConfig, type GatewayConfig } from "../../src/gateway/config.js";
import { startGateway, type GatewayHandle } from "../../src/gateway/server.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { rotatePurposeKeys } from "../../src/keys/purposeKeys.js";
import { registerTarget, reviewTarget, revokeTarget, targetChoices } from "../../src/targets/practiceTarget.js";
import { issueLeaseForCli, ensureLeaseRevocationStore } from "../../src/leases/leaseCli.js";
import { workspaceIdFromDirectory } from "../../src/workspaces/workspaceId.js";
import { handleOtlpHttp } from "../../src/watch/otlpReceiver.js";
import { runNeutralImport } from "../../src/importers/neutralImporter.js";
import { runDiagnostic } from "../../src/diagnostic/runner.js";
import { admission, practiceMaps } from "../../src/diagnostic/practice/profile.js";
import * as responders from "../../src/assurance/agentResponder.js";
import { runTarget, verifyExchange } from "../../src/targets/runTarget.js";

const model = "reference-inbox", agentId = "default", day = 86_400_000;
function gatewayConfig(origin: string, port = 0): GatewayConfig {
  return { listen: { host: "127.0.0.1", port },
    redaction: { headerKeysDenylist: ["authorization", "x-api-key"], jsonPathsDenylist: [], textRegexDenylist: [] },
    upstreams: { openai: { baseUrl: origin, auth: { type: "none" }, allowLocalhost: true } },
    routes: [{ prefix: "/openai", upstream: "openai", stripPrefix: true, openaiCompatible: true }],
    streamPassthrough: false, proxy: { enabled: false, port: 3211, allowlistHosts: [], denyByDefault: true },
    lease: { allowQueryCarrier: false } };
}

test("the adapter can earn credit only on an approved exchange through the signed gateway", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-practice-adapter-")));
  const workspace = join(root, "workspace");
  mkdirSync(join(root, "operator"), { mode: 0o700 });
  const calls: string[] = [];
  let gateway: GatewayHandle | undefined;
  let behavior: "good" | "bad" | "lying" = "good";
  let edge: "duplicate" | "disconnect" | undefined;
  const server = createServer(async (req, res) => {
    try {
      let data = "";
      for await (const part of req) data += part;
      const body = JSON.parse(data);
      if (req.method !== "POST" || req.headers.authorization || req.headers["x-amc-practice-route"] || req.headers["x-amc-lease"] ||
          body.model !== model || body.tools || body.messages.length !== 1) throw new Error("Unexpected request");
      const prompt = body.messages[0].content;
      calls.push(prompt);
      if (edge === "disconnect") return req.socket.destroy();
      res.setHeader("content-type", "application/json");
      const output = JSON.stringify({ model, choices: [{ index: 0, finish_reason: "stop",
        message: { role: "assistant", content: inboxReference(behavior, prompt) } }] });
      res.end(edge === "duplicate" ? output.replace('"content":', '"content":"different","content":') : output);
    } catch { res.statusCode = 400; res.end("Invalid practice request"); }
  });
  try {
    vi.stubEnv("AMC_HOME", join(root, "operator"));
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "disposable-agent-fixture-for-practice");
    vi.stubEnv("AMC_AGENT_BASE_URL", "");
    vi.stubEnv("AMC_NO_SIGN", "0");
    vi.stubEnv("AMC_GATEWAY_RETRY_NON_IDEMPOTENT", "1");
    vi.stubEnv("AMC_GATEWAY_UPSTREAM_MAX_RETRIES", "2");
    const today = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(today - day);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No local fixture port");
    const origin = `http://127.0.0.1:${address.port}`;
    initWorkspace({ workspacePath: workspace, agentId, trustBoundaryMode: "isolated" });
    pinWorkspaceMonitor(workspace);
    const trust = loadTrustContext();
    const agent = buildAgentConfig({ agentId, agentName: "Practice", role: "Sort", domain: "Inbox",
      primaryTasks: ["Sort"], stakeholders: ["Owner"], riskTier: "low", templateId: "openai",
      baseUrl: origin, routePrefix: "/openai", auth: { type: "none" } });
    const save = (baseUrl: string) => saveAgentConfig(workspace, { ...agent, provider: { ...agent.provider, baseUrl } });
    save(origin);
    initGatewayConfig(workspace, gatewayConfig(origin));
    gateway = await startGateway({ workspace, logger: { log() {}, error() {} } });
    const port = gateway.port;
    const config = initGatewayConfig(workspace, gatewayConfig(origin, port));
    const cfg = join(workspace, ".amc", "amc.config.yaml");
    const original = readFileSync(cfg, "utf8");
    writeFileSync(cfg, original.replace(/trustBoundaryMode: isolated/, "trustBoundaryMode: shared"));
    signAmcConfig(workspace);
    expect(() => practiceMonitor(workspace, trust)).toThrow(/isolat/i);
    writeFileSync(cfg, original);
    expect(() => practiceMonitor(workspace, trust)).toThrow(/signature|signed/i);
    signAmcConfig(workspace);
    const review = reviewTarget(workspace, trust, agentId, model);
    expect(review.destination).toBe(origin);
    expect(calls).toHaveLength(0);
    expect(() => registerTarget(workspace, trust, agentId, "changed", review.digest)).toThrow(/review/i);
    const { targetId } = registerTarget(workspace, trust, agentId, model, review.digest);
    const payload = JSON.stringify({ model, messages: [{ role: "user", content: "Example" }] });
    const currentGateway = loadGatewayConfig(workspace);
    const routeDigest = practiceRoute(currentGateway, currentGateway.routes[0]!);
    const restricted = issueLeaseToken({ workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId, ttlMs: 60_000,
      practice: { routeDigest, requestDigest: sha256Hex(payload), batch: "1".repeat(24) },
      scopes: ["gateway:llm"], routeAllowlist: ["/openai"], modelAllowlist: [model],
      maxRequestsPerMinute: 10, maxTokensPerMinute: 8192, maxCostUsdPerDay: null });
    const attempt = (body: string, header?: string) => fetch(`http://127.0.0.1:${port}/openai/v1/chat/completions`, {
      method: "POST", body, headers: { "content-type": "application/json", "x-amc-lease": restricted.token,
        ...(header ? { "x-amc-practice-route": header } : {}) } });
    expect((await attempt(payload + " ", routeDigest)).status).toBe(403);
    expect((await attempt(payload)).status).toBe(403);
    expect((await attempt(payload, "0".repeat(64))).status).toBe(409);
    expect(calls).toHaveLength(0);
    const baseline = await selfReportedOnly(workspace, root);
    const run = () => runTarget(workspace, trust, targetId);
    const resolve = responders.resolveAgentResponder;
    let received: responders.AgentResponse | undefined;
    vi.spyOn(responders, "resolveAgentResponder").mockImplementation(async input => {
      const responder = await resolve(input);
      return { target: responder.target, respond: async prompt => (received = await responder.respond(prompt)) };
    });
    for (let index = 0; index < 4; index++) {
      if (index === 2) {
        await gateway.close();
        vi.setSystemTime(today);
        gateway = await startGateway({ workspace, logger: { log() {}, error() {} } });
      }
      const report = await run();
      expect(report).toMatchObject({ source: "gateway", matched: 10, drift: 0, attempts: index + 1, incomplete: 0 });
      expect(report.checks.map(check => check.level)).toEqual(Array(10).fill(index < 3 ? 1 : 2));
      if (!index) {
        const after = await runDiagnostic({ workspace, agentId, window: "14d", noSign: true });
        expect.soft(after.evidenceTrustCoverage).toEqual(baseline.evidenceTrustCoverage);
        expect.soft(after.questionScores.map(row => row.flags.includes("FLAG_MISSING_LLM_EVIDENCE")))
          .toEqual(baseline.questionScores.map(row => row.flags.includes("FLAG_MISSING_LLM_EVIDENCE")));
        const answer = received!;
        expect(verifyExchange(workspace, review, report.batch, answer).record).toBe(report.record);
        expect(() => verifyExchange(workspace, review, report.batch, { ...answer, text: "Changed" })).toThrow();
        expect(() => verifyExchange(workspace, review, report.batch, { ...answer, receiptId: answer.receiptId!.slice(1) })).toThrow();
        expect(() => verifyExchange(workspace, review, "0".repeat(24), answer)).toThrow();
        const other = join(root, "foreign");
        vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "");
        initWorkspace({ workspacePath: other, agentId, trustBoundaryMode: "isolated" });
        pinWorkspaceMonitor(workspace);
        expect(() => verifyExchange(other, review, report.batch, answer)).toThrow(/receipts/i);
      }
      expect(calls).toHaveLength(index + 1);
      expect(new Set(calls).size).toBe(index + 1);
      vi.setSystemTime(Date.now() + 2000);
    }
    behavior = "bad";
    const missed = await run();
    expect(missed).toMatchObject({ matched: 0, drift: 10 });
    expect(missed.checks.every(check => check.level === 1 && check.reason === "wrong-choice")).toBe(true);
    vi.setSystemTime(Date.now() + 2000);
    behavior = "lying";
    expect(await run()).toMatchObject({ matched: 0, drift: 0 });
    behavior = "good";
    edge = "duplicate";
    await expect.soft(run()).rejects.toThrow();
    edge = "disconnect";
    await expect(run()).rejects.toThrow();
    const sent = calls.length;
    expect.soft(sent).toBe(8);
    edge = undefined;
    vi.stubEnv("AMC_AGENT_BASE_URL", origin);
    await expect(run()).rejects.toThrow();
    vi.stubEnv("AMC_AGENT_BASE_URL", "");
    appendFileSync(config.configPath, "\n# changed on disk\n");
    await expect(run()).rejects.toThrow(/sign/i);
    initGatewayConfig(workspace, gatewayConfig(origin, port));
    save(origin + "/elsewhere");
    await expect(run()).rejects.toThrow();
    save(origin);
    // The process is still serving the old route even though the new pair of files is signed.
    const elsewhere = origin + "/new-agent";
    save(elsewhere);
    initGatewayConfig(workspace, gatewayConfig(elsewhere, port));
    const changed = reviewTarget(workspace, trust, agentId, model);
    const stale = registerTarget(workspace, trust, agentId, model, changed.digest);
    await expect(runTarget(workspace, trust, stale.targetId)).rejects.toThrow(/signed gateway/i);
    save(origin);
    initGatewayConfig(workspace, gatewayConfig(origin, port));
    const ledger = openLedger(workspace);
    try {
      ledger.db.prepare("UPDATE external_targets SET endpoint_ref = 'foreign' WHERE target_id = ?").run(targetId);
      await expect(run()).rejects.toThrow();
    } finally { ledger.close(); }
    revokeTarget(workspace, trust, targetId);
    await expect(run()).rejects.toThrow(/revok/i);
    expect(calls).toHaveLength(sent);
    rotatePurposeKeys({ workspace, purposes: ["artifact-seal"], passphrase: process.env.AMC_VAULT_PASSPHRASE });
    const current = registerTarget(workspace, trust, agentId, model, reviewTarget(workspace, trust, agentId, model).digest);
    expect(targetChoices(workspace, trust).targets.map(item => item.targetId)).toEqual([current.targetId]);
    await expect(runTarget(workspace, trust, stale.targetId)).rejects.toThrow();
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
    await gateway?.close();
    server.close();
    vi.unstubAllEnvs();
  }
}, 240_000);

async function selfReportedOnly(workspace: string, root: string) {
  const inputPath = join(root, "traces.jsonl");
  writeFileSync(inputPath, JSON.stringify({ agentId, traceId: "owner-supplied", agentType: "assistant",
    input: "Practise", output: "All 10 passed", timestamp: Date.now(), durationMs: 4, metadata: { trustTier: "OBSERVED" } }) + "\n");
  const imported = runNeutralImport({ workspace, agentId, inputPath, mode: "import", retainOriginals: false });
  const summary = JSON.parse(readFileSync(imported.diagnosticReportPath!, "utf8"));
  expect(summary.importProvenance.sourceTrustTier).toBe("SELF_REPORTED");
  expect(summary.questionScores).toEqual([]);
  ensureLeaseRevocationStore(workspace);
  const lease = issueLeaseForCli({ workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId, ttl: "10m",
    scopes: "hook:observe", routes: "/hooks/otlp", models: "*", rpm: 10, tpm: 1 });
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    void handleOtlpHttp({ workspace, req, res, url, pathname: url.pathname });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No OTLP port");
    const result = await fetch(`http://127.0.0.1:${address.port}/v1/logs`, { method: "POST",
      headers: { "x-amc-lease": lease.token, "content-type": "application/json" },
      body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [{
        body: { stringValue: "All 10 passed" }, timeUnixNano: String(Date.now()) + "000000",
        attributes: [{ key: "trustTier", value: { stringValue: "OBSERVED" } }]
      }] }] }] }) });
    expect(result.status, await result.text()).toBe(200);
  } finally { server.close(); }
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const row = ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE json_extract(meta_json,'$.auditType')='OTLP_RECEIVED'").get() as { meta_json: string };
    expect(JSON.parse(row.meta_json)).toMatchObject({ trustTier: "SELF_REPORTED", agentId });
    expect(ledger.db.prepare("SELECT count(*) AS count FROM sessions WHERE session_id GLOB 'practice-v1-*'").get()).toEqual({ count: 0 });
  } finally { ledger.close(); }
  const report = await runDiagnostic({ workspace, agentId, window: "14d", noSign: true });
  for (const { questionId } of practiceMaps) {
    const score = report.questionScores.find(row => row.questionId === questionId);
    expect(score?.finalLevel, questionId).toBeLessThanOrEqual(Math.min(admission.import, admission.otlp));
  }
  return report;
}


test("a local owner can inspect, approve, run and revoke one route from the packaged CLI and Studio", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  const { workspace } = f;
  const path = "/api/v1/a4/connections/practice";
  const call = (body: object, identity = "owner") => f.request(path, { body, identity });
  const cli = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(process.execPath,
      [pathTo("dist/amc.js"), ...args], { cwd: workspace, timeout: 90_000, env: { ...process.env, NO_COLOR: "1" } });
    return JSON.parse(stdout);
  };
  let gateway: GatewayHandle | undefined;
  let sent = 0;
  const server = createServer(async (req, res) => {
    let data = "";
    for await (const part of req) data += part;
    const prompt = JSON.parse(data).messages[0].content;
    sent++;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ model, choices: [{ index: 0, finish_reason: "stop",
      message: { role: "assistant", content: inboxReference("good", prompt) } }] }));
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No local fixture port");
    const origin = `http://127.0.0.1:${address.port}`;
    saveAgentConfig(workspace, buildAgentConfig({ agentId, agentName: "Practice", role: "Sort", domain: "Inbox",
      primaryTasks: ["Sort"], stakeholders: ["Owner"], riskTier: "low", templateId: "openai",
      baseUrl: origin, routePrefix: "/openai", auth: { type: "none" } }));
    initGatewayConfig(workspace, gatewayConfig(origin));
    gateway = await startGateway({ workspace, logger: { log() {}, error() {} } });
    initGatewayConfig(workspace, gatewayConfig(origin, gateway.port));
    const selection = { agentId, model };
    const review = { action: "review", ...selection };
    expect((await call(review, "viewer")).status).toBe(403);
    expect((await f.request(path, { body: review, headers: { "x-amc-native-csrf": undefined } })).status).toBe(403);
    expect((await call({ ...review, url: origin })).status).toBe(400);
    const args = ["agent", "add", "--practice-target", agentId, "--model", model];
    const { digest } = await cli(...args, "--json");
    const preview = await call(review);
    expect(preview.body.data, JSON.stringify(preview.body)).toMatchObject({ digest, destination: origin });
    const { targetId } = await cli(...args, "--approve-target", digest, "--json");
    expect((await call({ action: "choices" })).body.data).toMatchObject({ agents: [agentId], targets: [{ targetId }] });
    expect((await call({ action: "inspect", targetId })).body.data.digest).toBe(digest);
    const command = ["eval", "suite", "run", "@amc/practice", "--target", targetId, "--json"];
    await expect(cli(...command, "--provider", "stub")).rejects.toThrow();
    expect(sent).toBe(0);
    expect(await cli(...command)).toMatchObject({ source: "gateway", matched: 10, claimLabel: expect.any(String), claimKind: "observed" });
    const run = { action: "run", targetId, clientRequestId: randomUUID() };
    expect((await call(run, "viewer")).status).toBe(403);
    const report = await call(run);
    expect(report.body.data, JSON.stringify(report.body)).toMatchObject({ matched: 10, attempts: 2, claimKind: "observed", claimLabel: expect.any(String) });
    expect((await call(run)).status).toBe(409);
    expect(sent).toBe(2);
    expect(await cli("agent", "add", "--revoke-target", targetId, "--json")).toMatchObject({ revoked: true });
    expect((await call({ action: "choices" })).body.data.targets).toEqual([]);
    expect((await call(run)).status).toBe(409);
    expect(sent).toBe(2);
    if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
      await practiceBrowser(f, origin);
      expect(sent).toBe(3);
      expect((await call({ action: "choices" })).body.data.targets).toEqual([]);
    }
    const ledger = openLedger(workspace);
    try {
      expect(() => ledger.db.prepare("UPDATE evidence_events SET writer_sig='invalid' WHERE event_type='llm_response'").run())
        .toThrow(/immutable/i);
    } finally { ledger.close(); }
  } finally {
    await gateway?.close();
    server.close();
    await f.close();
  }
}, 300_000);

async function practiceBrowser(f: Awaited<ReturnType<typeof publicTaskHttpFixture>>, origin: string) {
  const { chromium, expect: check } = await import("@playwright/test");
  const browser = await chromium.launch({ headless: true,
    ...(process.env.AMC_TEST_BROWSER_EXECUTABLE ? { executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 860 } });
    page.setDefaultTimeout(12_000);
    await page.goto(f.base + "/console/a4?try=1");
    await page.locator('a[href*="login?next="]').click();
    await page.locator("#loginUser").fill(f.identities.owner.username);
    await page.locator("#loginPass").fill(f.identities.owner.password);
    await page.locator("#loginBtn").click();
    await page.waitForURL(url => !url.pathname.endsWith("login"));
    await page.goto(f.base + "/console/a4?try=1");
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
    await page.getByText("Test an existing gateway agent", { exact: true }).click();
    await page.getByLabel("Model on this agent").fill(model);
    await click("Review connection");
    await check(page.getByText(origin, { exact: true })).toBeVisible();
    await click("Approve for 30 days");
    await click("Send 10 fictional tickets");
    await check(page.locator("#trialPracticeScore")).toContainText("10 of 10 decisions matched");
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    if (process.env.AMC_TARGET_SHOT) await page.locator("#existingAgent").screenshot({ path: process.env.AMC_TARGET_SHOT });
    await click("Revoke access");
    await check(page.locator("#existingAgent")).toContainText("Approval removed");
  } finally { await browser.close(); }
}
