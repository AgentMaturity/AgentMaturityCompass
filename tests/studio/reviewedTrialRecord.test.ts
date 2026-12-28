/** The signed record of a reviewed example: who may have it, when it is complete, and that its reply check is the one that was reserved. */
import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { openAgentSession } from "../../src/agent/agentSession.js";
import { nativeRouteFor, paramsFor } from "../../src/cli-agent-options.js";
import { verifyRunManifest } from "../../src/attest/runManifestVerification.js";
import { LocalCredentialsService } from "../../src/credentials/localCredentialsService.js";
import { practiceWindow } from "../../src/diagnostic/practice/receipts.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { AdapterRegistry } from "../../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../../src/llm/adapter/llmRuntime.js";
import { reserveTrialCheck } from "../../src/studio/nativeReplyCheck.js";
import { nativeTaskId, taskBodyHash, taskDescriptorSchema } from "../../src/studio/nativeTaskDescriptors.js";
import { trialBinding } from "../../src/studio/nativeTrialBinding.js";
import { finalizeReviewedTrial, signedTrial } from "../../src/studio/nativeTrialManifest.js";
import { loadTrustContext } from "../../src/trust/trustContext.js";
import { a4, A4Project, a4Workspace, aspireAnswers } from "../a4/a4Harness.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

// The reply checker is a child program next to the built launcher.
vi.mock("../../src/attest/replyChecker.js", async () => {
  const { pathToFileURL } = await import("node:url");
  const { resolve } = await import("node:path");
  return import(pathToFileURL(resolve("dist/attest/replyChecker.js")).href);
});

const LOADED_MS = 120_000;
const model = "desk-model", checks = { include: "missing date" };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  cleanupGovernanceFixtures();
});

async function draft() {
  const { workspace, owner, sessionId } = a4Workspace();
  const ledger = openLedger(workspace);
  try { ledger.sealSession(sessionId); } finally { ledger.close(); }
  pinWorkspaceMonitor(workspace);
  const project = await A4Project.create(workspace, owner);
  await project.ok(owner, "/stages/aspire/answers", { answers: aspireAnswers() });
  return { project, owner };
}

