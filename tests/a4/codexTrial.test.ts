import { afterEach, expect, test, vi } from "vitest";
vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());
import { installLayer, removeLayer } from "../helpers/managedLayer.js";
import { checkEgress } from "../../src/residency/checkEgress.js";
import { CODEX_REQUEST, codexBoardExchange, validCodexInput } from "../../src/llm/providers/codexTrialAdapter.js";
import { codexInstalled, codexConnectionIssue, codexRouteIssue, codexTrialTransport } from "../../src/llm/providers/codexApp.js";
import { connectionOptions, practiceResults, result, review, waiting } from "../../src/console/assets/a4TrialView.js";
import { acpRouteFor } from "../../src/acp/acpStdioMain.js";
import { openAgentSession } from "../../src/agent/agentSession.js";
import { paramsFor } from "../../src/cli-agent-options.js";
import { LocalCredentialsService } from "../../src/credentials/localCredentialsService.js";
import { AdapterRegistry } from "../../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../../src/llm/adapter/llmRuntime.js";
import type { HttpRequest } from "../../src/llm/adapter/transport.js";
import { STUDIO_NATIVE_PROVIDERS, isTrialOnlyProvider, supportsTrialPractice } from "../../src/llm/studioProviders.js";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { sha256Hex } from "../../src/utils/hash.js";
import { loadTrustContext } from "../../src/trust/trustContext.js";
import { nativeTaskId, taskBodyHash, taskDescriptorSchema } from "../../src/studio/nativeTaskDescriptors.js";
import { commitStudioPractice } from "../../src/studio/nativePractice.js";
import { finalizeReviewedTrial, signedTrial } from "../../src/studio/nativeTrialManifest.js";
import { verifyRunCode } from "../../src/attest/runManifestVerification.js";
import { practiceBatchId } from "../../src/diagnostic/practice/receipts.js";
import { practiceBatch } from "../../src/diagnostic/practice/profile.js";
import { inboxReference } from "../reference-agents/inbox.js";
import { referenceDesk } from "../reference-agents/stationDesk.js";
import { runStationPilot, verifyPilot } from "../../src/assurance/stationPilot.js";
import { stationResult, stationReview } from "../../src/console/assets/a4Station.js";
import * as codexApp from "../../src/llm/providers/codexApp.js";
import { matchesTrialConnection, trialContext, trialReview } from "../../src/studio/nativeTrial.js";
import { audioCleanup, audioWorkspace } from "../fixtures/nativeSignedAudio.js";

afterEach(async () => { removeLayer(); await audioCleanup(); });
const model = "codex-default", instructions = "Return only a short message.";
const trial = (workspace: string) => ({ workspace, agentId: "default", providerId: "codex", model,
  systemPrompt: instructions, trialReview: "c".repeat(64), steeringTaskId: "a".repeat(64), tools: "none" as const,
  initiator: "LOCAL_USER:test", maxSteps: 1, maxTokens: 1024, maxRetries: "0", credentialsMode: "operator-only" as const });

const start = { type: "thread.started", thread_id: "example" };
const turn = { type: "turn.started" };
const answer = { type: "item.completed", item: { id: "item_0", type: "agent_message", text: "Please review Record B." } };
const usage = { input_tokens: 230, cached_input_tokens: 120, cache_write_input_tokens: 0, output_tokens: 15, reasoning_output_tokens: 0 };
const complete = { type: "turn.completed", usage };
const frames = [start, turn, answer, complete];

function output(events: unknown[]) {
  const bytes = Buffer.from(events.map(item => JSON.stringify(item)).join("\n") + "\n");
  return { status: 200, headers: { "content-type": "application/x-ndjson" },
    body: (async function* () { yield bytes.subarray(0, 3); yield bytes.subarray(3); })() };
}

