import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { industryStarters } from "../../src/a4/industryStarters.js";
import { openAgentSession } from "../../src/agent/agentSession.js";
import { setUserRoles } from "../../src/auth/authApi.js";
import { nativeRouteFor, paramsFor } from "../../src/cli-agent-options.js";
import { LocalCredentialsService } from "../../src/credentials/localCredentialsService.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { AdapterRegistry } from "../../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../../src/llm/adapter/llmRuntime.js";
import { reserveTrialCheck } from "../../src/studio/nativeReplyCheck.js";
import { nativeTaskId, NativeTaskDescriptors, taskBodyHash, taskDescriptorSchema } from "../../src/studio/nativeTaskDescriptors.js";
import { trialBinding } from "../../src/studio/nativeTrialBinding.js";
import { finalizeReviewedTrial } from "../../src/studio/nativeTrialManifest.js";
import { lockVault } from "../../src/vault/vault.js";
import { loadTrustContext } from "../../src/trust/trustContext.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import { a4, A4Project, a4Workspace, aspireAnswers, type Reply, type Who } from "./a4Harness.js";

// Use the built launcher so the real child runs beside its bundled reply-checker.cjs.
vi.mock("../../src/attest/replyChecker.js", async () => {
  const { pathToFileURL } = await import("node:url");
  const { resolve } = await import("node:path");
  return import(pathToFileURL(resolve("dist/attest/replyChecker.js")).href);
});

const LOADED_MS = 120_000;
const model = "desk-model";
const answer = "Ask for the missing date.";
const example = "Fictional delivery note with no date.";
const checks = { include: "missing date" };
const local = { local: true };
const id = () => ({ clientRequestId: randomUUID() });

afterEach(() => {
  vi.unstubAllGlobals();
  cleanupGovernanceFixtures();
});

function desk() {
  const { workspace, owner, alice, bob, sessionId } = a4Workspace();
  const ledger = openLedger(workspace);
  try { ledger.sealSession(sessionId); } finally { ledger.close(); }
  pinWorkspaceMonitor(workspace);
  setUserRoles({ workspace, username: "alice", roles: ["APPROVER"] });
  setUserRoles({ workspace, username: "bob", roles: ["APPROVER"] });
  return { workspace, owner, alice, bob };
}

async function ok(call: Promise<Reply>) {
  const { status, body } = await call;
  expect(status, body.code ?? body.error).toBeLessThan(300);
  return body.data!;
}

