/**
 * HP-09: signed fallback routes on the REAL composed loop (runComposedTurn: real AgentDriver, real LlmRuntime admission,
 * real session store). The stand-in provider answers on two or three routes; the first one is made to fail in each
 * class. The stand-in says nothing about a real provider: these rows show what AMC records and refuses.
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { openLedger, verifyLedgerIntegrity } from "../src/ledger/ledger.js";
import { runComposedTurn, type ComposedTurnOptions } from "../src/kernel/agentLoopRunner.js";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL, stubProviderAdapter, stubProviderRoute, stubProviderTransport } from "../src/agent/stubProvider.js";
import { bodyFromChunks, type HttpRequest, type HttpResponse } from "../src/llm/adapter/transport.js";
import { initDestinationRegistry } from "../src/residency/destinationRegistry.js";
import { describeRouteFailovers, routeFailoverProblems } from "../src/session/routeFailoverRule.js";
import { echoToolSeam } from "../src/agent/echoTool.js";
import { openaiAdapter } from "../src/llm/providers/openaiAdapter.js";
import type { LlmAdapter } from "../src/llm/adapter/adapterTypes.js";
import { toolCallId } from "../src/llm/streamChunk.js";
import type { LlmRouteConfig } from "../src/llm/adapter/adapterRegistry.js";
import type { EvidenceEvent } from "../src/types.js";

type Failure = "connect" | "503" | "529" | "429" | "500" | "502" | "504" | "401" | "400" | "quota" | "midstream" | "ok";
const NO_RETRY = { mode: "normal" as const, maxRetries: 0 };
const backup = (providerId: string, host: string): LlmRouteConfig => ({ providerId, adapter: stubProviderAdapter, baseUrl: `http://${host}`,
  credentialRef: null, models: [STUB_PROVIDER_MODEL], retry: NO_RETRY });
const json = (status: number, body: unknown, headers: Record<string, string> = {}): HttpResponse =>
  ({ status, headers: { "content-type": "application/json", ...headers }, body: bodyFromChunks([JSON.stringify(body)]) });

function failing(how: Failure): HttpResponse | never {
  switch (how) {
    case "connect": throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
    case "503": return json(503, { error: { type: "overloaded_error", message: "stand-in overloaded" } });
    case "529": return json(529, { error: { type: "overloaded_error", message: "stand-in overloaded" } });
    case "500": case "502": case "504": return json(Number(how), { error: { type: "api_error", message: "stand-in server error" } });
    case "429": return json(429, { error: { type: "rate_limit_error", message: "stand-in rate limit" } }, { "retry-after": "0" });
    case "401": return json(401, { error: { type: "authentication_error", message: "stand-in bad key" } });
    case "400": return json(400, { error: { type: "invalid_request_error", message: "stand-in invalid" } });
    case "quota": return json(429, { error: { type: "rate_limit_error", message: "insufficient_quota: stand-in balance exhausted" } });
    case "midstream": return { status: 200, headers: { "content-type": "application/json" }, body: (async function* () {
      yield Buffer.from("{\"messages\":");
      throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    })() };
    case "ok": throw new Error("unreachable");
  }
}

describe("signed fallback routes on the composed loop", () => {
  let workspace: string; let home: string;
  beforeEach(() => {
    workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp09-")));
    home = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp09-home-")));
    initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  });
  afterEach(() => { rmSync(workspace, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });

  const hosts: string[] = [];
  const stubParams = { max_tokens: 64, stream: true };
  /**
   * The first route answers its n-th request with `primary[n]` (the last entry repeats; "ok" answers); fallbacks answer,
   * unless listed in `dead`. `primaryRetries` retries on the first route.
   */
  function options(primary: Failure | readonly Failure[], fallbacks: readonly string[] = ["backup-a"], dead: readonly string[] = [],
    extra: { primaryRetries?: number; routes?: readonly LlmRouteConfig[]; fallbackParams?: Record<string, Record<string, unknown>> } = {}): ComposedTurnOptions {
    const echo = stubProviderTransport();
    const plan = Array.isArray(primary) ? primary : [primary];
    let sent = 0;
    hosts.length = 0;
    return {
      workspace, agentId: "default", systemPrompt: "You are an AMC-governed agent.", prompt: "hello",
      route: { providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL, params: stubParams },
      fallbackRoutes: fallbacks.map(providerId => ({ providerId, model: STUB_PROVIDER_MODEL, params: extra.fallbackParams?.[providerId] ?? stubParams })),
      routes: [{ ...stubProviderRoute(), retry: { mode: "normal", maxRetries: extra.primaryRetries ?? 0, backoff: { initialDelayMs: 500, maxDelayMs: 500 } } },
        ...(extra.routes ?? fallbacks.map(id => backup(id, `${id}.invalid`)))],
      transport: async (request: HttpRequest) => {
        const host = new URL(request.url).hostname;
        hosts.push(host);
        if (host === "stub.invalid") {
          const how = plan[Math.min(sent, plan.length - 1)]!;
          sent += 1;
          if (how !== "ok") return failing(how);
        }
        if (dead.some(id => host === `${id}.invalid`)) return failing("503");
        return echo(request);
      },
      credentials: { homeDir: home, env: {}, watch: false, projectDir: null, workspace: null }
    };
  }
  const rows = (sessionId: string): EvidenceEvent[] => {
    const ledger = openLedger(workspace, { readonly: true });
    try { return ledger.getAllEvents().filter(row => row.session_id === sessionId); } finally { ledger.close(); }
  };
  const audits = (events: readonly EvidenceEvent[], type: string) => events.filter(row => row.event_type === "audit")
    .map(row => JSON.parse(row.meta_json) as Record<string, unknown>).filter(meta => meta.auditType === type);
  const headersOn = (events: readonly EvidenceEvent[]) => events.filter(row => row.event_type === "request/header")
    .map(row => (JSON.parse(row.meta_json) as { providerId: string }).providerId);
  const stub = { providerId: "stub", model: STUB_PROVIDER_MODEL }, backupA = { providerId: "backup-a", model: STUB_PROVIDER_MODEL };

  for (const [how, cls] of [["connect", "connect-failed"], ["503", "unavailable"], ["529", "unavailable"], ["429", "rate-limited"]] as const) {
    it(`moves to the next route when the first ${how === "connect" ? "never opened a connection" : `answered ${how}`}, with a signed switch row`, async () => {
      const outcome = await runComposedTurn(options(how));
      const events = rows(outcome.sessionId);
      expect(headersOn(events)).toEqual(["stub", "backup-a"]);
      expect(audits(events, "NATIVE_ROUTE_PLAN")).toEqual([expect.objectContaining({ primary: stub, fallbacks: [backupA], startsOn: stub })]);
      const failure = events.find(row => row.event_type === "request/failure")!;
      expect(audits(events, "NATIVE_ROUTE_FAILOVER")).toEqual([expect.objectContaining({ decision: "switch", failureClass: cls, failureEventId: failure.id, from: stub, to: backupA })]);
      expect(events.some(row => row.event_type === "request/response")).toBe(true);
      expect(routeFailoverProblems(events)).toEqual([]);
      expect(describeRouteFailovers(events).join("\n")).toContain("AMC moved this session to the next signed fallback route, backup-a/amc-stub-1");
      expect(verifyLedgerIntegrity(workspace).errors.filter(error => error.includes("route switch"))).toEqual([]);
    });
  }

  for (const how of ["500", "502", "504", "401", "400", "quota", "midstream"] as const) {
    it(`never moves on a ${how} failure: the turn ends on the first route`, async () => {
      // MUTATION: let failoverClassOf accept any 5xx (or any failure) and the backup route is used here.
      const outcome = await runComposedTurn(options(how));
      const events = rows(outcome.sessionId);
      expect(headersOn(events)).toEqual(["stub"]);
      expect(audits(events, "NATIVE_ROUTE_FAILOVER")).toEqual([]);
      expect(hosts.every(host => host === "stub.invalid")).toBe(true);
    });
  }

  it("never moves when an earlier attempt of the step got a 2xx answer, even if the attempt given up on was a 503 (review H1)", async () => {
    // MUTATION: drop stepTookRequest from RouteFailover.moveClass and the session moves after the 503.
    const outcome = await runComposedTurn(options(["midstream", "503"], ["backup-a"], [], { primaryRetries: 1 }));
    const events = rows(outcome.sessionId);
    expect(headersOn(events)).toEqual(["stub", "stub"]);
    expect(audits(events, "NATIVE_ROUTE_FAILOVER")).toEqual([]);
    expect(hosts).not.toContain("backup-a.invalid");
  });

  it("never moves on a residency refusal of the first route", async () => {
    registry(["backup-a.invalid"]);
    const outcome = await runComposedTurn(options("ok"));
    const events = rows(outcome.sessionId);
    const failure = JSON.parse(events.find(row => row.event_type === "request/failure")!.meta_json) as { failure: { code: string } };
    expect(failure.failure.code).toBe("AMC_RESIDENCY_EGRESS_BLOCKED");
    expect(headersOn(events)).toEqual(["stub"]);
    expect(hosts).toEqual([]);
  });

  it("passes over a fallback whose destination residency refuses, records why, and uses the next one", async () => {
    // MUTATION: drop the residency precheck in routeFailover.advance and backup-a is switched to (and refused after its header).
    registry(["stub.invalid", "backup-b.invalid"]);
    const outcome = await runComposedTurn(options("503", ["backup-a", "backup-b"]));
    const events = rows(outcome.sessionId);
    expect(headersOn(events)).toEqual(["stub", "backup-b"]);
    expect(hosts).not.toContain("backup-a.invalid");
    expect(audits(events, "NATIVE_ROUTE_FAILOVER")).toEqual([
      expect.objectContaining({ decision: "skip", route: backupA, reason: "residency" }),
      expect.objectContaining({ decision: "switch", from: stub, to: { providerId: "backup-b", model: STUB_PROVIDER_MODEL } })]);
    expect(routeFailoverProblems(events)).toEqual([]);
    expect(describeRouteFailovers(events).join("\n")).toContain("The fallback route backup-a/amc-stub-1 was not used: the residency check does not allow that destination.");
  });

  it("walks the list forward when a fallback also fails, and ends with the last failure when none is left", async () => {
    const outcome = await runComposedTurn(options("503", ["backup-a", "backup-b"], ["backup-a", "backup-b"]));
    const events = rows(outcome.sessionId);
    expect(headersOn(events)).toEqual(["stub", "backup-a", "backup-b"]);
    expect(audits(events, "NATIVE_ROUTE_FAILOVER").map(meta => [(meta.from as { providerId: string }).providerId, (meta.to as { providerId: string }).providerId]))
      .toEqual([["stub", "backup-a"], ["backup-a", "backup-b"]]);
    expect(events.some(row => row.event_type === "request/response")).toBe(false);
    expect(routeFailoverProblems(events)).toEqual([]);
  });

  it("passes over a fallback whose encoder cannot carry another provider's tool call ids, and moves on along the chain (review M2, M4)", async () => {
    // Step 1 calls the echo tool on the first route; step 2 meets a 503. backup-oai (OpenAI Chat, no documented id format)
    // refuses the stand-in's call ids before any header; backup-a (Anthropic encoder, ids fit its documented pattern) answers.
    // MUTATION: map RequestEncodingError to null in preHeaderRefusal and the step ends at backup-oai.
    const oai: LlmRouteConfig = { providerId: "backup-oai", adapter: openaiAdapter, baseUrl: "http://backup-oai.invalid", credentialRef: null, models: [STUB_PROVIDER_MODEL], retry: NO_RETRY };
    const outcome = await runComposedTurn({ ...options(["ok", "503"], ["backup-oai", "backup-a"], [], { routes: [oai, backup("backup-a", "backup-a.invalid")],
      fallbackParams: { "backup-oai": { max_tokens: 64 } } }), tools: echoToolSeam() });
    const events = rows(outcome.sessionId);
    expect(headersOn(events)).toEqual(["stub", "stub", "backup-a"]);
    expect(audits(events, "NATIVE_ROUTE_FAILOVER").map(meta => [meta.decision, meta.reason ?? (meta.to as { providerId: string }).providerId]))
      .toEqual([["switch", "backup-oai"], ["skip", "history-replay"], ["switch", "backup-a"]]);
    expect(routeFailoverProblems(events)).toEqual([]);
  });

  /** A stand-in that answers with a reasoning block, then either a tool call or text. */
  function thinker(then: "tool" | "text"): LlmAdapter {
    const caps = stubProviderAdapter.capabilities!;
    return { ...stubProviderAdapter, capabilities: { ...caps, thinking: "full-text-replay",
      features: { ...caps.features, "thinking-output": "supported", "thinking-replay": "supported", "tool-calls": "supported", "tool-replay": "supported" } }, async *decode() {
      yield { type: "block-start", index: 0, blockKind: "thinking" };
      yield { type: "thinking-delta", index: 0, text: "PRIVATE REASONING" };
      yield { type: "block-end", index: 0, block: { kind: "thinking", text: "PRIVATE REASONING" } };
      if (then === "tool") {
        yield { type: "block-start", index: 1, blockKind: "tool_use" };
        yield { type: "tool-call-delta", index: 1, id: toolCallId("toolu_hp09_reasoning"), name: "echo", argumentsDelta: "{\"text\":\"x\"}" };
        yield { type: "block-end", index: 1, block: { kind: "tool_use", id: toolCallId("toolu_hp09_reasoning"), name: "echo", arguments: "{\"text\":\"x\"}" } };
        yield { type: "usage", usage: { inputTokens: 1, outputTokens: 1 } };
        yield { type: "finish", reason: { kind: "tool_calls" } };
        return;
      }
      yield { type: "block-start", index: 1, blockKind: "text" };
      yield { type: "text-delta", index: 1, text: "answer" };
      yield { type: "block-end", index: 1, block: { kind: "text", text: "answer" } };
      yield { type: "usage", usage: { inputTokens: 1, outputTokens: 1 } };
      yield { type: "finish", reason: { kind: "stop" } };
    } };
  }

  it("passes over every fallback when the session holds reasoning from another provider (review H2, M2)", async () => {
    // The reasoning sits in the current tool-use turn, so history rule 2 keeps it (HP-53) and the fallback must refuse it.
    // MUTATION: make ForeignReasoningRefused map to null in preHeaderRefusal (or drop assertOwnHistory) and backup-a is sent the reasoning.
    const base = options(["ok", "503"]);
    const outcome = await runComposedTurn({ ...base, routes: [{ ...base.routes[0]!, adapter: thinker("tool") }, ...base.routes.slice(1)], tools: echoToolSeam() });
    const events = rows(outcome.sessionId);
    expect(audits(events, "NATIVE_ROUTE_FAILOVER").map(meta => [meta.decision, meta.reason ?? null])).toEqual([["switch", null], ["skip", "reasoning-in-history"]]);
    expect(hosts).not.toContain("backup-a.invalid");
    expect(headersOn(events)).toEqual(["stub", "stub"]);
  });

  it("omits an earlier turn's reasoning recorded through the Anthropic encoder, so a fallback is sent none of it (HP-53 rule 2)", async () => {
    // The stand-in uses the anthropic-messages encoder; under history rule 2 an earlier turn's thinking is not history, so
    // the fallback's request is built without it rather than refused.
    const base = options(["ok", "503"]), sent: string[] = [];
    const outcome = await runComposedTurn({ ...base, routes: [{ ...base.routes[0]!, adapter: thinker("text") }, ...base.routes.slice(1)],
      transport: request => { sent.push(`${new URL(request.url).hostname} ${request.body.toString("utf8")}`); return base.transport!(request); },
      onReady: handle => { handle.queue("and again"); } });
    const events = rows(outcome.sessionId);
    const reasoning = events.find(row => row.event_type === "assistant/block" && JSON.parse(row.meta_json).blockKind === "thinking")!;
    expect(audits(events, "NATIVE_ROUTE_FAILOVER").map(meta => [meta.decision, meta.reason ?? null])).toEqual([["switch", null]]);
    const fallbackHeader = events.filter(row => row.event_type === "request/header").map(row => JSON.parse(row.meta_json) as { providerId: string; historyRule: number; sourceEventIds: string[] })
      .find(meta => meta.providerId === "backup-a")!;
    expect(fallbackHeader.historyRule).toBe(2);
    expect(fallbackHeader.sourceEventIds).not.toContain(reasoning.id);
    const toFallback = sent.filter(line => line.startsWith("backup-a.invalid "));
    expect(toFallback).toHaveLength(1);
    expect(toFallback[0]).toContain("and again");
    expect(toFallback[0]).not.toContain("PRIVATE REASONING");
    expect(routeFailoverProblems(events)).toEqual([]);
  });

  it("stays on the fallback for the rest of the session: the next turn, a resume and a child never go back (review H2, M3)", async () => {
    const claimant = { pid: process.pid, hostId: hostname(), bootId: "hp09-test", startedAt: Date.now() };
    const first = await runComposedTurn({ ...options("503"), keepOpen: true, onReady: handle => { handle.queue("and again"); } });
    const again = await runComposedTurn({ ...options("ok"), sessionId: first.sessionId, resume: { claimant }, keepOpen: true });
    const events = rows(again.sessionId);
    // MUTATION: start every run at index 0 in RouteFailover's constructor and the resumed run goes back to stub.
    expect(headersOn(events)).toEqual(["stub", "backup-a", "backup-a", "backup-a"]);
    expect(audits(events, "NATIVE_ROUTE_PLAN").map(meta => meta.startsOn)).toEqual([stub, backupA]);
    expect(routeFailoverProblems(events)).toEqual([]);
    // MUTATION: drop `fallbacks` from compositionDigestOf and this resume is admitted under a list the session never signed.
    await expect(runComposedTurn({ ...options("ok", ["backup-b"]), sessionId: first.sessionId, resume: { claimant } })).rejects.toThrow(/original execution settings/);
    await expect(runComposedTurn({ ...options("ok"), forkFrom: { parentSessionId: first.sessionId, claimant } })).rejects.toThrow(/FORK_REFUSED/);
  });

  it("checks the run's limits before a move sends a new request (review L6)", async () => {
    const outcome = await runComposedTurn({ ...options("503"), runLimits: { maxCostUsd: 5 } });
    const events = rows(outcome.sessionId);
    expect(headersOn(events)).toEqual(["stub"]);
    expect(audits(events, "NATIVE_ROUTE_FAILOVER")).toEqual([]);
  });

  it("without a fallback list nothing changes: no plan row, one route", async () => {
    const plain = await runComposedTurn({ ...options("503"), fallbackRoutes: [], routes: [{ ...stubProviderRoute(), retry: NO_RETRY }] });
    const events = rows(plain.sessionId);
    expect(audits(events, "NATIVE_ROUTE_PLAN")).toEqual([]);
    expect(headersOn(events)).toEqual(["stub"]);
  });

  function registry(providerHosts: readonly string[]): void {
    initDestinationRegistry(workspace, { schemaVersion: "amc.residency-destinations/v1", profile: { path: ".amc/residency/profile.yaml", storageUrl: "http://localhost/amc" },
      destinations: [{ destinationId: "this-laptop", match: { hosts: ["localhost"] }, channels: ["storage"], region: { jurisdiction: "US", code: "us-laptop" }, transferBasis: null },
        ...providerHosts.map((host, index) => ({ destinationId: `provider-${index}`, match: { hosts: [host] }, channels: ["provider" as const], region: { jurisdiction: "US", code: "us-east" }, transferBasis: null }))],
      rules: [{ ruleId: "us-only", controlId: "fixture-01", appliesTo: { dataClasses: ["health"], jurisdictions: ["US"] }, allowedJurisdictions: ["US"], acceptsTransferBasis: false }] });
  }
});