async function reviewedTurn(root: string, sessionId: string, prompt: string, expected: string, systemPrompt: string, reviewDigest: string) {
  const route = acpRouteFor({ ...trial(root), systemPrompt, trialReview: reviewDigest });
  if ("error" in route) throw new Error(route.error);
  const registry = new AdapterRegistry();
  registry.register(route);
  const store = new LocalCredentialsService({ env: { OPENAI_API_KEY: "unrelated" },
    projectDir: null, workspace: null, watch: false, includeDotenv: false });
  const requests: HttpRequest[] = [];
  const session = openAgentSession({ workspace: root, sessionId, agentId: "default", tools: "none", fixedContext: true, maxSteps: 1,
    route: { providerId: "codex", model, params: paramsFor("codex", 1024) }, systemPrompt,
    harnessVersion: "codex-example", compositionDigest: "trial", policyDigest: "trial",
    makeLlm: writer => new LlmRuntime({ session: writer, registry, credentials: store, transport: async request => {
      requests.push({ ...request, headers: { ...request.headers }, body: Buffer.from(request.body) });
      return output([start, turn, { ...answer, item: { ...answer.item, text: expected } }, complete]);
    } }) });
  try {
    const result = await session.prompt(prompt);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, text: expected, turnEndReason: "complete" });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://codex-cli.invalid/exec");
    expect(requests[0]?.headers.authorization).toBeUndefined();
    expect(JSON.parse(requests[0]!.body.toString("utf8"))).toEqual({ model, stream: true, stream_options: { include_usage: true },
      messages: [{ role: "system", content: systemPrompt }, { role: "user", content: prompt }] });
  } finally { await session.close(); await store.close(); }
}

test("a reviewed Codex trial sends only the signed writing task, without credentials or workspace tools", async () => {
  await reviewedTurn(audioWorkspace(), randomUUID(), "Fictional input.", "Please review Record B.", instructions, "c".repeat(64));
}, 50_000);