// Only the model is scripted. The adapter, session, ledger and reply checker record the exchange.
function scriptedModel(text: string) {
  const send = vi.fn(async () => {
    const events = [
      { choices: [{ index: 0, delta: { role: "assistant", content: text } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 90, completion_tokens: 12, total_tokens: 102 } }
    ];
    return new Response(events.map(event => "data: " + JSON.stringify({ model, ...event }) + "\n\n").join("") +
      "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  });
  vi.stubGlobal("fetch", send);
  return send;
}

async function record(project: A4Project, owner: { userId: string }, repeatOf?: string, text = answer) {
  const { workspace } = project;
  const request = { ...id(), expectedHeadSeq: project.head, provider: "llamacpp", connection: "local", model, example, checks, repeatOf };
  const review = await ok(a4(workspace, owner, "POST", project.path + "/trial/review", request, local));
  const binding = trialBinding.strip().parse(review);
  const { clientRequestId, provider } = request;
  const agentId = String(review.agentId);
  const principalId = "session:LOCAL_USER:" + owner.userId;
  const sessionId = randomUUID();
  const taskId = nativeTaskId(principalId, clientRequestId);
  const input = { clientRequestId, agentId, provider, model, tools: "none", maxSteps: 1, maxTokens: 1024, prompt: String(review.prompt) };
  const task = taskDescriptorSchema.parse({ kind: "amc/studio-native-task/v1", principalId, agentId, demo: false, taskId,
    provider, model, tools: "none", maxSteps: 1, maxTokens: 1024, toolsDigest: null, sessionId,
    trial: binding, submissions: [{ clientRequestId, bodyHash: taskBodyHash(input), revision: 1 }],
    createdAt: Date.now(), updatedAt: Date.now(), revision: 1, pendingTurn: true, closed: false });
  const trust = loadTrustContext();
  const registry = new AdapterRegistry();
  registry.register(nativeRouteFor(provider, {}, model));
  const credentials = new LocalCredentialsService({ env: {}, projectDir: null, workspace: null, watch: false, includeDotenv: false });
  const abort = new AbortController();
  const store = new NativeTaskDescriptors(workspace);
  const send = scriptedModel(text);
  const current = () => expect(project.head).toBe(binding.headSeq);
  try {
    store.write(task);
    const pending = await ok(project.get(owner, "/trial/results"));
    expect(pending.items).toContainEqual(expect.objectContaining({ caseId: binding.reviewDigest, status: "unfinished" }));
    await reserveTrialCheck(workspace, task, trust, { binding, checks, assertCurrent: current }, abort.signal);
    const session = openAgentSession({ workspace, sessionId, agentId, tools: "none", fixedContext: true, maxSteps: 1,
      route: { providerId: provider, model, params: paramsFor(provider, 1024) }, systemPrompt: String(review.systemPrompt),
      harnessVersion: "desk", compositionDigest: "trial", policyDigest: "trial",
      makeLlm: writer => new LlmRuntime({ session: writer, registry, credentials }) });
    try {
      expect(await session.prompt(input.prompt)).toMatchObject({ ok: true, text, turnEndReason: "complete" });
      expect(send).toHaveBeenCalledTimes(1);
    } finally { await session.close(); }
    const closed = { ...task, pendingTurn: false, closed: true, updatedAt: Date.now() };
    store.write(closed);
    await finalizeReviewedTrial(workspace, closed, trust);
    return { taskId, sessionId };
  } finally {
    abort.abort();
    await credentials.close();
  }
}

test("feedback is bound to the chosen reviewer and checked bytes, including retries and withdrawal", async () => {
  const { workspace, owner, alice, bob } = desk();
  const project = await A4Project.create(workspace, owner);
  await project.addMember(owner, alice);
  await project.addMember(owner, bob);
  await project.ok(owner, "/stages/aspire/answers", { answers: aspireAnswers() });
  const send = (action: string, body: object, who: Who = owner) =>
    a4(workspace, who, "POST", project.path + "/trial/handoff/" + action, body, local);
  const ref = await record(project, owner);
  const recipient = "LOCAL_USER:" + alice.userId;
  const original = { ...ref, expectedHeadSeq: project.head };
  expect(await ok(send("inbox", { expectedHeadSeq: project.head }))).toEqual({ status: "none" });
  expect((await send("preview", { ...original, sessionId: "other" })).body.code).toBe("A4_REVIEW_PRIVATE");
  const preview = await ok(send("preview", original));
  expect(preview).toMatchObject({ reply: answer, checked: ["include"], recipients: expect.arrayContaining([{ key: recipient, name: "alice" }]) });
  const request = { ...original, ...id(), recipient, confirmed: true, digest: preview.digest };
  expect((await send("request", { ...request, recipient: "LOCAL_USER:unknown" })).status).toBe(403);
  expect((await send("request", { ...request, digest: "0".repeat(64) })).body.code).toBe("A4_REVIEW_OUTDATED");
  for (const outcome of ["withdrawn", "returned", "kept"]) {
    const invite = { ...request, ...id(), expectedHeadSeq: project.head };
    const waiting = await ok(send("request", invite));
    expect(waiting).toMatchObject({ status: "waiting", effect: "feedback-only" });
    expect(await ok(send("request", invite))).toMatchObject({ reviewId: waiting.reviewId, replay: true, seq: waiting.seq });
    const head = { expectedHeadSeq: waiting.seq };
    const read = { ...head, reviewId: waiting.reviewId };
    expect((await send("preview", { ...ref, ...head })).body.code).toBe("A4_REVIEW_PENDING");
    expect(await ok(send("inbox", head))).toMatchObject({ reviewer: false, taskId: ref.taskId });
    expect(await ok(send("inbox", head, bob))).toEqual({ status: "none" });
    const inbox = await ok(send("inbox", head, alice));
    expect(inbox).toMatchObject({ reviewer: true, recipient: "alice" });
    expect(inbox).not.toHaveProperty("taskId");
    expect((await send("open", read, bob)).body.code).toBe("A4_REVIEW_PRIVATE");
    const opened = await ok(send("open", read, alice));
    expect(opened).toMatchObject({ digest: preview.digest, reply: answer, prompt: expect.stringContaining(example) });
    expect(opened).not.toHaveProperty("recipients");
    const decision = { ...read, ...id(), choice: outcome === "kept" ? "keep" : "return", digest: opened.digest };
    expect((await send("decide", { ...decision, digest: "0".repeat(64) }, alice)).body.code).toBe("A4_REVIEW_OUTDATED");
    const cancel = { ...read, ...id() };
    const finish = () => outcome === "withdrawn" ? send("withdraw", cancel) : send("decide", decision, alice);
    const done = await ok(finish());
    expect(done).toMatchObject({ status: outcome, effect: "feedback-only" });
    expect(await ok(finish())).toMatchObject({ seq: done.seq, replay: true, status: outcome });
    expect(await project.sync()).toBe(done.seq);
    expect((await send("open", { ...read, expectedHeadSeq: done.seq }, alice)).body.code).toBe("A4_REVIEW_OUTDATED");
  }
  const comments = JSON.stringify(await ok(project.get(owner, "/comments")));
  expect(comments).not.toContain(answer);
  expect(comments).not.toContain(example);
}, LOADED_MS);

test("a repeat needs the creator's latest opt-in and exact checks, and preserves both results", async () => {
  const { workspace, owner } = desk();
  const project = await A4Project.create(workspace, owner);
  await project.ok(owner, "/stages/aspire/answers", { answers: aspireAnswers() });
  const station = await a4(workspace, owner, "POST", project.path + "/trial/station/review",
    { ...id(), provider: "llamacpp", model, variant: 1, expectedHeadSeq: project.head }, local);
  expect(station.body.code).toBe("A4_STATION_REQUIRED");
  const first = await record(project, owner);
  const shortcut = "trial-shortcut-v1";
  const note = async (cardId: string, body: string) => {
    await ok(a4(workspace, owner, "POST", project.path + "/comments", { ...id(), cardId, body }));
    await project.sync();
  };
  const retry = (changes = {}) => a4(workspace, owner, "POST", project.path + "/trial/review",
    { ...id(), expectedHeadSeq: project.head, repeatOf: first.taskId, provider: "llamacpp", connection: "local", model, example, checks, ...changes }, local);
  expect((await retry()).body.code).toBe("A4_REPEAT_CHANGED");
  await note("trial-" + first.taskId, "My assessment of trial " + first.taskId + " — Meets my check");
  await note(shortcut, "removed");
  expect((await retry()).body.code).toBe("A4_REPEAT_CHANGED");
  await note(shortcut, JSON.stringify({ taskId: first.taskId, checks, fromStarter: false }));
  expect((await retry({ checks: { include: "something else" } })).body.code).toBe("A4_REPEAT_CHANGED");
  expect((await retry({ model: "different" })).body.code).toBe("A4_REPEAT_CHANGED");
  const next = await record(project, owner, first.taskId, "The note is ready.");
  const manifest = await ok(a4(workspace, owner, "POST", project.path + "/trial/manifest", next, local));
  expect(manifest.comparison).toMatchObject({ taskId: first.taskId, earlier: "passed", now: "did-not-pass" });
  const results = await ok(project.get(owner, "/trial/results"));
  expect(results.items).toMatchObject([{ status: "did-not-pass" }, { status: "passed" }]);
  expect(JSON.stringify(results)).not.toContain(example);
  const refused = await a4(workspace, owner, "POST", project.path + "/trial/handoff/preview", { ...next, expectedHeadSeq: project.head }, local);
  expect(refused.body.code).toBe("A4_REVIEW_CHECK_REQUIRED");
  lockVault(workspace);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  const hidden = await ok(project.get(owner, "/comments?card=" + shortcut));
  expect(hidden.comments).toMatchObject([{ body: null, reasonCode: "VAULT_LOCKED" }, { body: null, reasonCode: "VAULT_LOCKED" }]);
}, LOADED_MS);

test("only the approved station variant runs, and a lost response cannot send two more requests", async () => {
  const { workspace, owner } = desk();
  const pack = industryStarters().find(row => row.id === "digital-health-record")!;
  const made = await ok(a4(workspace, owner, "POST", "/api/v1/a4/projects",
    { ...id(), name: "Notice desk", expertise: "novice", packId: pack.id, packDigest: pack.digest }));
  const project = new A4Project(workspace, String(made.projectId), owner);
  project.head = Number(made.seq);
  await project.ok(owner, "/stages/aspire/answers", { answers: aspireAnswers({
    stations: [pack.stationId], riskTier: pack.riskTier, governance: pack.governance }) });
  const packTrial = await record(project, owner);
  const results = await ok(project.get(owner, "/trial/results"));
  expect(results.items).toMatchObject([{ earlierPack: false, status: "passed" }]);
  expect(JSON.stringify(results)).not.toContain(packTrial.sessionId);
  const send = scriptedModel("No further information is available.");
  const request = { ...id(), expectedHeadSeq: project.head, provider: "llamacpp", model, variant: 2 };
  const post = (action: string, body: object) => a4(workspace, owner, "POST", project.path + "/trial/station/" + action, body, local);
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", "0".repeat(64));
  expect((await post("review", request)).body.code).toBe("A4_STATION_UNAVAILABLE");
  pinWorkspaceMonitor(workspace);
  const review = await ok(post("review", request));
  expect(review).toMatchObject({ phase: "review", station: "health", turns: 2 });
  const run = { ...request, confirmed: true, reviewDigest: review.reviewDigest };
  expect((await post("run", { ...run, variant: 3 })).body.code).toBe("A4_STATION_CHANGED");
  expect(send).not.toHaveBeenCalled();
  expect(await ok(post("run", run))).toMatchObject({ phase: "result", tier: "OBSERVED", passed: false });
  expect((await post("run", run)).body.code).toBe("A4_STATION_UNAVAILABLE");
  expect(send).toHaveBeenCalledTimes(2);
}, LOADED_MS);
