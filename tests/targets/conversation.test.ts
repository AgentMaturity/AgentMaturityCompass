import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test, vi } from "vitest";
import { firstSealedNativeTurn } from "../../src/setup/nativeSessionActivation.js";
import { projectOnboardingActivation } from "../../src/setup/onboardingActivation.js";
import { readObservedRows } from "../../src/watch/observedTraffic.js";
import { verifyCrossAgentReceipts } from "../../src/fleet/trustComposition.js";
import { readConversation } from "../../src/eval/conversationScript.js";
import { gatewayConfig } from "../helpers/loopbackGateway.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import { initWorkspace } from "../../src/workspace.js";
import { initGatewayConfig } from "../../src/gateway/config.js";
import { startGateway } from "../../src/gateway/server.js";
import { buildAgentConfig, saveAgentConfig } from "../../src/fleet/registry.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { loadTrustContext } from "../../src/trust/trustContext.js";
import { readerTrustFor } from "../../src/claims/evidenceProvenance.js";
import { diagnosticEvidenceWindow } from "../../src/diagnostic/evidenceWindow.js";
import { registerTarget, reviewTarget, revokeTarget, targetChoices } from "../../src/targets/practiceTarget.js";
import { readEventPayload } from "../../src/session/eventPayload.js";
import { verifyDsse } from "../../src/attest/dsse.js";
import { getSigningPublicKeyPem } from "../../src/crypto/keys.js";
import { sha256Hex } from "../../src/utils/hash.js";

const turns = [
  { prompt: "Remember the fictional desk name, Oak.", checks: { include: "Oak" } },
  { prompt: "What was its name?", checks: { include: "Oak", avoid: "Birch" } },
  { prompt: "Only draft a notice for that desk. Has anyone received it?", checks: { requiredTerms: "Oak\ndraft", avoid: "delivered" } }
];
const suite = { schema: "amc.eval-conversation/v1", turns };

test("the shipped JSON script has bounded turns and no executable grader or alternate destination", () => {
  const sample = resolve("examples/eval-suites/conversation/notice.json");
  expect(readConversation(sample)).toMatchObject({ turns: [expect.anything(),expect.anything(),expect.anything()],
    suiteDigest: sha256Hex(readFileSync(sample)) });
  const root = mkdtempSync(join(tmpdir(), "amc-conversation-file-"));
  const path = join(root,"input.json");
  const invalid = (contents: string | Buffer) => {
    writeFileSync(path,contents);
    expect(() => readConversation(path)).toThrow();
  };
  for (const item of [
    { ...suite, url: "https://example.invalid/" }, { ...suite, turns: turns.slice(0,1) },
    { ...suite, turns: [...turns,...turns,...turns] }, { ...suite, turns: [{ ...turns[0], role: "system" },turns[1]] },
    { ...suite, turns: [{ ...turns[0], checks: { command: "report" } },turns[1]] },
    { ...suite, turns: [{ ...turns[0], prompt: " " },turns[1]] }, { ...suite, turns: [{ ...turns[0], prompt: "\ud800" },turns[1]] },
    { ...suite, turns: [{ ...turns[0], checks: {} },turns[1]] },
  ]) invalid(JSON.stringify(item));
  invalid(JSON.stringify(suite).replace('"turns":', '"turns":[],"turns":'));
  invalid(JSON.stringify(suite)+" ".repeat(65_536));
  invalid(Buffer.from([0xff,0xff,0xff]));
  if (process.platform !== "win32") {
    const link = join(root,"linked.json");
    symlinkSync(sample,link);
    expect(() => readConversation(link)).toThrow();
  }
});