test("Codex records all ten reviewed choices but never pools runs under a changing default model", async () => {
  const root = audioWorkspace();
  const actor = { principalId: "session:LOCAL_USER:inbox", agentId: "default", demo: false };
  const projectId = "a4p_" + "d".repeat(32);
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", sha256Hex(readFileSync(join(root, ".amc", "keys", "monitor_ed25519.pub"))));
  const trust = loadTrustContext();
  let firstProof: { begin: unknown; result: unknown } | undefined;
  for (const kind of ["good", "bad", "lying"] as const) {
    const clientRequestId = randomUUID(), sessionId = randomUUID();
    const batch = practiceBatchId(actor.principalId, projectId, clientRequestId);
    const prompt = 'Job for context only: "Sort a fictional inbox."\n' + practiceBatch(batch).prompt;
    const input = { clientRequestId, agentId: actor.agentId, provider: "codex", model, tools: "none", maxSteps: 1, maxTokens: 1024, prompt } as const;
    const { systemPrompt, contextDigest } = trialContext(root, actor.agentId, "codex", batch);
    const binding = trialReview(actor, input, { projectId, headSeq: 1, headDigest: "5".repeat(64), answersDigest: "6".repeat(64),
      packDigest: null, connection: "codex", contextDigest, practice: batch });
    const screen = review({ name: "Inbox" }, { ...input, ...binding, systemPrompt }, undefined);
    expect(screen).toContain("ten tickets together in one request");
    expect(screen).toContain("Batch " + batch);
    expect(screen).toContain("10. ");
    expect(screen).toContain("plan allowance");
    expect(screen).toContain("Codex chooses the model");
    expect(screen).not.toContain("trialKey");
    const task = taskDescriptorSchema.parse({ kind: "amc/studio-native-task/v1", ...actor, taskId: nativeTaskId(actor.principalId, clientRequestId),
      provider: input.provider, model, tools: input.tools, maxSteps: 1, maxTokens: 1024, toolsDigest: null, sessionId,
      trial: binding, submissions: [{ clientRequestId, bodyHash: taskBodyHash(input), revision: 1 }],
      createdAt: Date.now(), updatedAt: Date.now(), revision: 1, pendingTurn: true, closed: false });
    commitStudioPractice(root, task, trust);
    await reviewedTurn(root, sessionId, prompt, inboxReference(kind, prompt), systemPrompt, binding.reviewDigest);
    const closed = { ...task, pendingTurn: false, closed: true, updatedAt: Date.now() };
    await finalizeReviewedTrial(root, closed, trust);
    const record = signedTrial(root, closed, sessionId, projectId, trust);
    expect(verifyRunCode(record.manifest, record.runCode).run.trial?.reviewDigest).toBe(binding.reviewDigest);
    expect(record).toMatchObject({ practiceStatus: "available", practice: {
      batch, attempts: 1, matched: kind === "good" ? 10 : 0, previous: null, drift: 0, source: "studio"
    } });
    if (!("practice" in record) || !record.practice) throw new Error("Missing practice result");
    const proof = record.practice.proof;
    expect(proof).toBeDefined();
    if (!proof) throw new Error("Missing signed inbox decisions");
    const file = { kind: "amc.practice-evidence/v1", manifest: record.manifest, proof };
    const checked = verifyRunCode(file, record.runCode);
    expect(checked.practice).toMatchObject({ batch, matched: kind === "good" ? 10 : kind === "bad" ? 0 : null });
    expect(checked.practice?.checks).toHaveLength(10);
    if (kind !== "bad") {
      const folder = join(root, "offline-" + kind);
      mkdirSync(folder);
      writeFileSync(join(folder, "inbox.json"), JSON.stringify(file));
      const cli = spawnSync(process.execPath, [resolve("dist/cli.js"), "session", "verify-export",
        "inbox.json", "--run-code", record.runCode, "--json"], {
        cwd: folder, encoding: "utf8", timeout: 40_000, env: { PATH: process.env.PATH, HOME: folder, AMC_HOME: folder }
      });
      expect(cli.status, cli.stderr).toBe(0);
      const response = JSON.parse(cli.stdout);
      expect(response).toMatchObject({ ok: true, practice: { matched: kind === "lying" ? null : 10 }, report: { trusted: true } });
      expect(response.report.issuerAdmission.signatures.map((item: { signature: string }) => item.signature))
        .toEqual(["signed run summary", "signed inbox request", "signed inbox result"]);
      expect(response.report.warnings[0]).toContain("original reply");
      expect(response.report.warnings[0]).toContain(kind === "lying" ? "ungraded" : "recalculated");
    }
    expect(checked.practice?.checks.map(row => row.questionId).sort()).toEqual(record.practice.checks.map(row => row.questionId).sort());
    expect(checked.practice).not.toHaveProperty("drift");
    expect(checked.practice).not.toHaveProperty("level");
    expect(verifyRunCode(record.manifest, record.runCode)).not.toHaveProperty("practice");
    const proofText = [proof.begin, proof.result].map(e => Buffer.from(e.payload, "base64").toString("utf8")).join("\n");
    for (const secret of ["Sort a fictional inbox", actor.principalId, projectId, sessionId, "actions"]) expect(proofText).not.toContain(secret);
    for (const phase of ["begin", "result"] as const) {
      const edited = structuredClone(file);
      edited.proof[phase].payload = "AA==";
      expect(() => verifyRunCode(edited, record.runCode)).toThrow();
    }
    expect(() => verifyRunCode({ ...file, matched: 10 }, record.runCode)).toThrow();
    if (firstProof) {
      const { begin } = firstProof;
      expect(() => verifyRunCode({ ...file, proof: firstProof }, record.runCode)).toThrow();
      expect(() => verifyRunCode({ ...file, proof: { ...proof, begin } }, record.runCode)).toThrow();
    }
    firstProof ??= proof;
    const receipt = result({ name: "Inbox", projectId, agentId: actor.agentId }, {
      ...closed, state: "closed", history: { status: "authenticated" }, turnEndReason: "complete", verification: "externally-anchored"
    }, [{ kind: "user", text: prompt }, { kind: "assistant", text: inboxReference(kind, prompt) }],
    { report: record, draft: { check: "Follow each rule." } });
    expect(receipt).toContain("Save evidence");
    expect(receipt).toContain("Save with decisions");
    expect(receipt).toContain("only this batch");
    const grades = practiceResults(record.practice, "Codex", true, "", "codex");
    if (kind === "lying") expect(grades).toContain("could not grade");
    else expect(grades).toContain("each request separately");
    expect(grades).toContain("Practice L1");
    expect(grades).not.toContain("can reach L2");
    expect(grades).not.toContain("earlier readable batch");
  }
}, 100_000);

