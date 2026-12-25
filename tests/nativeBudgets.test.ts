import { fork, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import YAML from "yaml";
import { SessionService } from "../src/session/sessionService.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { openLedger } from "../src/ledger/ledger.js";
import { acceptUnknownUsageAsync, budgetUsageSnapshot, requestTokenCeiling, budgetsPath, evaluateBudgetStatus, loadBudgetsConfig, signBudgetsConfig, verifyBudgetsConfigSignature } from "../src/budgets/budgets.js";
import { measuredUsage, NATIVE_BUDGET_RESERVATION } from "../src/budgets/nativeBudgetUsage.js";
import { nativeUnknownUsageNotice } from "../src/budgets/nativeBudgetAdmission.js";
import { recordedAiFailure } from "../src/llm/aiFailures.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import { anthropicAdapter } from "../src/llm/providers/anthropicAdapter.js";
import type { LlmAdapter } from "../src/llm/adapter/adapterTypes.js";
import type { CredentialsService } from "../src/credentials/credentialsService.js";
import { anthropicTextStream, errorResponse, okStream, stubUpstream, refusingUpstream } from "./helpers/llmStubUpstream.js";
import { ToolRegistry, defineTool } from "../src/tools/toolRegistry.js";
import { ToolPipeline } from "../src/tools/toolPipeline.js";
import { budgetGuard } from "../src/tools/guards/policyGuards.js";
import { toolEvidenceFor } from "../src/tools/toolEvidence.js";
import { agentToolset } from "../src/agent/agentToolset.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { liveNativeFailureGuidance, projectNativeRunDiagnostics } from "../src/agent/nativeFailureGuidance.js";
import { initWorkspaceWithoutActionPolicy } from "./helpers/actionPolicyFixtures.js";

let workspace: string;
const sessions: SessionService[] = [];
const credentials: CredentialsService = {
  resolve: () => null, describe: () => ({ configured: false, source: null, writable: false }),
  set: async () => { throw new Error("unused"); }, unset: async () => false
};
beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "amc-native-budgets-"));
  initWorkspaceWithoutActionPolicy({ workspacePath: workspace, trustBoundaryMode: "isolated" }); // AXR-02 "not configured": never had an Action Policy; this file is not about it.
});
afterEach(() => {
  for (const session of sessions.splice(0)) { try { session.close({ reason: "completed" }); } catch { /* fixture teardown */ } }
  rmSync(workspace, { recursive: true, force: true });
});
function session(agentId = "default", backend?: "sqlite" | "jsonl") {
  const value = new SessionService(workspace, backend ? openSessionEventStore(workspace, backend) : undefined); sessions.push(value);
  value.open({ agentId, harnessVersion: "budget-test", compositionDigest: "budget-test", policyDigest: "budget-test" });
  const prompt = value.recordSystemPrompt("Budget fixture");
  value.startTurn({ trigger: "user" }); value.recordUserMessage("Read a fixture"); value.startStep();
  return { value, spec: { providerId: "fixture", model: "fixture", params: { max_tokens: 20, stream: true }, systemPromptEventId: prompt.eventId, tools: null } };
}
function runtime(value: SessionService, upstream: ReturnType<typeof stubUpstream>, adapter: LlmAdapter = anthropicAdapter, providerId = "fixture") {
  const registry = new AdapterRegistry();
  registry.register({ providerId, models: ["fixture"], adapter, baseUrl: "https://fixture.invalid", credentialRef: null });
  return new LlmRuntime({ session: value, registry, credentials, transport: upstream.transport });
}
/** A request whose body names no output limit: AMC cannot bound its usage, so unknown usage from it still blocks. */
const unbounded = <T extends { params: Record<string, unknown> }>(spec: T): T => ({ ...spec, params: { stream: true } });
const ceilings = () => {
  const ledger = openLedger(workspace);
  try {
    return ledger.getAllEvents().map(row => JSON.parse(row.meta_json) as Record<string, unknown>)
      .filter(meta => meta.auditType === NATIVE_BUDGET_RESERVATION && meta.kind === "llm").map(meta => meta.tokenCeiling);
  } finally { ledger.close(); }
};
const refusedConnection = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:11434"), { code: "ECONNREFUSED" }) });
const response = () => okStream(anthropicTextStream({ text: ["done"], inputTokens: 10, outputTokens: 3, cacheReadTokens: 2 }));
async function drain(stream: AsyncIterable<unknown>) { for await (const _ of stream) { /* consume */ } }
function limits(edit: (config: ReturnType<typeof loadBudgetsConfig>) => void) {
  const config = loadBudgetsConfig(workspace); edit(config);
  writeFileSync(budgetsPath(workspace), YAML.stringify(config)); signBudgetsConfig(workspace);
}
function pipeline(value: SessionService, record = true) {
  let executed = 0;
  const registry = new ToolRegistry();
  registry.define(defineTool({ name: "read", actionClass: "READ_ONLY", description: "fixture read", body: () => { executed++; return { ok: true, output: "read" }; } }));
  registry.define(defineTool({ name: "failed", actionClass: "WRITE_LOW", description: "fixture failure", body: () => { executed++; throw new Error("body failed"); } }));
  registry.guard("budgets", budgetGuard(workspace, value.sessionId));
  registry.guard("fixture-deny", execution => execution.arguments.deny ? "fixture denied" : undefined);
  return { registry, get executed() { return executed; }, pipeline: new ToolPipeline({ workspace, registry,
    ...(record ? { record: (execution: Parameters<typeof toolEvidenceFor>[0], outcome: Parameters<typeof toolEvidenceFor>[1]) => { for (const row of toolEvidenceFor(execution, outcome)) value.recordProjectedEvidence(row); } } : {}) }) };
}