/** Runs one reviewed example. Only the answer of the model is scripted; the check, the session and the signatures are real. */
async function run({ project, owner }: Awaited<ReturnType<typeof draft>>, choice: object, finalize = true) {
  const { workspace, projectId } = project, provider = "llamacpp", clientRequestId = randomUUID();
  const review = await a4(workspace, owner, "POST", project.path + "/trial/review",
    { clientRequestId, expectedHeadSeq: project.head, provider, connection: "local", model, ...choice }, { local: true });
  expect(review.status, review.body.error).toBe(200);
  const data = review.body.data!, binding = trialBinding.strip().parse(data);
  const agentId = String(data.agentId), prompt = String(data.prompt), principalId = "session:LOCAL_USER:" + owner.userId, sessionId = randomUUID();
  const limits = { tools: "none", maxSteps: 1, maxTokens: 1024 } as const;
  const task = taskDescriptorSchema.parse({ kind: "amc/studio-native-task/v1", principalId, agentId, demo: false, taskId: nativeTaskId(principalId, clientRequestId),
    provider, model, ...limits, toolsDigest: null, sessionId, trial: binding, createdAt: Date.now(), updatedAt: Date.now(), revision: 1, pendingTurn: true, closed: false,
    submissions: [{ clientRequestId, bodyHash: taskBodyHash({ clientRequestId, agentId, provider, model, ...limits, prompt }), revision: 1 }] });
  vi.stubGlobal("fetch", vi.fn(async () => new Response([
    { choices: [{ index: 0, delta: { role: "assistant", content: "Ask for the missing date." } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    { choices: [], usage: { prompt_tokens: 90, completion_tokens: 12, total_tokens: 102 } }
  ].map(event => "data: " + JSON.stringify({ model, ...event }) + "\n\n").join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })));
  const trust = loadTrustContext(), abort = new AbortController(), registry = new AdapterRegistry();
  registry.register(nativeRouteFor(provider, {}, model));
  const credentials = new LocalCredentialsService({ env: {}, projectDir: null, workspace: null, watch: false, includeDotenv: false });
  const closed = { ...task, pendingTurn: false, closed: true };
  try {
    await reserveTrialCheck(workspace, task, trust, { binding, checks, assertCurrent() {} }, abort.signal);
    const session = openAgentSession({ workspace, sessionId, agentId, tools: "none", fixedContext: true, maxSteps: 1,
      route: { providerId: provider, model, params: paramsFor(provider, 1024) }, systemPrompt: String(data.systemPrompt),
      harnessVersion: "desk", compositionDigest: "trial", policyDigest: "trial", makeLlm: writer => new LlmRuntime({ session: writer, registry, credentials }) });
    try { expect(await session.prompt(prompt)).toMatchObject({ ok: true }); } finally { await session.close(); }
    // A page that comes back more than 30 minutes later cannot complete it.
    await finalizeReviewedTrial(workspace, { ...closed, createdAt: Date.now() - 31 * 60_000 }, trust);
    await finalizeReviewedTrial(workspace, { ...closed, sessionId: null }, trust);
    if (finalize) await finalizeReviewedTrial(workspace, closed, trust);
  } finally { abort.abort(); await credentials.close(); }
  return { task: closed, sessionId, projectId, binding,
    read: (over: Partial<typeof closed> = {}, options?: { recordedOnly?: boolean }, session = sessionId, id = projectId) =>
      signedTrial(workspace, { ...closed, ...over }, session, id, trust, options) };
}

test("a finished example gives its owner the signed record with the check that was reserved for it", async () => {
  const { read, binding } = await run(await draft(), { example: "Fictional delivery note with no date.", checks });
  const record = read();
  expect(record).toMatchObject({ replyCheck: { status: "passed", claimed: false, rules: [{ kind: "include", passed: true }] },
    replyRulesSha256: binding.checksDigest, replyTextSha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
  const signed = verifyRunManifest(record.manifest, record.keyFingerprint);
  expect(signed.trial).toMatchObject({ reviewDigest: binding.reviewDigest, connection: "local", check: { proof: expect.anything() } });
  expect(read({}, { recordedOnly: true }).manifest).toEqual(record.manifest);

  // The record belongs to this person, this session and this project.
  const missing = expect.objectContaining({ code: "NATIVE_TASK_NOT_FOUND", statusCode: 404 });
  expect(() => read({}, undefined, randomUUID())).toThrow(missing);
  expect(() => read({}, undefined, undefined, "a4p_" + "0".repeat(32))).toThrow(missing);
  expect(() => read({ principalId: "bootstrap-admin" })).toThrow(missing);
  expect(() => read({ trial: undefined })).toThrow(missing);
  // It exists only once the example ended well.
  for (const over of [{ closed: false }, { pendingTurn: true }, { lastFailure: { revision: 1, code: "AUTH_FAILED" } as never }])
    expect(() => read(over)).toThrow(expect.objectContaining({ code: "NATIVE_TRIAL_UNFINISHED", statusCode: 409 }));
}, LOADED_MS);

test("a check that was reserved but never finished stays visible as missing", async () => {
  const { read, binding } = await run(await draft(), { example: "Fictional delivery note with no date.", checks }, false);
  const record = read();
  const { check } = verifyRunManifest(record.manifest, record.keyFingerprint).trial!;
  expect(check?.setup.checksDigest).toBe(binding.checksDigest);
  expect(check?.proof).toBeUndefined();
  expect("replyCheck" in record && record.replyCheck).toBeFalsy();
  expect(record).not.toHaveProperty("replyRulesSha256");
  expect(() => read({}, { recordedOnly: true })).toThrow(expect.objectContaining({ code: "NATIVE_TRIAL_UNFINISHED", message: expect.stringContaining("signed reply check") }));
}, LOADED_MS);

test("a rehearsal shows its result for its own time only, and a changed one shows none", async () => {
  const { read, task } = await run(await draft(), { practice: true });
  expect(read()).toMatchObject({ practiceStatus: "available", practice: { source: "studio", attempts: 1 } });
  // The same signed session under another name for the message is not the rehearsal that was reviewed.
  const [first] = task.submissions;
  expect(read({ submissions: [{ ...first!, clientRequestId: randomUUID() }] })).toMatchObject({ practiceStatus: "unavailable" });
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + practiceWindow + 60_000);
  const late = read();
  expect(late).toMatchObject({ practiceStatus: "expired" });
  expect(late).not.toHaveProperty("practice");
}, LOADED_MS);