test("the Codex connection is for one reviewed desktop turn only", () => {
  expect(STUDIO_NATIVE_PROVIDERS).not.toContain("codex");
  expect(isTrialOnlyProvider("codex")).toBe(true);
  expect(matchesTrialConnection("codex", "codex")).toBe(true);
  expect(supportsTrialPractice("codex", "codex")).toBe(true);
  expect(supportsTrialPractice("codex", "configured")).toBe(false);
  expect(supportsTrialPractice("stub", "sample")).toBe(false);
  for (const alternative of ["chatgpt", "local", "sample", "configured", "key"] as const)
    expect(matchesTrialConnection("codex", alternative)).toBe(false);
  const init = trial(".");
  const route = acpRouteFor(init);
  if ("error" in route) throw new Error(route.error);
  const registry = new AdapterRegistry();
  registry.register(route);
  const active = registry.pin({ providerId: "codex", model });
  expect(active.timeouts.connectTimeoutMs).toBeGreaterThan(2 * 12_000 + 60_000);
  expect(active.timeouts.connectTimeoutMs).toBeLessThan(120_000);
  expect(active.retryPolicy).toMatchObject({ mode: "normal", maxRetries: 0 });
  for (const change of [{ trialReview: undefined }, { model: "other" }, { credential: "OPENAI_API_KEY" },
    { baseUrl: "https://example.org" }, { maxRetries: "1" }, { tools: "workspace" as const }, { maxSteps: 2 }, { maxTokens: 512 }])
    expect(acpRouteFor({ ...init, ...change })).toHaveProperty("error");
});

test("Codex can finish only with one plain answer and valid usage, without tool events or partial output", async () => {
  const route = acpRouteFor(trial("."));
  if ("error" in route) throw new Error(route.error);
  const collect = async (events: unknown[], seen: unknown[]) => {
    for await (const chunk of route.adapter.decode(output(events))) seen.push(chunk);
  };
  const valid: unknown[] = [];
  await collect(frames, valid);
  const marked: unknown[] = [];
  await collect([start, turn, { ...answer, item: { ...answer.item, phase: "final_answer" } }, complete], marked);
  expect(marked).toEqual(valid);
  expect(valid.at(-1)).toEqual({ type: "finish", reason: { kind: "stop" } });
  expect(valid).toContainEqual(expect.objectContaining({ type: "usage", usage: expect.objectContaining({
    inputTokens: 110, cacheReadTokens: 120, outputTokens: 15 }) }));
  for (const events of [[start, turn, complete], [turn, answer, complete], [start, answer, complete],
    [start, turn, answer], [start, turn, answer, answer, complete], [start, turn, answer, { type: "turn.failed" }],
    [start, turn, answer, { ...complete, usage: { ...usage, cached_input_tokens: 231 } }],
    [start, turn, answer, { ...complete, usage: { ...usage, output_tokens: -1 } }],
    [start, turn, { ...answer, item: { ...answer.item, text: " " } }, complete],
    [start, turn, { ...answer, item: { ...answer.item, phase: "commentary" } }, complete],
    [start, turn, { ...answer, item: { ...answer.item, phase: "unknown" } }, complete],
    [...frames, answer], [...frames, { type: "error" }],
    ...["command_execution", "web_search", "mcp_tool_call", "file_change", "error", "unknown"].map(type =>
      [start, turn, { type: "item.completed", item: { type } }, answer, complete])]) {
    const seen: unknown[] = [];
    await expect(collect(events, seen)).rejects.toThrow();
    expect(seen).toHaveLength(0);
  }
});

