import { gatewayConfig } from "./helpers/loopbackGateway.js";
import { once } from "node:events";
import YAML from "yaml";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import { encryptExistingLedger } from "../src/ledger/encryption/encryptMigration.js";
import { lockVault, unlockVault } from "../src/vault/vault.js";
import { closeLedgerDataKeys } from "../src/ledger/encryption/dataKeys.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { readerTrustFor } from "../src/claims/evidenceProvenance.js";
import { diagnosticEvidenceWindow } from "../src/diagnostic/evidenceWindow.js";
import { startBridgeServer } from "../src/bridge/bridgeServer.js";
import { initGatewayConfig } from "../src/gateway/config.js";
import { startGateway } from "../src/gateway/server.js";
import { issueLeaseToken } from "../src/leases/leaseSigner.js";
import { openLedger } from "../src/ledger/ledger.js";
import { initOutcomeContract } from "../src/outcomes/outcomeContractEngine.js";
import { runOutcomeReport } from "../src/outcomes/outcomeReport.js";
import { readObservedRows } from "../src/watch/observedTraffic.js";
import { initWorkspace } from "../src/workspace.js";
import { workspaceIdFromDirectory } from "../src/workspaces/workspaceId.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

test.each([false, true])("Bridge copies consume no lease requests and one Gateway reply counts once in Watch and Outcomes (protected %s)", async protectedLedger => {
  const root = mkdtempSync(join(tmpdir(), "amc-bridge-usage-"));
  const workspace = join(root, "workspace");
  const agentId = "default", model = "gpt-fixture-small";
  let calls = 0;
  const provider = createServer(async (req, res) => {
    for await (const _ of req) { /* drain */ }
    calls++;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "reply", model, choices: [{ index: 0, message: { role: "assistant", content: "Draft only" }, finish_reason: "stop" }],
      usage: { total_tokens: 43, prompt_tokens: 31, completion_tokens: 12, input_tokens: 31, output_tokens: 12 } }));
  });
  let gateway: Awaited<ReturnType<typeof startGateway>> | undefined;
  let bridge: Awaited<ReturnType<typeof startBridgeServer>> | undefined;
  try {
    vi.stubEnv("AMC_HOME", join(root, "home"));
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "local-bridge-usage-fixture");
    vi.stubEnv("AMC_NO_SIGN", "0");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    pinWorkspaceMonitor(workspace);
    initOutcomeContract(workspace, agentId);
    if (protectedLedger) {
      const policy = loadOpsPolicy(workspace);
      policy.opsPolicy.encryption.protectedLedger = true;
      writeFileSync(opsPolicyPath(workspace), YAML.stringify(policy));
      signOpsPolicy(workspace);
      await encryptExistingLedger(workspace);
    }
    provider.listen(0, "127.0.0.1");
    await once(provider, "listening");
    const address = provider.address();
    if (!address || typeof address === "string") throw new Error("Provider did not bind.");
    initGatewayConfig(workspace, gatewayConfig(`http://127.0.0.1:${address.port}`));
    gateway = await startGateway({ workspace, logger: { log() {}, error() {} } });
    bridge = await startBridgeServer({ workspace, host: "127.0.0.1", port: 0, gatewayBaseUrl: `http://127.0.0.1:${gateway.port}` });
    const entry = bridge.server.address();
    if (!entry || typeof entry === "string") throw new Error("Bridge did not bind.");
    const post = async (maxRequestsPerMinute: number, maxTokensPerMinute: number) => {
      const { token } = issueLeaseToken({ workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId, ttlMs: 600_000,
        scopes: ["gateway:llm"], routeAllowlist: ["/"], modelAllowlist: [model], maxRequestsPerMinute, maxTokensPerMinute, maxCostUsdPerDay: null });
      const response = await fetch(`http://127.0.0.1:${entry.port}/bridge/openai/v1/chat/completions`, {
        method: "POST", headers: { "content-type": "application/json", "x-amc-lease": token },
        body: JSON.stringify({ model, messages: [{ role: "user", content: "Check the fictional draft." }] }) });
      const body = await response.text();
      return { status: response.status, body };
    };
    const first = await post(1, 44);
    expect(first.status, first.body.slice(0, 300)).toBe(200);
    expect((await post(1, 44)).status).toBe(429);
    expect(calls).toBe(1);
    const ledger = openLedger(workspace);
    try {
      const observed = diagnosticEvidenceWindow({ ledger, workspace, agentId, reader: readerTrustFor(workspace),
        startTs: 0, endTs: Date.now(), signedEvidence: null, unsignedStore: false });
      expect(observed.events.filter(row => row.event_type === "llm_request")).toHaveLength(1);
      expect(observed.events.filter(row => row.event_type === "llm_response")).toHaveLength(1);
      expect(ledger.getAllEvents().filter(event => event.event_type === "llm_request")).toHaveLength(3);
      const success = () => ledger.appendOutcomeEvent({ agentId, workOrderId: null, category: "Functional", metricId: "workorder.completed",
        value: true, unit: null, trustTier: "SELF_REPORTED", source: "manual", meta: { fixture: true } });
      if (protectedLedger) expect(success).toThrow("protected ledger does not support outcome events");
      else success();
    } finally { ledger.close(); }
    const { rows } = readObservedRows(workspace, { agentId, sinceTs: 0, untilTs: Date.now() });
    expect(rows.filter(row => row.kind === "model-reply").map(row => row.tokens)).toEqual([43]);
    const { report } = runOutcomeReport({ workspace, agentId, window: "1d" });
    expect(report.metrics.find(item => item.metricId === "economic.cost_per_success")?.measuredValue).toBe(protectedLedger ? null : 43);
    expect((await post(10, 43)).status).toBe(429);
    expect((await post(10, 44)).status).toBe(200);
    expect(calls).toBe(2);
    if (protectedLedger) {
      closeLedgerDataKeys(workspace);
      vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
      lockVault(workspace);
      try {
        expect(() => readObservedRows(workspace, { agentId, sinceTs: 0, untilTs: Date.now() }))
          .toThrow(/KEY_PROVIDER_UNAVAILABLE/);
      } finally {
        vi.stubEnv("AMC_VAULT_PASSPHRASE", "local-bridge-usage-fixture");
        unlockVault(workspace, "local-bridge-usage-fixture");
      }
    }
  } finally {
    await bridge?.close();
    await gateway?.close();
    provider.close();
    closeLedgerDataKeys();
    vi.unstubAllEnvs();
  }
}, 120_000);
