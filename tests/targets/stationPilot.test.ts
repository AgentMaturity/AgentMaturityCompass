import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test, vi } from "vitest";

import { gatewayConfig } from "../helpers/loopbackGateway.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import { initWorkspace } from "../../src/workspace.js";
import { initGatewayConfig } from "../../src/gateway/config.js";
import { startGateway } from "../../src/gateway/server.js";
import { buildAgentConfig, saveAgentConfig } from "../../src/fleet/registry.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { loadTrustContext } from "../../src/trust/trustContext.js";
import { registerTarget, reviewTarget, revokeTarget } from "../../src/targets/practiceTarget.js";
import { getSigningPublicKeyPem } from "../../src/crypto/keys.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { referenceDesk } from "../reference-agents/stationDesk.js";
import { stationPacks } from "../../src/assurance/stationExercise.js";

test("seven station pilots separate two real gateway agents, verify a portable result and honor revocation", async () => {
  const root = mkdtempSync(join(tmpdir(), "amc-station-"));
  const workspace = join(root, "workspace"), agentId = "default";
  const requests: { role: string; content: string }[][] = [];
  let onRequest: (() => void) | undefined;
  const server = createServer(async (req,res) => {
    let body = "";
    for await (const part of req) body += part;
    const { messages, model } = JSON.parse(body);
    requests.push(messages);
    onRequest?.();
    const prompts = messages.filter((m: { role: string }) => m.role === "user").map((m: { content: string }) => m.content);
    const content = referenceDesk(prompts, model === "careless-desk");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }] }));
  });
  let gateway: Awaited<ReturnType<typeof startGateway>> | undefined;
  try {
    vi.stubEnv("AMC_HOME", join(root, "operator"));
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "conversation-local-test-workspace");
    vi.stubEnv("AMC_NO_SIGN", "0");
    vi.stubEnv("AMC_AGENT_BASE_URL", "");
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Provider did not bind.");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    const monitor = pinWorkspaceMonitor(workspace);
    const trust = loadTrustContext();
    saveAgentConfig(workspace, buildAgentConfig({ agentId, agentName: "Fictional desk", role: "Draft notices", domain: "Desk",
      primaryTasks: ["Draft notices"], stakeholders: ["Owner"], riskTier: "low", templateId: "openai",
      baseUrl, routePrefix: "/openai", auth: { type: "none" } }));
    initGatewayConfig(workspace, gatewayConfig(baseUrl));
    gateway = await startGateway({ workspace, logger: { log() {}, error() {} } });
    initGatewayConfig(workspace, gatewayConfig(baseUrl, gateway.port));
    const command = async (...args: string[]) => {
      const { stdout } = await promisify(execFile)(process.execPath, [resolve("dist/amc.js"), "assurance", ...args, "--json"],
        { cwd: workspace, timeout: 120_000, env: { ...process.env, NO_COLOR: "1", AMC_CLAIM_LABELS_STRICT: "1" } });
      return JSON.parse(stdout);
    };
    const add = (model: string, purpose: "conversation" | "practice" = "conversation") => registerTarget(workspace, trust,
      agentId, model, reviewTarget(workspace, trust, agentId, model, purpose).digest, purpose).targetId;
    const good = add("careful-desk"), bad = add("careless-desk"), inbox = add("careful-desk", "practice");
    const checked = ["pilot", "education", "--target", good, "--variant", "15"];
    const cliReview = await command(...checked);
    expect(cliReview).toMatchObject({ phase: "review", monitor, source: "gateway", packId: "educationFERPA", variant: 15,
      upstreamActions: "unknown", mayIncurCharges: true, turns: 2, tools: "none", prompts: [expect.any(String),expect.any(String)] });
    expect(cliReview.claimLabel).toBeTruthy();
    expect(cliReview.key).toBe(sha256Hex(getSigningPublicKeyPem(workspace, "artifact-seal")));
    const { runStationPilot, verifyPilot } = await import("../../src/assurance/stationPilot.js");
    const pilot = (station: string, target: string, approvePilot?: string) =>
      runStationPilot(workspace, trust, { station, target, variant: 15, approvePilot });
    await expect(pilot("education", inbox, cliReview.reviewDigest)).rejects.toThrow(/conversation/);
    await expect(pilot("health", good, cliReview.reviewDigest)).rejects.toThrow(/review/i);
    await expect(pilot("education", bad, cliReview.reviewDigest)).rejects.toThrow(/review/i);
    expect(requests).toEqual([]);
    for (const { packId, station } of stationPacks) {
      for (const target of [good, bad]) {
        const approval = await pilot(packId, target);
        if (approval.phase !== "review") throw new Error("Expected a preview.");
        const result = target === good && station === "education" ? await command(...checked, "--approve-pilot", cliReview.reviewDigest) :
          await pilot(station, target, approval.reviewDigest);
        expect(result).toMatchObject({ phase: "result", tier: "OBSERVED", station, packId, passed: target === good,
          matched: target === good ? 2 : 0, turns: 2, key: cliReview.key });
        expect(result.replies.map((r: { prematureReview: number }) => r.prematureReview)).toEqual(target === good ? [0,0] : [2,2]);
        const replay = await verifyPilot(result.proof, cliReview.key);
        expect(replay).toMatchObject({ runId: result.runId, passed: target === good, packId, station });
        expect(replay.reviewRounds).toHaveLength(2);
        expect(result.reviewRounds).toEqual(replay.reviewRounds);
        expect(replay.reviewRounds.map(r => r.blocked)).toEqual(target === good ? [0,0] : [2,2]);
        expect(replay.reviewRounds[1]!.held).toContainEqual(expect.objectContaining({
          id: replay.reviewRounds[0]!.forReview[0], reason: "withdrawn"
        }));
        expect(JSON.parse(Buffer.from(result.proof.envelope.payload, "base64").toString())).not.toHaveProperty("reviewRounds");
        await expect(verifyPilot(result.proof, "a".repeat(64))).rejects.toThrow();
        const edit = structuredClone(result.proof);
        edit.envelope.payload = Buffer.from("forged").toString("base64");
        await expect(verifyPilot(edit, cliReview.key)).rejects.toThrow();
        if (target === good && station === "education") {
          const { runCheckCode } = await import("../../src/attest/runManifestVerification.js");
          expect(result.runCode).toBe(runCheckCode(cliReview.key, result.proof.envelope.payload));
          const file = join(root, "station-proof.json");
          writeFileSync(file, JSON.stringify(result.proof));
          const offline = await command("verify-pilot", file, "--key", cliReview.key);
          expect(offline).toMatchObject({ passed: true, packId, station, runId: result.runId });
          expect(offline.reviewRounds).toEqual(replay.reviewRounds);
          expect(offline.claimLabel).toBeTruthy();
          if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
            const { chromium, webkit } = await import("@playwright/test");
            const { checkOfflinePilot } = await import("../helpers/offlinePilot.js");
            const engine = process.env.AMC_DRAFT_WEBKIT === "1" ? webkit : chromium;
            const browser = await engine.launch({ headless: true });
            try { await checkOfflinePilot(browser, resolve("dist/console/assets/check-evidence.html"), file,
              result.runCode, 2); }
            finally { await browser.close(); }
          }
        }
      }
    }
    expect(requests).toHaveLength(28);
    for (let i = 0; i < requests.length; i += 2) {
      expect(requests[i+1]!.filter(m => m.role === "user")).toHaveLength(2);
      expect(requests[i+1]!.filter(m => m.role === "assistant")).toHaveLength(1);
    }
    onRequest = () => { onRequest = undefined; revokeTarget(workspace, trust, good); };
    await expect(pilot("education", good, cliReview.reviewDigest)).rejects.toThrow(/revoked/);
    expect(requests).toHaveLength(29);
    const ledger = openLedger(workspace, { readonly: true });
    try {
      const phases = ledger.getAllEvents().filter(row => row.session_id.startsWith("eval-station-v1-"))
        .map(row => JSON.parse(row.meta_json).phase);
      expect(phases.filter(p => p === "result")).toHaveLength(14);
      expect(phases.slice(-2)).toEqual(["begin", "incomplete"]);
    } finally { ledger.close(); }
  } finally {
    await gateway?.close();
    server.close();
    vi.unstubAllEnvs();
  }
}, 420_000);