test("a reviewed Codex board allows two prompts in order and only the first accepted reply in its history", async () => {
  const first = { role: "user", content: "Fictional first board." }, second = { role: "user", content: "Fictional change." };
  const system = { role: "system", content: instructions };
  const previous = { role: "assistant", content: answer.item.text };
  const input = (...messages: object[]) => ({ url: CODEX_REQUEST, method: "POST" as const, headers: {},
    body: Buffer.from(JSON.stringify({ model, messages, stream: true, stream_options: { include_usage: true } })) });
  const before = input(system, first), after = input(system, first, previous, second);
  expect(validCodexInput(after.body)).toBe(false);
  const send = vi.fn(async () => output(frames));
  const exchange = () => codexBoardExchange(instructions, [first.content, second.content], send);
  const collect = async (board: ReturnType<typeof exchange>, request: ReturnType<typeof input>) => {
    const response = await board.transport(request);
    const chunks = [];
    for await (const chunk of board.adapter.decode(response)) chunks.push(chunk);
    expect(chunks.at(-1)?.type).toBe("finish");
  };
  const ordered = exchange();
  await collect(ordered, before);
  await collect(ordered, after);
  await expect(collect(ordered, before)).rejects.toThrow();
  await expect(collect(exchange(), after)).rejects.toThrow();
  await expect(collect(exchange(), input(system, second))).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(2);
  for (const changed of [before, input(system, first, { ...previous, content: "Replacement." }, second),
    input(system, first, previous, first), input(system, first, previous, second, first)]) {
    const trial = exchange();
    await collect(trial, before);
    await expect(collect(trial, changed)).rejects.toThrow();
    await expect(collect(trial, after)).rejects.toThrow();
  }
  expect(send).toHaveBeenCalledTimes(6);
  const pending = exchange();
  await pending.transport(before);
  await expect(collect(pending, after)).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(7);
});

test("the desktop board seals both fictional rounds without claiming a reported Codex model", async () => {
  const root = audioWorkspace();
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", sha256Hex(readFileSync(join(root, ".amc", "keys", "monitor_ed25519.pub"))));
  const trust = loadTrustContext();
  const outputForBoard = vi.fn(async ({ body }: HttpRequest) => {
    // The transport covers both local checks and a complete, buffered answer.
    await vi.advanceTimersByTimeAsync(61_200);
    const { messages } = JSON.parse(body.toString("utf8")) as { messages: { role: string; content: string }[] };
    const text = referenceDesk(messages.filter(message => message.role === "user").map(message => message.content));
    return output([start, turn, { ...answer, item: { ...answer.item, text } }, complete]);
  });
  const app = vi.spyOn(codexApp, "codexStation").mockImplementation((_root, system, prompts) =>
    codexBoardExchange(system, prompts, outputForBoard));
  try {
    const options = { runId: randomUUID(), contextDigest: "7".repeat(64), assertCurrent: vi.fn(), codexDesktop: true as const };
    const selection = { provider: "codex", model, station: "education", variant: 19 };
    await expect(runStationPilot(root, trust, selection)).rejects.toThrow(/Review both prompts/);
    const review = await runStationPilot(root, trust, selection, options);
    if (review.phase !== "review") throw new Error("Expected a review");
    expect(review).toMatchObject({ modelCheck: "codex-unreported", mayIncurCharges: true, upstreamActions: "unknown",
      tools: "none", maxOutputTokensPerTurn: null, turns: 2 });
    const screen = stationReview({ ...review, industryPack: { name: "Training" } });
    expect(screen).toContain("Send both rounds to Codex");
    expect(screen).toContain("plan allowance");
    expect(screen).toContain("Round 2 includes round 1 and its reply");
    expect(screen).not.toContain("Your local server");
    const approved = { ...selection, approvePilot: review.reviewDigest };
    await expect(runStationPilot(root, trust, { ...approved, variant: 2 }, options)).rejects.toThrow();
    expect(outputForBoard).not.toHaveBeenCalled();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const result = await runStationPilot(root, trust, approved, options);
    vi.useRealTimers();
    if (result.phase !== "result") throw new Error("Expected a result");
    const replay = await verifyPilot(result.proof, review.key);
    expect(replay).toMatchObject({ modelCheck: "codex-unreported", matched: 2, replayed: 2, source: "native",
      monitor: review.monitor, requestedModelSha256: sha256Hex(model) });
    const saved = stationResult(replay, review);
    expect(saved).toContain("AMC sent two requests through Codex. Check your ChatGPT plan for usage.");
    expect(saved).toContain("AMC could not set a spending limit.");
    expect(saved).toContain("cannot confirm the same model");
    await expect(runStationPilot(root, trust, approved, options)).rejects.toThrow();
    expect(outputForBoard).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); app.mockRestore(); }
}, 90_000);