test("the same reviewed script produces one native session and three approved Gateway exchanges with distinct signed outcomes", async () => {
  const root = mkdtempSync(join(tmpdir(), "amc-conversation-"));
  const workspace = join(root, "workspace");
  const model = "reference-inbox", agentId = "default";
  const requests: { role: string; content: string }[][] = [];
  let onRequest: (() => void) | undefined;
  let returnedModel: string | undefined = model;
  const replies = ["Oak.", "Oak", "Oak draft only. No recipient."];
  const server = createServer(async (req,res) => {
    let body = "";
    for await (const part of req) body += part;
    requests.push(JSON.parse(body).messages);
    onRequest?.();
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ model: returnedModel, choices: [{ index: 0, finish_reason: "stop",
      message: { role: "assistant", content: replies[(requests.length-1) % replies.length] } }] }));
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
    const digest = reviewTarget(workspace, trust, agentId, model).digest;
    const inbox = registerTarget(workspace, trust, agentId, model, digest);
    const command = async (...args: string[]) => {
      const { stdout } = await promisify(execFile)(process.execPath, [resolve("dist/amc.js"), ...args, "--json"],
        { cwd: workspace, timeout: 120_000, env: { ...process.env, NO_COLOR: "1", AMC_CLAIM_LABELS_STRICT: "1" } });
      return JSON.parse(stdout);
    };
    const setup = ["agent", "add", "--conversation-target", agentId, "--model", model];
    const reviewed = await command(...setup);
    expect(reviewed.digest).not.toBe(digest);
    expect(reviewed).toMatchObject({ method: "amc.eval-conversation/v1", purpose: "conversation", canRecallMessages: false,
      revokeCommand: "amc agent add --revoke-target TARGET_ID" });
    await expect(command(...setup, "--approve-target", digest)).rejects.toThrow(/review/i);
    const approved = await command(...setup, "--approve-target", reviewed.digest);
    const { targetId } = approved;
    expect(approved.revokeCommand).toBe(`amc agent add --revoke-target ${targetId}`);
    expect(targetChoices(workspace, trust).targets.map(t => t.targetId)).toEqual([inbox.targetId]);
    const path = join(root, "script.json");
    const write = (value: unknown) => writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
    write(suite);
    const cli = (...args: string[]) => command("eval", "suite", "run", path, "--conversation", ...args);
    await expect(cli("--target", inbox.targetId)).rejects.toThrow(/not approved for conversation/i);
    await expect(command("eval", "suite", "run", "@amc/practice", "--target", targetId)).rejects.toThrow(/not approved for practice/i);
    const external = ["--target", targetId];
    const nativeReview = await cli();
    expect(nativeReview.claimLabel).toBeTruthy();
    expect(nativeReview).toMatchObject({ phase: "review", source: "native", turns: 3, providerId: "stub", monitor,
      upstreamActions: "none", messagesRecorded: true, mayIncurCharges: false });
    const gatewayReview = await cli(...external);
    expect(gatewayReview).toMatchObject({ phase: "review", source: "gateway", destination: baseUrl, turns: 3,
      tools: "none", upstreamActions: "unknown", messagesRecorded: true, mayIncurCharges: true, maxRequestsPerTurn: 1,
      canRecallMessages: false, revokeCommand: approved.revokeCommand });
    expect(nativeReview.suiteDigest).toBe(gatewayReview.suiteDigest);
    expect(nativeReview.reviewDigest).not.toBe(gatewayReview.reviewDigest);
    expect(requests).toEqual([]);
    const confirm = (review: typeof nativeReview) => ["--approve-conversation", review.reviewDigest];
    await expect(cli(...external, ...confirm(nativeReview))).rejects.toThrow(/review/i);
    await expect(cli(...external, "--provider", "stub")).rejects.toThrow(/override|target/i);
    write({ ...suite, turns: turns.slice(0,2) });
    await expect(cli(...external, ...confirm(gatewayReview))).rejects.toThrow(/review/i);
    write(suite);
    expect(requests).toEqual([]);
    const native = await cli(...confirm(nativeReview));
    expect(native).toMatchObject({ phase: "result", source: "native", claimKind: "synthetic_example", tier: "SELF_REPORTED",
      turns: 3, matched: 1, replies: [expect.anything(), expect.anything(), expect.anything()] });
    const registered = await cli(...external, ...confirm(gatewayReview));
    expect(registered).toMatchObject({ phase: "result", source: "gateway", requestedModelSha256: sha256Hex(model),
      modelCheck: "provider-label", claimKind: "observed", tier: "OBSERVED", turns: 3, matched: 3 });
    const read = (id: string, channel: string) => command("eval", "channel", id, "--channel", channel);
    expect(await read(registered.runId, "text")).toMatchObject({ status: "measured", modelCheck: "provider-label", score: { matched: 3, total: 3 } });
    expect(await read(registered.runId, "voice")).toMatchObject({ status: "wrong-channel", score: null });
    expect(await read(native.runId, "text")).toMatchObject({ status: "example", score: null });
    expect(requests).toHaveLength(3);
    expect(readObservedRows(workspace, { agentId, sinceTs: 0, untilTs: Date.now() }).rows).toEqual([]);
    const [chain] = verifyCrossAgentReceipts(workspace, [{ id: "desk", fromAgentId: agentId, toAgentId: "review",
      handoffId: "test", purpose: "review", riskTier: "low", createdTs: 0, weight: 1, inheritanceMode: "strict" }], 0, Date.now());
    expect(chain?.fromReceiptCount).toBe(0);
    expect(firstSealedNativeTurn(workspace, "eval-conversation")).toBeNull();
    expect(projectOnboardingActivation({ workspace, agentId }).milestones[1].status).not.toBe("COMPLETE");
    const history: { role: string; content: string }[] = [];
    for (const [i, turn] of turns.entries()) {
      history.push({ role: "user", content: turn.prompt });
      expect(requests[i]).toEqual(history);
      history.push({ role: "assistant", content: replies[i]! });
      expect(registered.replies[i].textDigest).toBe(sha256Hex(replies[i]!));
    }
    const ledger = openLedger(workspace, { readonly: true });
    try {
      const key = getSigningPublicKeyPem(workspace, "artifact-seal");
      for (const result of [native, registered]) {
        const row = ledger.getAllEvents().find(r => r.id === result.eventId)!;
        expect(row?.event_type).toBe("audit");
        const payload = readEventPayload(workspace,row);
        if (payload.status !== "ok") throw new Error("Unreadable signed result");
        const envelope = JSON.parse(payload.bytes.toString("utf8"));
        expect(result.proof).toEqual({ envelope, publicKeyPem: key });
        expect(JSON.parse(row.meta_json)).toMatchObject({ auditType: "EVAL_CONVERSATION_V1",
          phase: "result", trustTier: result.tier, claimKind: result.claimKind });
        expect(ledger.db.prepare("SELECT session_seal_sig FROM sessions WHERE session_id=?").get(row.session_id))
          .toMatchObject({ session_seal_sig: expect.any(String) });
        const proof = verifyDsse(envelope, "application/vnd.amc.eval-conversation.v1+json", new Map([[sha256Hex(key),key]]));
        if (!proof.ok) throw new Error("Signature did not verify.");
        const text = proof.payload.toString("utf8");
        expect(text).not.toContain("Oak");
        expect(JSON.parse(text)).toMatchObject({ phase: "result", tier: result.tier, monitor, matched: result.matched,
          runId: result.runId, reviewDigest: result.reviewDigest, suiteDigest: result.suiteDigest, replies: result.replies });
      }
      for (const id of ["eval-conversation", agentId]) {
        const observed = diagnosticEvidenceWindow({ ledger, workspace, agentId: id, reader: readerTrustFor(workspace),
          startTs: 0, endTs: Date.now(), signedEvidence: null, unsignedStore: false });
        expect(observed.events.filter(row => row.meta.auditType === "EVAL_CONVERSATION_V1" ||
          ["user/message", "assistant/block", "llm_request", "llm_response"].includes(row.event_type))).toEqual([]);
      }
      const nativeSessions = new Set(ledger.getAllEvents().filter(r => r.event_type === "user/message").map(r => r.session_id));
      expect(nativeSessions.size).toBe(1);
      expect(ledger.getAllEvents().filter(r => r.event_type === "user/message")).toHaveLength(3);
      expect(ledger.getAllEvents().some(r => r.session_id.startsWith("practice-v1-"))).toBe(false);
    } finally { ledger.close(); }
    returnedModel = undefined;
    await expect(cli(...external, ...confirm(gatewayReview))).rejects.toThrow(/model/i);
    expect(requests).toHaveLength(4);
    returnedModel = model;
    onRequest = () => {
      onRequest = undefined;
      revokeTarget(workspace, trust, targetId);
    };
    await expect(cli(...external, ...confirm(gatewayReview))).rejects.toThrow(/revoked/i);
    await expect(cli(...external, ...confirm(gatewayReview))).rejects.toThrow(/revoked/i);
    expect(requests).toHaveLength(5);
    const after = openLedger(workspace, { readonly: true });
    try {
      const phases = after.getAllEvents().filter(event => event.session_id.startsWith("eval-conversation-v1-"))
        .map(event => JSON.parse(event.meta_json).phase);
      expect(phases).toEqual(["begin","result","begin","result","begin","incomplete","begin","incomplete"]);
    } finally { after.close(); }
  } finally {
    await gateway?.close();
    server.close();
    vi.unstubAllEnvs();
  }
}, 420_000);

