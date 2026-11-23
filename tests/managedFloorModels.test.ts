/**
 * HP-22: the organisation floor's model list. It is checked on the request's resolved origin and model, before the
 * signed request header (so a refused request leaves no header row), again at dispatch as a backstop, and on each
 * fallback route before it is chosen, so a refused candidate is passed over for an allowed one.
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { RouteFailover, type FailoverContext, type RouteAttempt } from "../src/agent/routeFailover.js";
import type { LoopRoute } from "../src/agent/stepRunner.js";
import { credentialRef } from "../src/credentials/credentialRef.js";
import type { CredentialsService } from "../src/credentials/credentialsService.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import type { SettledStream } from "../src/llm/adapter/streamRecorder.js";
import { anthropicAdapter } from "../src/llm/index.js";
import { LlmError } from "../src/llm/llmFailure.js";
import { ManagedModelRefused, managedModelRefusal } from "../src/managed/managedFloor.js";
import { loadManagedState } from "../src/managed/managedPolicy.js";
import { SessionService } from "../src/session/sessionService.js";
import type { EvidenceEvent } from "../src/types.js";
import { initWorkspace } from "../src/workspace.js";
import { installLayer, removeLayer } from "./helpers/managedLayer.js";
import { anthropicTextStream, okStream, stubUpstream } from "./helpers/llmStubUpstream.js";

const dirs: string[] = [];
afterEach(() => {
  removeLayer();
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const ALLOW_CLAUDE = { models: { allow: [{ provider: "anthropic", origins: ["https://api.anthropic.invalid"], models: ["claude-*"] }] } };

describe("the model list's matching", () => {
  it("matches provider, exact origin and a case-sensitive pattern whose * does not cross /", () => {
    installLayer({ models: { allow: [{ provider: "openrouter", origins: ["https://openrouter.ai"], models: ["anthropic/claude-*"] }] } });
    const state = loadManagedState();
    expect(managedModelRefusal(state, "openrouter", "anthropic/claude-x", "https://openrouter.ai/api/v1/chat")).toBeNull();
    expect(managedModelRefusal(state, "openrouter", "anthropic/claude-x/evil", "https://openrouter.ai/api/v1/chat")).toMatch(/managed-floor: models\.allow does not list/);
    expect(managedModelRefusal(state, "openrouter", "Anthropic/claude-x", "https://openrouter.ai/v1")).toMatch(/models\.allow/);
    expect(managedModelRefusal(state, "openrouter", "anthropic/claude-x", "https://openrouter.ai.evil.example/v1")).toMatch(/models\.allow/);
    expect(managedModelRefusal(state, "openai", "anthropic/claude-x", "https://openrouter.ai/v1")).toMatch(/models\.allow/);
  });

  it("does not constrain models when the floor has no models section, and refuses all under a refused floor", () => {
    installLayer({ signing: { required: true } });
    expect(managedModelRefusal(loadManagedState(), "any", "model", "https://example.invalid")).toBeNull();
    expect(managedModelRefusal({ state: "refused", reason: "broken" }, "any", "model", "https://example.invalid")).toMatch(/managed-floor: the organisation floor .* cannot be used \(broken\)/);
  });
});

class FixedCredentials implements CredentialsService {
  resolve(): string | null { return "test-credential-value"; }
  describe() { return Object.freeze({ configured: true, source: "file" as const, writable: true }); }
  async set(): Promise<void> { throw new Error("not used"); }
  async unset(): Promise<boolean> { throw new Error("not used"); }
}

function runtime(model = "claude-test-1") {
  process.env.AMC_VAULT_PASSPHRASE ??= "managed-floor-models-pass";
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-models-")));
  dirs.push(dir);
  initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
  const session = new SessionService(dir);
  session.open({ agentId: "default", harnessVersion: "hp22", compositionDigest: "c", policyDigest: "p" });
  const systemPromptEventId = session.recordSystemPrompt("You are terse.").eventId;
  session.startTurn({ trigger: "user" });
  session.recordUserMessage("hello");
  session.startStep();
  const registry = new AdapterRegistry();
  registry.register({ providerId: "anthropic", adapter: anthropicAdapter, baseUrl: "https://api.anthropic.invalid", credentialRef: credentialRef("AMC_TEST_LLM_KEY"), models: [model] });
  const upstream = stubUpstream([() => okStream(anthropicTextStream({ text: ["hi"], inputTokens: 3, outputTokens: 1 }))]);
  const llm = new LlmRuntime({ registry, session, credentials: new FixedCredentials(), transport: upstream.transport });
  const spec = { providerId: "anthropic", model, params: { max_tokens: 16, stream: true }, systemPromptEventId, tools: null };
  const headers = () => session.readEvents().filter(row => row.event_type === "request/header").length;
  return { session, llm, spec, upstream, headers };
}

describe("native model dispatch", () => {
  it("refuses a model the floor does not list before any signed header row", () => {
    // MUTATION (#10): remove the prepare-time check and a header row is written for the refused request.
    const r = runtime("gpt-test");
    installLayer(ALLOW_CLAUDE);
    expect(() => r.llm.prepare({ ...r.spec, model: "gpt-test" })).toThrow(ManagedModelRefused);
    expect(() => r.llm.prepare({ ...r.spec, model: "gpt-test" })).toThrow(/managed-floor: models\.allow does not list anthropic\/gpt-test at https:\/\/api\.anthropic\.invalid/);
    expect(r.headers()).toBe(0);
    r.session.close({ reason: "completed" });
  });

  it("sends a listed model, and the dispatch backstop refuses one whose floor changed after prepare, sending nothing", async () => {
    const r = runtime();
    installLayer(ALLOW_CLAUDE);
    const call = r.llm.prepare(r.spec);
    installLayer({ models: { allow: [{ provider: "anthropic", origins: ["https://api.anthropic.invalid"], models: ["claude-other"] }] } });
    let failure: unknown;
    try { for await (const chunk of call.stream()) void chunk; } catch (error) { failure = error; }
    // MUTATION (#11): remove the dispatch backstop and the request is sent.
    expect(failure).toBeInstanceOf(LlmError);
    expect((failure as LlmError).code).toBe("AMC_MANAGED_MODEL_REFUSED");
    expect(r.upstream.sent).toHaveLength(0);
    installLayer(ALLOW_CLAUDE);
    for await (const chunk of r.llm.prepare(r.spec).stream()) void chunk;
    expect(r.upstream.sent).toHaveLength(1);
    r.session.close({ reason: "completed" });
  });
});

describe("fallback routes", () => {
  it("passes over a fallback the floor does not list, with a signed skip row, and uses the next allowed one", async () => {
    // MUTATION (#12): remove the floor check from the failover precheck and the run moves to the refused route.
    installLayer({ models: { allow: [{ provider: "a", origins: ["http://a.invalid"], models: ["m"] }, { provider: "c", origins: ["http://c.invalid"], models: ["m"] }] } });
    const rows: EvidenceEvent[] = [];
    let id = 0;
    const push = (event_type: string, meta: Record<string, unknown>): string => {
      rows.push({ id: `r${(id += 1)}`, session_id: "s", event_type, meta_json: JSON.stringify(meta) } as EvidenceEvent);
      return `r${id}`;
    };
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-failover-")));
    dirs.push(dir);
    initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
    const session = { workspace: dir, readEvents: () => rows, recordProjectedEvidence: (row: { meta: Record<string, unknown> }) => ({ eventId: push("audit", row.meta) }) };
    const attempt: RouteAttempt = async (target, handOver) => {
      const header = push("request/header", { providerId: target.providerId, model: target.model });
      if (target.providerId !== "a") return { outcomeEventId: "ok", failure: null, assembly: {} } as unknown as SettledStream;
      const failure = push("request/failure", { outcome: "failed", headerEventId: header, httpStatus: 503, blocks: [], failure: { code: "SERVER" } });
      handOver({ outcomeEventId: failure, headerEventId: header });
      throw new LlmError("unavailable", "SERVER", { status: 503 });
    };
    const ctx = { session, turn: 1, step: 1, signal: new AbortController().signal, notify: () => undefined, noteFinalFailure: () => undefined,
      llm: { prepare: () => { throw new Error("unused"); }, pin: (input: { providerId: string; model: string }) => ({ ...input, baseUrl: `http://${input.providerId}.invalid`,
        adapter: { envelope: () => ({ url: `http://${input.providerId}.invalid/v1` }) } }) } } as unknown as FailoverContext;
    const route = (providerId: string): LoopRoute => ({ providerId, model: "m", params: {} });
    const failover = new RouteFailover(route("a"), [route("b"), route("c")]);
    await failover.dispatch(route("a"), attempt, ctx);
    const audits = rows.filter(row => row.event_type === "audit").map(row => JSON.parse(row.meta_json) as { decision: string; reason?: string; to?: { providerId: string } });
    expect(audits.map(meta => [meta.decision, meta.to?.providerId ?? meta.reason])).toEqual([["skip", "managed-floor"], ["switch", "c"]]);
    expect(failover.current(route("a")).providerId).toBe("c");
  });
});
