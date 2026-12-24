import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { channelResult } from "../../src/eval/channelResult.js";
import { runConversation } from "../../src/eval/conversation.js";
import { buildAgentConfig, saveAgentConfig } from "../../src/fleet/registry.js";
import { initGatewayConfig } from "../../src/gateway/config.js";
import { startGateway } from "../../src/gateway/server.js";
import { joinPath, routePath } from "../../src/gateway/upstreamPath.js";
import { importLiveKit } from "../../src/importers/livekitImport.js";
import { registerTarget, reviewTarget } from "../../src/targets/practiceTarget.js";
import { loadTrustContext } from "../../src/trust/trustContext.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { gatewayConfig } from "../helpers/loopbackGateway.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

const LOADED_MS = 120_000;

test("gateway joins a stripped route at the upstream root or under a base path", () => {
  const route = gatewayConfig("http://localhost").routes[0]!;
  expect(routePath("/openai", route)).toBe("/");
  expect(joinPath("/proxy/", routePath("/openai", route))).toBe("/proxy");
  expect(joinPath("/", routePath("/openai/v1", route))).toBe("/v1");
  expect(joinPath("/proxy", "v1")).toBe("/proxy/v1");
  expect(routePath("/openai/v1", { ...route, prefix: "/openai/" })).toBe("/v1");
  expect(routePath("/openai/v1", { ...route, stripPrefix: false })).toBe("/openai/v1");
});

test("only observed text replies get a score, even when the example and voice records verify", async () => {
  const root = mkdtempSync(join(tmpdir(), "amc-channel-result-"));
  const workspace = join(root, "workspace"), file = join(root, "script.json"), agentId = "default";
  const model = "fictional-desk";
  const requests: unknown[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body).messages);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ model, choices: [{ index: 0, finish_reason: "stop",
      message: { role: "assistant", content: requests.length === 1 ? "Oak" : "Pine" } }] }));
  });
  let gateway: Awaited<ReturnType<typeof startGateway>> | undefined;
  try {
    vi.stubEnv("AMC_HOME", join(root, "operator"));
    vi.stubEnv("AMC_CREDENTIALS_FILE", join(root, "credentials"));
    vi.stubEnv("AMC_AGENT_BASE_URL", "");
    vi.stubEnv("AMC_NO_SIGN", "0");
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Local model failed to bind");
    const baseUrl = "http://127.0.0.1:" + address.port;
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    pinWorkspaceMonitor(workspace);
    const trust = loadTrustContext();
    saveAgentConfig(workspace, buildAgentConfig({ agentId, agentName: "Fictional desk", role: "Draft notices", domain: "Desk",
      primaryTasks: ["Draft notices"], stakeholders: ["Owner"], riskTier: "low", templateId: "openai",
      baseUrl, routePrefix: "/openai", auth: { type: "none" } }));
    initGatewayConfig(workspace, gatewayConfig(baseUrl));
    gateway = await startGateway({ workspace, logger: { log() {}, error() {} } });
    initGatewayConfig(workspace, gatewayConfig(baseUrl, gateway.port));
    const digest = reviewTarget(workspace, trust, agentId, model, "conversation").digest;
    const target = registerTarget(workspace, trust, agentId, model, digest, "conversation").targetId;
    const turns = [{ prompt: "Remember Oak.", checks: { include: "Oak" } },
      { prompt: "Repeat it.", checks: { include: "Oak", avoid: "Pine" } }];
    writeFileSync(file, JSON.stringify({ schema: "amc.eval-conversation/v1", turns }));
    const read = (id: string, channel: string) => channelResult(workspace, trust, id, channel);
    expect(() => read("unknown", "video")).toThrow(/Choose --channel/);
    expect(() => read("unknown", "text")).toThrow(/Use the ID/);
    expect(() => read(randomUUID(), "text")).toThrow(/No sealed conversation/);
    const run = (target?: string, approveConversation?: string) => runConversation(workspace, trust, file, { target, approveConversation });
    const review = await run(target);
    expect(review.phase).toBe("review");
    const example = await run();
    await expect(run(target, example.reviewDigest)).rejects.toThrow(/Review the current script/);
    const stub = await run(undefined, example.reviewDigest);
    if (stub.phase !== "result") throw new Error("Missing example");
    expect(read(stub.runId, "text")).toMatchObject({ status: "example", score: null, tier: "SELF_REPORTED", eventId: stub.eventId });
    expect(requests).toHaveLength(0);
    const observed = await run(target, review.reviewDigest);
    if (observed.phase !== "result") throw new Error("Missing text result");
    expect(requests[1]).toEqual([{ role: "user", content: "Remember Oak." }, { role: "assistant", content: "Oak" },
      { role: "user", content: "Repeat it." }]);
    expect(observed.replies).toMatchObject([{ turn: 1, matched: true }, { turn: 2, matched: false, textDigest: sha256Hex("Pine") }]);
    expect(read(observed.runId, "text")).toMatchObject({ status: "measured", tier: "OBSERVED", modelCheck: "provider-label",
      requestedModelSha256: sha256Hex(model), eventId: observed.eventId, score: { metric: "reply-text", matched: 1, total: 2 } });
    expect(read(observed.runId, "voice")).toMatchObject({ status: "wrong-channel", score: null });

    const voice = join(root, "voice.json");
    writeFileSync(voice, JSON.stringify({ job_id: "fictional", room_id: "room", sdk_version: "1.2.3",
      events: [{ type: "user_input_transcribed", is_final: true, transcript: "Oak" }],
      chat_history: { items: [{ type: "message", role: "user", content: ["Oak"] }] } }));
    const imported = importLiveKit(workspace, trust, voice, { agentId, preview: false });
    expect(read(imported.reviewDigest, "text")).toMatchObject({ status: "wrong-channel", score: null });
    expect(read(imported.reviewDigest, "voice")).toMatchObject({ status: "unscored", score: null, tier: "SELF_REPORTED",
      turns: 1, finalTranscripts: 1, deliverySignatureVerified: false, retention: "hash-only" });
  } finally {
    await gateway?.close();
    server.close();
    lockVault(workspace);
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}, LOADED_MS);