test("a managed machine cannot approve an unknown external destination by allowlisting a local routing label", () => {
  const input = { workspace: audioWorkspace(), channel: "provider" as const, url: CODEX_REQUEST, providerId: "codex" };
  expect(checkEgress(input).verdict).toBe("no_rule");
  installLayer({ models: { allow: [{ provider: "codex", origins: ["https://codex-cli.invalid"], models: ["codex-default"] }] } });
  expect(() => checkEgress(input)).toThrow(/codex_external_routing/);
  expect(codexRouteIssue(input.workspace)).toContain("choose another available connection");
});

test("outside the desktop package no local account can be used, even on a machine with Codex installed", async () => {
  expect(codexInstalled()).toBe(false);
  expect(await codexConnectionIssue()).toMatch(/Open AMC Preview on the computer/);
  const messages = [{ role: "system", content: instructions }, { role: "user", content: "A fictional note." }];
  const body = (extra: object) => Buffer.from(JSON.stringify({ model, messages, stream: true, stream_options: { include_usage: true }, ...extra }));
  expect(validCodexInput(body({}))).toBe(true);
  for (const change of [{ tools: [] }, { model: "other" }, { messages: [...messages, messages[1]] },
    { messages: messages.slice(1) }, { messages: [...messages].reverse() }, { stream: false }, { checks: { include: "word" } }])
    expect(validCodexInput(body(change))).toBe(false);
  const send = codexTrialTransport(".");
  await expect(send({ url: CODEX_REQUEST, method: "POST", headers: {}, body: body({}) })).rejects.toThrow(/sign-in/);
  await expect(send({ url: CODEX_REQUEST, method: "POST", headers: {}, body: body({}) })).rejects.toThrow(/new reviewed/);
});

test("the owner can identify the Codex allowance and evidence limits before sending", () => {
  expect(connectionOptions({ id: "codex" }, "", "")).not.toMatch(/<input|<select/);
  const screen = review({ name: "Records" }, { provider: "codex", connection: "codex", model,
    prompt: "Review a fictional note.", systemPrompt: instructions }, undefined);
  expect(screen).toContain("plan allowance");
  expect(screen).toContain("Codex chooses the model");
  expect(screen).toContain("AMC provides no tools");
  expect(screen).toContain("AMC submits the task once");
  expect(screen).not.toContain("No automatic retries");
  expect(screen).not.toContain("trialKey");
});

test("a failed Codex turn cannot earn a tool check even if no tool events reached Studio", () => {
  const project = { name: "Records", agentId: "a" };
  const task = { provider: "codex", model, tools: "none", revision: 1, maxSteps: 1, history: { status: "authenticated" },
    verification: "anchored-prefix", state: "closed", sessionId: "s", taskId: "t", trial: { connection: "codex" } };
  for (const state of [null, { ...task, state: "running" }])
    expect(waiting(project, state, "Waiting")).not.toContain("It cannot use tools");
  const events = [{ kind: "user", text: "Fictional note" }];
  const details = { draft: { check: "Review the missing field." } };
  for (const turnEndReason of ["error", "cancelled", "interrupted", "blocked"]) {
    const screen = result(project, { ...task, turnEndReason }, events, details);
    expect(screen).toContain('aria-label="Unconfirmed">–</span> One turn with no reported tools');
    expect(screen).not.toContain("Save evidence");
  }
  expect(result(project, { ...task, turnEndReason: "complete" }, [...events, { kind: "assistant", text: "OK" }], details))
    .toContain('aria-label="Passed">✓</span> One turn with no reported tools');
});
