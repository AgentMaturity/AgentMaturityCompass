import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { afterEach, expect, test, vi } from "vitest";
import { questionForSource } from "../../src/a4/packReviewQuestions.js";
import { trialPrice } from "../../src/a4/trialPrice.js";
import { buildAgentConfig, saveAgentConfig } from "../../src/fleet/registry.js";
import { initGatewayConfig } from "../../src/gateway/config.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { gatewayConfig } from "../helpers/loopbackGateway.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import { a4, a4Workspace, serviceFor } from "./a4Harness.js";

const LOADED_MS = 120_000;
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  cleanupGovernanceFixtures();
});

function connections() {
  const { workspace, owner, sessionId } = a4Workspace({ solo: true });
  const ledger = openLedger(workspace);
  try { ledger.sealSession(sessionId); } finally { ledger.close(); }
  pinWorkspaceMonitor(workspace);
  const post = (kind: string, body: object, local = true) =>
    a4(workspace, owner, "POST", "/api/v1/a4/connections/" + kind, body, { local });
  return { workspace, post };
}

test("watch commands are local and an altered channel preview cannot be applied or reused", async () => {
  const { workspace, post } = connections();
  const command = { action: "command", agentId: "default", provider: "codex", mode: "observe" };
  expect((await post("watch", command, false)).status).toBe(403);
  expect((await post("watch", command)).body.data?.command).toBe(
    "amc connect hooks install --provider codex --mode observe --agent default --workspace '" + workspace + "'");
  expect((await post("channels", command)).body.code).toBe("INPUT_INVALID");
  expect((await post("watch", { ...command, mode: "control" })).body.code).toBe("INPUT_INVALID");
  expect((await post("watch", { action: "preview", change: { op: "other" } })).body.code).toBe("INPUT_INVALID");
  const marker = randomUUID();
  const change = { op: "add", id: "desk", test: false, events: [],
    address: "https://desk-fiction.logic.azure.com/workflows/desk/triggers/manual/paths/invoke?sig=" + marker };
  const preview = await post("channels", { action: "preview", change });
  expect(preview.status, preview.body.code).toBe(200);
  expect(preview.body.data).toMatchObject({ id: "desk", test: false, routedEvents: [] });
  expect(JSON.stringify(preview.body).includes(marker)).toBe(false);
  const apply = { action: "apply", reviewId: preview.body.data!.reviewId, digest: preview.body.data!.digest };
  expect((await post("channels", { ...apply, digest: "0".repeat(64) })).body.code).toBe("REVIEW_CHANGED");
  expect((await post("channels", apply)).body.code).toBe("REVIEW_CHANGED");
  expect((await post("channels", { action: "preview", change: { op: "disable", id: "desk" } })).status).toBe(404);
}, LOADED_MS);

test("an approved gateway target can be inspected, but cannot run after revocation", async () => {
  const { workspace, post } = connections();
  vi.stubEnv("AMC_AGENT_BASE_URL", "");
  const call = (action: string, fields = {}) => post("practice", { action, ...fields });
  const server = createServer((_req, res) => res.end());
  const contacted = vi.fn();
  server.on("request", contacted);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected an ephemeral port");
    const baseUrl = "http://127.0.0.1:" + address.port;
    const selection = { agentId: "default", model: "desk-inbox" };
    saveAgentConfig(workspace, buildAgentConfig({ agentId: selection.agentId, agentName: "Desk", role: "Sort", domain: "Inbox",
      primaryTasks: ["Sort"], stakeholders: ["Owner"], riskTier: "low", templateId: "openai",
      baseUrl, routePrefix: "/openai", auth: { type: "none" } }));
    initGatewayConfig(workspace, gatewayConfig(baseUrl, address.port));
    expect((await call("review", { ...selection, destination: baseUrl })).status).toBe(400);
    const review = await call("review", selection);
    expect(review.body.data).toMatchObject({ destination: baseUrl, ...selection });
    const digest = review.body.data!.digest;
    expect((await call("register", { ...selection, model: "other", digest })).body.code).toBe("A4_PRACTICE_TARGET_UNAVAILABLE");
    const registered = await call("register", { ...selection, digest });
    const target = { targetId: registered.body.data!.targetId };
    expect((await call("choices")).body.data?.targets).toMatchObject([{ ...target, ...selection }]);
    expect((await call("inspect", target)).body.data).toMatchObject({ digest, ...selection });
    expect((await call("revoke", target)).body.data).toEqual({ ...target, revoked: true });
    expect((await call("run", { ...target, clientRequestId: randomUUID() })).body.code).toBe("A4_PRACTICE_TARGET_UNAVAILABLE");
    expect(contacted).not.toHaveBeenCalled();
  } finally { server.close(); }
}, LOADED_MS);

test("a pending ChatGPT sign-in can be cancelled locally without a token exchange", async () => {
  const { workspace, post } = connections();
  const network = vi.fn(async () => { throw new Error("No exchange expected"); });
  vi.stubGlobal("fetch", network);
  const call = (action: string, fields = {}) => post("chatgpt", { action, ...fields });
  try {
    expect((await call("status")).body.data?.state).toBe("disconnected");
    const pending = await call("connect", { keep: false });
    expect(pending.body.data?.authorizeUrl).toEqual(expect.any(String));
    expect((await call("status")).body.data?.state).toBe("waiting");
  } finally { expect((await call("disconnect")).status).toBe(200); }
  expect((await call("status")).body.data?.state).toBe("disconnected");
  vi.spyOn(serviceFor(workspace), "openKeyStore").mockImplementation(() => { throw new Error("Fixture store unavailable"); });
  const unavailable = await call("disconnect");
  expect(unavailable).toMatchObject({ status: 503, body: { code: "A4_CHATGPT_LATER" } });
  expect(unavailable.body.error).not.toContain("Fixture store unavailable");
  expect(network).not.toHaveBeenCalled();
}, LOADED_MS);

test("a review preserves the two prompt price bands and avoids guessing for unknown models or sources", () => {
  const now = Date.parse("2026-12-14T12:00:00Z");
  expect(trialPrice("anthropic", "claude-haiku-5-5", now)).toMatchObject({ status: "listed", rates: [
    { upToInputTokens: 100000, inputPer1kTokens: 0.0001, outputPer1kTokens: 0.0005 },
    { upToInputTokens: null, inputPer1kTokens: 0.0005, outputPer1kTokens: 0.0025 }
  ] });
  expect(trialPrice("local", "unknown", now)).toEqual({ status: "unknown", reason: "no-exact-rate" });
  expect(questionForSource("eu-gdpr")).toContain("personal details");
  expect(questionForSource("unlisted")).toBe("Which parts of this source apply to this task and location?");
});