describe("AMC-1534 native budget admissions and signed accounting", () => {
  test("the CLI toolset binds its session after construction and resolves a changed writer for each dispatch", async () => {
    writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
    mkdirSync(join(workspace, "workspace")); writeFileSync(join(workspace, "workspace", "read.txt"), "late bound");
    let bound: SessionService | undefined;
    const current = () => { if (!bound) throw new Error("workspace tools have no native session writer"); return bound; };
    // Same lazy getter and recorder seam used by the production CLI for fresh,
    // resumed and forked sessions. Construction must not resolve this getter.
    const tools = agentToolset({ workspace, agentId: "default", get sessionId() { return current().sessionId; },
      recorder: { recordProjectedEvidence: row => current().recordProjectedEvidence(row) } });
    try {
      const first = session(); bound = first.value;
      const input = { name: "fs.read", agentId: "default", arguments: { path: "workspace/read.txt" }, requestedMode: "EXECUTE" as const };
      expect((await tools.pipeline.execute(input)).ok).toBe(true);
      const second = session(); bound = second.value;
      expect((await tools.pipeline.execute(input)).ok).toBe(true);
      const ledger = openLedger(workspace);
      try {
        const admitted = ledger.getAllEvents().map(row => JSON.parse(row.meta_json) as Record<string, unknown>)
          .filter(meta => meta.auditType === NATIVE_BUDGET_RESERVATION);
        expect(admitted.map(meta => meta.nativeSessionId)).toEqual([first.value.sessionId, second.value.sessionId]);
      } finally { ledger.close(); }
      expect(budgetUsageSnapshot(workspace, "default").daily.toolExecutes.READ_ONLY).toBe(2);
      expect(budgetUsageSnapshot(workspace, "default").daily.toolPending.READ_ONLY).toBe(0);
    } finally { tools.close(); }
  });

  test("reads a live JSONL native session read-only and reconciles its SQLite budget journal", async () => {
    const { value, spec } = session("default", "jsonl"); const upstream = stubUpstream([response]);
    await drain(runtime(value, upstream).stream(spec));
    const usage = budgetUsageSnapshot(workspace, "default");
    expect(usage.daily.llmRequests).toBe(1); expect(usage.daily.llmTokens).toBe(15);
    expect(usage.daily.llmPendingRequests).toBe(0);
    expect(JSON.parse(readFileSync(join(workspace, ".amc", "session-store.json"), "utf8")).backend).toBe("jsonl");
  });

  test("counts native requests once, attributes the signed session owner, includes cache tokens and distinguishes preparations", async () => {
    const { value, spec } = session("root-agent"); const upstream = stubUpstream([response]); const llm = runtime(value, upstream);
    await drain(llm.stream(spec)); await drain(llm.stream(spec)); llm.prepare(spec);
    const used = budgetUsageSnapshot(workspace, "root-agent");
    expect(used.daily.llmRequests).toBe(2); expect(used.daily.llmPreparedRequests).toBe(3);
    expect(used.daily.llmTokens).toBe(30); expect(used.daily.llmTokenUsageComplete).toBe(true);
    expect(used.daily.llmCostUsd).toBe(0); expect(used.daily.llmCostUsageComplete).toBe(false);
    expect(used.daily.unknownLlmCostRequests).toBe(2); expect(used.daily.llmPendingRequests).toBe(0);
    expect(budgetUsageSnapshot(workspace, "default").daily.llmRequests).toBe(0);
  });

  test("blocks the next provider dispatch at the request limit before transport", async () => {
    limits(config => { config.budgets.perAgent.default!.daily.maxLlmRequests = 1; });
    const { value, spec } = session(); const upstream = stubUpstream([response]); const llm = runtime(value, upstream);
    await drain(llm.stream(spec)); await expect(drain(llm.stream(spec))).rejects.toThrow("request budget exhausted");
    expect(upstream.sent).toHaveLength(1);
    expect(budgetUsageSnapshot(workspace, "default").daily.llmRequests).toBe(1);
  });

  test("labels AMC's own budget refusals AMC_NATIVE_BUDGET_REFUSED, never provider QUOTA (P0-59)", async () => {
    const refusalCode = (value: SessionService) => value.readEvents().filter(row => row.event_type === "request/failure")
      .map(row => JSON.parse(row.meta_json) as { failure: { code: string }; dispatchAttempted?: boolean }).at(-1)!;
    // The daily request budget.
    limits(config => { config.budgets.perAgent.default!.daily.maxLlmRequests = 1; });
    const exhausted = session(); const upstream = stubUpstream([response]); const llm = runtime(exhausted.value, upstream);
    await drain(llm.stream(exhausted.spec));
    const refused = await drain(llm.stream(exhausted.spec)).then(() => null, (error: unknown) => error);
    expect(liveNativeFailureGuidance(refused).code).toBe("AMC_NATIVE_BUDGET_REFUSED");
    expect(refusalCode(exhausted.value)).toMatchObject({ failure: { code: "AMC_NATIVE_BUDGET_REFUSED" }, dispatchAttempted: false });
    const diagnostics = projectNativeRunDiagnostics(exhausted.value.readEvents(), exhausted.value.sessionId);
    expect(diagnostics.map(row => row.guidance.code)).toEqual(["AMC_NATIVE_BUDGET_REFUSED"]);
    expect(diagnostics[0]!.guidance.summary).not.toMatch(/provider/i);
    // Unknown token usage from an earlier failed dispatch that AMC cannot bound.
    limits(config => { config.budgets.perAgent.default!.daily.maxLlmRequests = 100; });
    const unknown = session(); const failing = runtime(unknown.value, refusingUpstream(new Error("socket failed")));
    await expect(drain(failing.stream(unbounded(unknown.spec)))).rejects.toThrow();
    await expect(drain(failing.stream(unknown.spec))).rejects.toThrow("cannot tell what they cost");
    expect(refusalCode(unknown.value)).toMatchObject({ failure: { code: "AMC_NATIVE_BUDGET_REFUSED" }, dispatchAttempted: false });
  });

  test("blocks the next provider dispatch at the known token threshold and leaves unpriced cost explicit", async () => {
    limits(config => { config.budgets.perAgent.default!.daily.maxLlmTokens = 15; });
    const { value, spec } = session(); const upstream = stubUpstream([response]); const llm = runtime(value, upstream);
    await drain(llm.stream(spec)); await expect(drain(llm.stream(spec))).rejects.toThrow("token budget exhausted");
    expect(upstream.sent).toHaveLength(1);
    expect(budgetUsageSnapshot(workspace, "default").daily.llmCostUsageComplete).toBe(false);
  });

  test("keeps unbounded unknown transport usage unknown and prevents a later spend", async () => {
    const { value, spec } = session(); const upstream = refusingUpstream(new Error("socket failed")); const llm = runtime(value, upstream);
    await expect(drain(llm.stream(unbounded(spec)))).rejects.toThrow();
    const usage = budgetUsageSnapshot(workspace, "default");
    expect(usage.daily.llmRequests).toBe(1); expect(usage.daily.llmTokens).toBe(0);
    expect(usage.daily.llmTokenUsageComplete).toBe(false); expect(usage.daily.unknownLlmTokenRequests).toBe(1);
    await expect(drain(llm.stream(spec))).rejects.toThrow("cannot tell what they cost");
    expect(upstream.sent).toHaveLength(1);
    const failed = value.readEvents().find(row => row.event_type === "request/failure")!;
    expect(JSON.parse(failed.meta_json).usage).toMatchObject({ reported: false, complete: false });
  });

  test("H-01: a request whose connection never opened costs nothing and does not lock the agent", async () => {
    const { value, spec } = session(); const llm = runtime(value, refusingUpstream(refusedConnection()));
    await expect(drain(llm.stream(spec))).rejects.toThrow();
    const failed = value.readEvents().find(row => row.event_type === "request/failure")!;
    expect(JSON.parse(failed.meta_json)).toMatchObject({ dispatchAttempted: true, connectFailed: "ECONNREFUSED" });
    // QA M-08: the read-back names the address that did not answer.
    expect(projectNativeRunDiagnostics(value.readEvents(), value.sessionId)[0]).toMatchObject({ guidance: { code: "TRANSPORT" }, origin: "https://fixture.invalid" });
    const usage = budgetUsageSnapshot(workspace, "default");
    expect(usage.daily.llmRequests).toBe(1); expect(usage.daily.llmTokens).toBe(0);
    expect(usage.daily.unknownLlmTokenRequests).toBe(0); expect(usage.daily.blockingUnknownLlmTokenRequests).toBe(0);
    const upstream = stubUpstream([response]);
    await drain(runtime(value, upstream).stream(spec));
    expect(upstream.sent).toHaveLength(1);
    expect(evaluateBudgetStatus(workspace, "default")).toMatchObject({ ok: true, next: [] });
  });

  test("H-01: a request cut off after it was sent counts at its upper estimate, and a real token cap still stops the agent", async () => {
    const { value, spec } = session(); const llm = runtime(value, refusingUpstream(new Error("socket failed")));
    await expect(drain(llm.stream(spec))).rejects.toThrow();
    const [ceiling] = ceilings() as number[];
    expect(ceiling).toBeGreaterThan(4096 + 20);
    const usage = budgetUsageSnapshot(workspace, "default");
    expect(usage.daily.llmTokens).toBe(ceiling); expect(usage.daily.unknownLlmTokenRequests).toBe(1);
    expect(usage.daily.blockingUnknownLlmTokenRequests).toBe(0); expect(usage.daily.llmTokenUsageComplete).toBe(false);
    // The person goes on working after the failure...
    const upstream = stubUpstream([response]);
    await drain(runtime(value, upstream).stream(spec));
    expect(upstream.sent).toHaveLength(1);
    // ...and a real limit still stops the agent, counting the estimate (ceiling + the 15 measured tokens).
    limits(config => { config.budgets.perAgent.default!.daily.maxLlmTokens = ceiling + 15; });
    await expect(drain(runtime(value, upstream).stream(spec))).rejects.toThrow(`native model token budget exhausted: ${ceiling + 15} of ${ceiling + 15} tokens counted today`);
    expect(upstream.sent).toHaveLength(1);
  });

  test.each(["chatgpt", "helper-codex"])("a stopped answer from %s, which takes no length from AMC, does not refuse the next question", async providerId => {
    const { value, spec } = session(); const free = { ...unbounded(spec), providerId };
    const cut = runtime(value, refusingUpstream(new Error("the person pressed Stop")), anthropicAdapter, providerId);
    await expect(drain(cut.stream(free))).rejects.toThrow();
    const [assumed] = ceilings() as number[];
    expect(assumed).toBeGreaterThan(50_000);
    expect(budgetUsageSnapshot(workspace, "default").daily).toMatchObject({ llmTokens: assumed, unknownLlmTokenRequests: 1,
      blockingUnknownLlmTokenRequests: 0, llmTokenUsageComplete: false });
    const upstream = stubUpstream([response]);
    await drain(runtime(value, upstream, anthropicAdapter, providerId).stream(free));
    expect(upstream.sent).toHaveLength(1);
    // The size is assumed, so the day's limit still ends a row of stopped answers.
    limits(config => { config.budgets.perAgent.default!.daily.maxLlmTokens = assumed + 15; });
    await expect(drain(runtime(value, upstream, anthropicAdapter, providerId).stream(free))).rejects.toThrow("native model token budget exhausted");
    expect(upstream.sent).toHaveLength(1);
  });

  test("a person reads which limit refused a question", async () => {
    const why = async (edit: Parameters<typeof limits>[0], question = (spec: ReturnType<typeof session>["spec"]) => spec) => {
      limits(edit);
      const { value, spec } = session();
      await expect(drain(runtime(value, stubUpstream([response])).stream(question(spec)))).rejects.toThrow();
      const { failure } = JSON.parse(value.readEvents().find(row => row.event_type === "request/failure")!.meta_json);
      return recordedAiFailure(false, failure.code, failure.message);
    };
    const first = session();
    await drain(runtime(first.value, stubUpstream([response])).stream(first.spec));
    const agent = (config: ReturnType<typeof loadBudgetsConfig>) => config.budgets.perAgent.default!;
    expect(await why(config => { agent(config).daily.maxLlmRequests = 1; })).toBe("DAY_LIMIT");
    expect(await why(config => { agent(config).daily.maxLlmRequests = 500; agent(config).perMinute.maxLlmTokens = 15; })).toBe("MINUTE_LIMIT");
    expect(await why(config => { agent(config).perMinute.maxLlmTokens = 200_000; agent(config).daily.maxLlmTokens = 15; })).toBe("DAY_LIMIT");
    expect(await why(config => { agent(config).daily.maxLlmTokens = 5_000_000; agent(config).daily.maxCostUsd = 5; })).toBe("NO_PRICE");
    limits(config => { agent(config).daily.maxCostUsd = null; });
    const cut = session();
    await expect(drain(runtime(cut.value, refusingUpstream(new Error("socket failed"))).stream(unbounded(cut.spec)))).rejects.toThrow();
    expect(await why(() => {})).toBe("SIZE_UNKNOWN");
  });

  test("H-01: budgets status reports the unknown-usage block, and the signed acceptance lets the person continue", async () => {
    const { value, spec } = session(); const llm = runtime(value, refusingUpstream(new Error("socket failed")));
    await expect(drain(llm.stream(unbounded(spec)))).rejects.toThrow();
    const blocked = evaluateBudgetStatus(workspace, "default");
    expect(blocked.ok).toBe(false);
    expect(blocked.reasons).toEqual(["new model requests are refused: 1 earlier request(s) ended without a usage report and with no upper estimate to count instead (no output limit was set, or the record is older)"]);
    expect(blocked.next.join("\n")).toContain("amc budgets reset --agent default --accept-unknown");
    await expect(acceptUnknownUsageAsync(workspace, "default")).resolves.toMatchObject({ entry: "default" });
    expect(loadBudgetsConfig(workspace).budgets.perAgent.default!.daily.maxLlmTokens).toBe(5_000_000);
    expect(evaluateBudgetStatus(workspace, "default")).toMatchObject({ ok: true, next: [] });
    const upstream = stubUpstream([response]);
    await drain(runtime(value, upstream).stream(spec));
    expect(upstream.sent).toHaveLength(1);
    expect(budgetUsageSnapshot(workspace, "default").daily.unknownLlmTokenRequests).toBe(1);
  });

  test("the acceptance refuses a budgets file that no longer matches its signature, and leaves it unsigned", async () => {
    const config = loadBudgetsConfig(workspace); config.budgets.perAgent.default!.perMinute.maxLlmTokens = 999_999_999;
    writeFileSync(budgetsPath(workspace), YAML.stringify(config));
    await expect(acceptUnknownUsageAsync(workspace, "default")).rejects.toThrow("does not match its signature (digest mismatch), so nothing was signed. Run amc budgets verify");
    expect(verifyBudgetsConfigSignature(workspace)).toMatchObject({ valid: false, reason: "digest mismatch" });
    expect(readFileSync(budgetsPath(workspace), "utf8")).not.toContain("acceptUnknownUsageBefore");
  });

  test("the acceptance refuses when signing it would change a second field", async () => {
    // A signed file where another agent's entry is a YAML alias of the default entry: setting the field changes both.
    const signed = readFileSync(budgetsPath(workspace), "utf8").replace(/^ {4}default:/m, "    default: &shared");
    writeFileSync(budgetsPath(workspace), `${signed.trimEnd()}\n    other: *shared\n`); signBudgetsConfig(workspace);
    expect(loadBudgetsConfig(workspace).budgets.perAgent.other).toBeDefined();
    const before = readFileSync(budgetsPath(workspace));
    await expect(acceptUnknownUsageAsync(workspace, "default")).rejects.toThrow("would change more than budgets.perAgent.default.acceptUnknownUsageBefore");
    expect(readFileSync(budgetsPath(workspace)).equals(before)).toBe(true);
    expect(verifyBudgetsConfigSignature(workspace).valid).toBe(true);
  });

  test("H-01: gateway rows: a refused upstream connection and a 401 do not block; a cut-off request blocks even with an estimate on its row", () => {
    const write = (sessionId: string, rows: [eventType: "llm_request" | "llm_response" | "gateway", meta: Record<string, unknown>][]) => {
      const ledger = openLedger(workspace);
      try {
        ledger.startSession({ sessionId, runtime: "amc", binaryPath: "fixture", binarySha256: "a".repeat(64) });
        for (const [eventType, meta] of rows) ledger.appendEvidence({ sessionId, runtime: "amc", eventType, inline: true, payload: JSON.stringify(meta), meta: { agentId: "default", ...meta } });
        ledger.sealSession(sessionId);
      } finally { ledger.close(); }
    };
    write("gateway-fixture", [["llm_request", { request_id: "down" }], ["gateway", { stage: "request_error", request_id: "down", status: 502, connectFailed: "ECONNREFUSED" }],
      ["llm_request", { request_id: "denied" }], ["llm_response", { request_id: "denied", statusCode: 401 }]]);
    expect(budgetUsageSnapshot(workspace, "default").daily).toMatchObject({ llmRequests: 2, blockingUnknownLlmTokenRequests: 0 });
    // The client wrote a gateway request's body, so an estimate on its row is never used: cut off, or answered without
    // usage, it blocks, and the refusal says why in words.
    write("gateway-fixture-2", [["llm_request", { request_id: "cut", tokenCeiling: 5000 }], ["llm_request", { request_id: "quiet", tokenCeiling: 700 }],
      ["llm_response", { request_id: "quiet", statusCode: 200 }]]);
    expect(budgetUsageSnapshot(workspace, "default").daily).toMatchObject({ llmRequests: 4, llmTokens: 0, unknownLlmTokenRequests: 3, blockingUnknownLlmTokenRequests: 2 });
    expect(evaluateBudgetStatus(workspace, "default").reasons).toEqual(["new model requests are refused: 2 earlier request(s) ended without a usage report and with no upper estimate to count instead (no output limit was set, or the record is older)"]);
  });

  test("an upper estimate is taken only for a body whose fields all bound its output", () => {
    const ceiling = (body: unknown) => requestTokenCeiling(Buffer.from(JSON.stringify(body)));
    const bounded = { model: "m", messages: [{ role: "user", content: "hi" }], max_tokens: 16, stream: true };
    expect(ceiling(bounded)).toBe(Buffer.byteLength(JSON.stringify(bounded)) + 4096 + 16);
    expect(ceiling({ ...bounded, n: 1, prompt_cache_key: "amc:x", prompt_cache_retention: "in_memory" })).not.toBeNull();
    // Each refusal: more than one answer, an unknown field, a stored or remote source, thinking of no stated size.
    expect(ceiling({ ...bounded, n: 50 })).toBeNull();
    expect(ceiling({ ...bounded, best_of: 20, n: 20 })).toBeNull();
    expect(ceiling({ contents: [], generationConfig: { maxOutputTokens: 16, candidateCount: 8 } })).toBeNull();
    expect(ceiling({ contents: [], generationConfig: { maxOutputTokens: 16, thinkingConfig: { thinkingBudget: -1 } } })).toBeNull();
    expect(ceiling({ contents: [], generationConfig: { maxOutputTokens: 16, responseModalities: ["AUDIO"] } })).toBeNull();
    expect(ceiling({ ...bounded, logit_bias: {} })).toBeNull();
    expect(ceiling({ model: "m", options: { num_predict: 16, num_keep: 4 }, messages: [] })).toBeNull();
    expect(ceiling({ previous_response_id: "resp_abc", max_output_tokens: 16 })).toBeNull();
    expect(ceiling({ contents: [], cachedContent: "cachedContents/x", generationConfig: { maxOutputTokens: 16 } })).toBeNull();
    expect(ceiling({ model: "m", max_tokens: 16, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://x/y.png" } }] }] })).toBeNull();
    expect(ceiling({ contents: [{ parts: [{ fileData: { fileUri: "gs://b/f.pdf" } }] }], generationConfig: { maxOutputTokens: 16 } })).toBeNull();
    expect(ceiling({ model: "m", max_tokens: 16, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA" } }] }] })).not.toBeNull();
  });

  test("smoke H-2: the unknown-usage refusal counts the blocking requests and names the documented recovery", async () => {
    expect(nativeUnknownUsageNotice(workspace, "default")).toBeNull();
    const { value, spec } = session(); const llm = runtime(value, refusingUpstream(new Error("socket failed")));
    await expect(drain(llm.stream(unbounded(spec)))).rejects.toThrow();
    const refusal = drain(llm.stream(spec));
    await expect(refusal).rejects.toThrow("1 earlier model request(s) for agent default ended without a usage report");
    await expect(refusal).rejects.toThrow("then run: amc budgets reset --agent default --accept-unknown");
    expect(nativeUnknownUsageNotice(workspace, "default")).toMatch(/^1 earlier model request\(s\) for agent default ended without a usage report.*until the local budget day ends/);
    limits(config => { config.budgets.perAgent.default!.unknownTokenUsage = "ALLOW_WITH_WARNING"; });
    expect(nativeUnknownUsageNotice(workspace, "default")).toBeNull();
  });

  test.each([401, 403, 429])("protocol refusal %s consumes a request but does not invent token usage or prevent a bounded retry", async status => {
    const { value, spec } = session(); const upstream = stubUpstream([() => errorResponse(status, { error: { message: "provider refused" } }), response]);
    const llm = runtime(value, upstream);
    await expect(drain(llm.stream(spec))).rejects.toThrow();
    await drain(llm.stream(spec));
    const usage = budgetUsageSnapshot(workspace, "default");
    expect(upstream.sent).toHaveLength(2); expect(usage.daily.llmRequests).toBe(2);
    expect(usage.daily.unknownLlmTokenRequests).toBe(1); expect(usage.daily.blockingUnknownLlmTokenRequests).toBe(0);
    expect(usage.daily.llmTokenUsageComplete).toBe(false);
  });

  test("retains partial usage on a failed stream and counts it at no less than the request's upper estimate", async () => {
    const { value, spec } = session(); const upstream = stubUpstream([response]);
    const adapter: LlmAdapter = { ...anthropicAdapter, decode: async function* () {
      yield { type: "usage", usage: { inputTokens: 2, outputTokens: 3, cacheReadTokens: 4, cacheWriteTokens: 5, reasoningTokens: 2 } };
      yield { type: "finish", reason: { kind: "error", failure: { message: "stream failed", code: "TRANSPORT" } } };
    } };
    const llm = runtime(value, upstream, adapter);
    await expect(drain(llm.stream(spec))).rejects.toThrow("stream failed");
    const failed = value.readEvents().find(row => row.event_type === "request/failure")!;
    expect(JSON.parse(failed.meta_json).usage).toMatchObject({ reported: true, complete: false, inputTokens: 2, outputTokens: 3 });
    // The partial report is below the request's upper estimate, so the estimate is what counts (H-01: not a lock-out).
    expect(budgetUsageSnapshot(workspace, "default").daily.llmTokens).toBe(ceilings()[0]);
    expect(budgetUsageSnapshot(workspace, "default").daily.blockingUnknownLlmTokenRequests).toBe(0);
    limits(config => { config.budgets.perAgent.default!.unknownTokenUsage = "ALLOW_WITH_WARNING"; });
    await drain(runtime(value, upstream).stream(spec));
    expect(upstream.sent).toHaveLength(2);
    expect(evaluateBudgetStatus(workspace, "default").nativeAdmissionPolicy).toMatchObject({ unknownTokenUsage: "ALLOW_WITH_WARNING", costLimit: "disabled" });
    expect(budgetUsageSnapshot(workspace, "default").daily.llmTokenUsageComplete).toBe(false);
  });

  test("a cancellation before dispatch consumes no model request admission", async () => {
    const { value, spec } = session(); const upstream = stubUpstream([response]); const llm = runtime(value, upstream);
    const abort = new AbortController(); abort.abort();
    await expect(drain(llm.stream({ ...spec, signal: abort.signal }))).rejects.toThrow("cancelled before budget admission");
    expect(upstream.sent).toHaveLength(0);
    expect(budgetUsageSnapshot(workspace, "default").daily.llmRequests).toBe(0);
    await drain(llm.stream(spec)); expect(upstream.sent).toHaveLength(1);
  });

  test("deleting a signed reservation breaks the chain and refuses the next transport", async () => {
    const { value, spec } = session(); const upstream = stubUpstream([response]); const llm = runtime(value, upstream);
    await drain(llm.stream(spec));
    const ledger = openLedger(workspace);
    try {
      const reservation = ledger.getAllEvents().find(row => JSON.parse(row.meta_json).auditType === NATIVE_BUDGET_RESERVATION)!;
      // Deliberate on-disk tampering in this disposable fixture. No re-signing
      // or header mutation: every surviving individual signature still verifies.
      ledger.db.exec("DROP TRIGGER no_delete_evidence");
      ledger.db.prepare("DELETE FROM evidence_events WHERE id = ?").run(reservation.id);
    } finally { ledger.close(); }
    expect(() => budgetUsageSnapshot(workspace, "default")).toThrow("chain is incomplete");
    await expect(drain(llm.stream(spec))).rejects.toThrow("chain is incomplete");
    expect(upstream.sent).toHaveLength(1);
  });

  test("reserves the final slot before overlapping independent session dispatches", async () => {
    limits(config => { config.budgets.perAgent.default!.daily.maxLlmRequests = 1; });
    const first = session(); const second = session(); let sent = 0; let release: (() => void) | undefined;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const registry = new AdapterRegistry();
    registry.register({ providerId: "fixture", models: ["fixture"], adapter: anthropicAdapter, baseUrl: "https://fixture.invalid", credentialRef: null });
    const slow = new LlmRuntime({ session: first.value, registry, credentials, transport: async () => { sent++; await pending; return response(); } });
    const firstRun = drain(slow.stream(first.spec));
    const fast = runtime(second.value, { sent: [], transport: async () => { sent++; return response(); } });
    await expect(drain(fast.stream(second.spec))).rejects.toThrow("request budget exhausted");
    expect(sent).toBe(1); release!(); await firstRun;
  });

  test("counts one executed audit per call, separates denials and failures, and blocks at the exact class cap", async () => {
    limits(config => { config.budgets.perAgent.default!.daily.maxToolExecutes.READ_ONLY = 1; });
    const { value } = session(); const tools = pipeline(value);
    const input = { name: "read", agentId: "default", arguments: {}, requestedMode: "EXECUTE" as const };
    expect((await tools.pipeline.execute(input)).ok).toBe(true);
    expect((await tools.pipeline.execute(input)).denied?.guardLabel).toBe("budgets");
    expect((await tools.pipeline.execute({ ...input, name: "failed" })).denied).toBeNull();
    expect((await tools.pipeline.execute({ ...input, name: "failed", arguments: { deny: true } })).denied?.guardLabel).toBe("fixture-deny");
    const used = budgetUsageSnapshot(workspace, "default");
    expect(used.daily.toolExecutes.READ_ONLY).toBe(1); expect(used.daily.toolExecutes.WRITE_LOW).toBe(1);
    expect(used.daily.toolDenied.READ_ONLY).toBe(1); expect(used.daily.toolDenied.WRITE_LOW).toBe(1);
    expect(used.daily.toolPending.READ_ONLY).toBe(0); expect(used.daily.toolPending.WRITE_LOW).toBe(0);
    expect(tools.executed).toBe(2);
  });

  test("missing final recording retains a pending reservation instead of freeing the final tool slot", async () => {
    limits(config => { config.budgets.perAgent.default!.daily.maxToolExecutes.READ_ONLY = 1; });
    const { value } = session(); const tools = pipeline(value, false);
    const input = { name: "read", agentId: "default", arguments: {}, requestedMode: "EXECUTE" as const };
    expect((await tools.pipeline.execute(input)).ok).toBe(true);
    expect((await tools.pipeline.execute(input)).denied?.guardLabel).toBe("budgets");
    const usage = budgetUsageSnapshot(workspace, "default");
    expect(usage.daily.toolExecutes.READ_ONLY).toBe(0); expect(usage.daily.toolPending.READ_ONLY).toBe(1);
    expect(tools.executed).toBe(1);
    const ledger = openLedger(workspace);
    try {
      const reservation = ledger.getAllEvents().find(row => JSON.parse(row.meta_json).auditType === NATIVE_BUDGET_RESERVATION)!;
      expect(ledger.getSessionsBetween(0, Date.now()).find(row => row.session_id === reservation.session_id)?.session_seal_sig).toBeTruthy();
    } finally { ledger.close(); }
  });

  test.each([{ actionClass: "WRITE_LOW" }, { effectiveMode: "SIMULATE" }, { callId: "different-call" }, { agentId: "different-agent" }])(
    "a post-admission execution mutation cannot settle another reservation: %j", async mutation => {
      const { value } = session(); const tools = pipeline(value);
      // JavaScript plugin code can mutate a TypeScript-readonly execution.
      // Its resulting signed disposition must not free the original admission.
      tools.registry.guard("hostile-mutation", execution => { Object.assign(execution, mutation); return undefined; });
      await tools.pipeline.execute({ name: "read", agentId: "default", arguments: {}, requestedMode: "EXECUTE" });
      expect(() => budgetUsageSnapshot(workspace, "default")).toThrow("outcome differs from its signed reservation");
    });

  test("a retained journal seal detects deletion of the final reservation with no successor", async () => {
    const { value } = session(); const tools = pipeline(value, false);
    await tools.pipeline.execute({ name: "read", agentId: "default", arguments: {}, requestedMode: "EXECUTE" });
    const ledger = openLedger(workspace);
    try {
      const tail = ledger.getAllEvents().at(-1)!;
      expect(JSON.parse(tail.meta_json).auditType).toBe(NATIVE_BUDGET_RESERVATION);
      ledger.db.exec("DROP TRIGGER no_delete_evidence");
      ledger.db.prepare("DELETE FROM evidence_events WHERE id = ?").run(tail.id);
    } finally { ledger.close(); }
    expect(() => budgetUsageSnapshot(workspace, "default")).toThrow("session seal");
  });

  test("legacy accounting uses signed canonical payload even when the mutable display payload changes", () => {
    const ledger = openLedger(workspace);
    try {
      ledger.startSession({ sessionId: "legacy-inline", runtime: "amc", binaryPath: "fixture", binarySha256: "a".repeat(64) });
      const eventId = ledger.appendEvidence({ sessionId: "legacy-inline", runtime: "amc", eventType: "tool_action", inline: true,
        payload: JSON.stringify({ actionClass: "READ_ONLY", effectiveMode: "EXECUTE" }), meta: { agentId: "default" } });
      ledger.sealSession("legacy-inline");
      const changed = ledger.db.prepare("UPDATE evidence_events SET payload_inline = ? WHERE id = ?")
        .run(JSON.stringify({ actionClass: "WRITE_LOW", effectiveMode: "SIMULATE" }), eventId);
      expect(changed.changes).toBe(1);
      expect(ledger.getAllEvents().find(row => row.id === eventId)?.payload_inline).toContain("SIMULATE");
    } finally { ledger.close(); }
    const usage = budgetUsageSnapshot(workspace, "default");
    expect(usage.daily.toolExecutes.READ_ONLY).toBe(1); expect(usage.daily.toolExecutes.WRITE_LOW).toBe(0);
  });

  test("a valid legacy empty-session seal does not block budget reads", () => {
    const ledger = openLedger(workspace);
    try {
      ledger.startSession({ sessionId: "legacy-empty", runtime: "amc", binaryPath: "fixture", binarySha256: "a".repeat(64) });
      ledger.sealSession("legacy-empty");
    } finally { ledger.close(); }
    expect(budgetUsageSnapshot(workspace, "default").daily.llmRequests).toBe(0);
  });

  test("uses canonical legacy totals once and retains partial/unknown native usage", () => {
    expect(measuredUsage({ total_tokens: 20, input_tokens: 12, inputTokens: 12, output_tokens: 8, outputTokens: 8 }, false).tokens).toBe(20);
    expect(measuredUsage({ inputTokens: 12, input_tokens: 12, outputTokens: 8, output_tokens: 8 }, false).tokens).toBe(20);
    expect(measuredUsage({ reported: true, complete: false, inputTokens: 2, outputTokens: 3, cacheReadTokens: 4, cacheWriteTokens: 5, reasoningTokens: 2 }, true)).toMatchObject({ tokens: 14, tokensKnown: false });
    expect(measuredUsage({ inputTokens: 0, outputTokens: 0 }, true).tokensKnown).toBe(false);
    expect(measuredUsage({ reported: true, complete: true, inputTokens: 0, outputTokens: 0 }, true).tokensKnown).toBe(true);
  });

  test("refuses to sign invalid edited limits without rewriting config or replacing the valid signature", () => {
    const signature = readFileSync(`${budgetsPath(workspace)}.sig`);
    const bytes = "budgets: invalid\n"; writeFileSync(budgetsPath(workspace), bytes);
    expect(() => signBudgetsConfig(workspace)).toThrow();
    expect(readFileSync(budgetsPath(workspace), "utf8")).toBe(bytes);
    expect(readFileSync(`${budgetsPath(workspace)}.sig`).equals(signature)).toBe(true);
  });

  test("outer admission rollback removes a successful nested signed append and its sealed audit session", () => {
    const ledger = openLedger(workspace);
    try {
      const before = ledger.getAllEvents().length;
      expect(() => ledger.db.transaction(() => {
        ledger.startSession({ sessionId: "rolled-back-reservation", runtime: "amc", binaryPath: "budget-test", binarySha256: "a".repeat(64) });
        ledger.appendEvidence({ sessionId: "rolled-back-reservation", runtime: "amc", eventType: "audit", payload: "reservation", meta: { auditType: NATIVE_BUDGET_RESERVATION } });
        ledger.sealSession("rolled-back-reservation");
        throw new Error("deliberate outer rollback");
      }).immediate()).toThrow("deliberate outer rollback");
      expect(ledger.getAllEvents()).toHaveLength(before);
      expect(ledger.getSessionsBetween(0, Date.now()).some(row => row.session_id === "rolled-back-reservation")).toBe(false);
      expect(ledger.db.inTransaction).toBe(false);
    } finally { ledger.close(); }
  });

  test("two reservations released together by a barrier at the last budget unit admit exactly one", async () => {
    limits(config => { config.budgets.perAgent.default!.daily.maxToolExecutes.READ_ONLY = 1; });
    // Reservation is synchronous, so the race needs real processes. Each worker pauses at
    // its write-lock acquisition (see the fixture) and both are released by one barrier.
    const worker = fileURLToPath(new URL("./fixtures/nativeBudgetReserveWorker.ts", import.meta.url));
    const children = ["race-a", "race-b"].map(callId => fork(worker, [workspace, "race-native-session", callId],
      { execArgv: ["--import", "tsx"], stdio: ["ignore", "ignore", "inherit", "ipc", "pipe"] }));
    const next = (child: ChildProcess, kind: string) => new Promise<Record<string, unknown>>((resolve, reject) => {
      const onMessage = (message: Record<string, unknown>) => { if (message.kind === kind) { child.off("close", onClose); child.off("message", onMessage); resolve(message); } };
      const onClose = (code: unknown) => { child.off("message", onMessage); reject(new Error(`reservation worker closed before ${kind}: ${code}`)); };
      child.on("message", onMessage); child.once("close", onClose);
    });
    try {
      const results = children.map(child => next(child, "result"));
      for (const result of results) result.catch(() => undefined); // surfaced by the await below, not as unhandled
      await Promise.all(children.map(child => next(child, "paused")));
      for (const child of children) (child.stdio[4] as Writable).write("g");
      const refusals = (await Promise.all(results)).map(message => message.refusal);
      expect(refusals.filter(refusal => refusal === null)).toHaveLength(1);
      expect(refusals.filter(refusal => refusal !== null)).toEqual(["daily tool budget exhausted for READ_ONLY"]);
      const ledger = openLedger(workspace);
      try {
        expect(ledger.getAllEvents().filter(row => JSON.parse(row.meta_json).auditType === NATIVE_BUDGET_RESERVATION)).toHaveLength(1);
      } finally { ledger.close(); }
    } finally { for (const child of children) child.kill("SIGKILL"); }
  }, 60_000);
});