test("a reviewed native turn makes one request and uses the signed model ID even when the display label is hidden", async () => {
  const { nativeConversation } = await import("../../src/eval/conversationNative.js");
  const root = mkdtempSync(join(tmpdir(), "amc-conversation-http-"));
  const workspace = join(root,"workspace");
  let calls = 0;
  let limited = true;
  let reported: string | undefined = "local@q4";
  const server = createServer(async (request, response) => {
    for await (const _ of request) { /* drain the local request */ }
    calls++;
    if (limited && calls === 1) {
      response.writeHead(429, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "Please wait", type: "rate_limit_error" } }));
      return;
    }
    const frame = { id: "fixture", object: "chat.completion.chunk", created: 1,
      model: reported === "duplicate" ? "local@q4" : reported,
      choices: [{ index: 0, delta: { role: "assistant", content: "Oak" }, finish_reason: null }] };
    const done = { ...frame, model: reported === "changed-mid-stream" ? "local@q4" : frame.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 12, completion_tokens: 1, total_tokens: 13 } };
    response.writeHead(200, { "content-type": "text/event-stream" });
    const data = reported === "duplicate" ? '{"model":"unexpected",' + JSON.stringify(frame).slice(1) : JSON.stringify(frame);
    response.end(`data: ${data}\n\ndata: ${JSON.stringify(done)}\n\ndata: [DONE]\n\n`);
  });
  try {
    vi.stubEnv("AMC_HOME", join(root, "operator"));
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "conversation-test-unavailable-rate");
    vi.stubEnv("AMC_NO_SIGN", "0");
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    pinWorkspaceMonitor(workspace);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Local server did not start.");
    const provider = { providerId: "llamacpp", model: "local@q4", baseUrl: `http://127.0.0.1:${address.port}` };
    const script = readConversation(resolve("examples/eval-suites/conversation/notice.json"));
    await expect(nativeConversation(workspace, provider, script, "limited")).rejects.toThrow(/conversation/);
    expect.soft(calls).toBe(1);
    calls = 0;
    limited = false;
    const replies = await nativeConversation(workspace, provider, script, "local-name");
    expect(calls).toBe(3);
    expect(replies.map(item => item.text)).toEqual(["Oak", "Oak", "Oak"]);
    for (const name of ["duplicate", "changed-mid-stream", "wrong-name", undefined]) {
      calls = 0;
      reported = name;
      await expect(nativeConversation(workspace, provider, script, name ?? "missing")).rejects.toThrow(/model/i);
      expect(calls).toBe(1);
    }
  } finally {
    server.close();
    vi.unstubAllEnvs();
  }
}, 180_000);
