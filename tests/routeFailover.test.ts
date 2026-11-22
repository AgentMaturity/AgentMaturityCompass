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
import type { LlmRouteConfig } from "../src/llm/adapter/adapterRegistry.js";
import type { EvidenceEvent } from "../src/types.js";

type Failure = "connect" | "503" | "429" | "401" | "400" | "quota" | "midstream" | "ok";
const NO_RETRY = { mode: "normal" as const, maxRetries: 0 };
const backup = (providerId: string, host: string): LlmRouteConfig => ({ providerId, adapter: stubProviderAdapter, baseUrl: `http://${host}`,
  credentialRef: null, models: [STUB_PROVIDER_MODEL], retry: NO_RETRY });
const json = (status: number, body: unknown, headers: Record<string, string> = {}): HttpResponse =>
  ({ status, headers: { "content-type": "application/json", ...headers }, body: bodyFromChunks([JSON.stringify(body)]) });

function failing(how: Failure): HttpResponse | never {
  switch (how) {
    case "connect": throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
    case "503": return json(503, { error: { type: "overloaded_error", message: "stand-in overloaded" } });
    case "429": return json(429, { error: { type: "rate_limit_error", message: "stand-in rate limit" } }, { "retry-after": "0" });
    case "401": return json(401, { error: { type: "authentication_error", message: "stand-in bad key" } });
    case "400": return json(400, { error: { type: "invalid_request_error", message: "stand-in invalid" } });
    case "quota": return json(429, { error: { type: "rate_limit_error", message: "insufficient_quota: stand-in balance exhausted" } });
    case "midstream": return { status: 200, headers: { "content-type": "application/json" }, body: bodyFromChunks(["{not json"]) };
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
  /** The first route fails every request with `primary`; the others answer, unless listed in `dead`. */
  function options(primary: Failure, fallbacks: readonly string[] = ["backup-a"], dead: readonly string[] = []): ComposedTurnOptions {
    const echo = stubProviderTransport();
    hosts.length = 0;
    return {
      workspace, agentId: "default", systemPrompt: "You are an AMC-governed agent.", prompt: "hello",
      route: { providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL, params: { max_tokens: 64, stream: true } },
      fallbackRoutes: fallbacks.map(providerId => ({ providerId, model: STUB_PROVIDER_MODEL, params: { max_tokens: 64, stream: true } })),
      routes: [{ ...stubProviderRoute(), retry: NO_RETRY }, ...fallbacks.map(id => backup(id, `${id}.invalid`))],
      transport: async (request: HttpRequest) => {
        const host = new URL(request.url).hostname;
        hosts.push(host);
        if (host === "stub.invalid" && primary !== "ok") return failing(primary);
        if (dead.some(id => host === `${id}.invalid`)) return failing("503");
        return echo(request);
      },
      credentials: { homeDir: home, env: {}, watch: false, projectDir: null }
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

  for (const [how, cls] of [["connect", "connect-failed"], ["503", "server-error"], ["429", "rate-limited"]] as const) {
    it(`moves to the next route when the first ${how === "connect" ? "never opened a connection" : `answered ${how}`}, with a signed switch row`, async () => {
      const outcome = await runComposedTurn(options(how));
      const events = rows(outcome.sessionId);
      expect(headersOn(events)).toEqual(["stub", "backup-a"]);
      expect(audits(events, "NATIVE_ROUTE_PLAN")).toEqual([expect.objectContaining({ primary: { providerId: "stub", model: STUB_PROVIDER_MODEL }, fallbacks: [{ providerId: "backup-a", model: STUB_PROVIDER_MODEL }] })]);
      const failure = events.find(row => row.event_type === "request/failure")!;
      expect(audits(events, "NATIVE_ROUTE_FAILOVER")).toEqual([expect.objectContaining({ decision: "switch", failureClass: cls, failureEventId: failure.id,
        from: { providerId: "stub", model: STUB_PROVIDER_MODEL }, to: { providerId: "backup-a", model: STUB_PROVIDER_MODEL } })]);
      expect(events.some(row => row.event_type === "request/response")).toBe(true);
      expect(routeFailoverProblems(events)).toEqual([]);
      expect(describeRouteFailovers(events).join("\n")).toContain("AMC moved this run to the next signed fallback route, backup-a/amc-stub-1");
      const verdict = verifyLedgerIntegrity(workspace);
      expect(verdict.errors.filter(error => error.includes("route switch"))).toEqual([]);
    });
  }

  for (const how of ["401", "400", "quota", "midstream"] as const) {
    it(`never moves on a ${how} failure: the turn ends on the first route`, async () => {
      // MUTATION: make failoverClassOf return "server-error" for any failure and the backup route is used here.
      const outcome = await runComposedTurn(options(how));
      const events = rows(outcome.sessionId);
      expect(headersOn(events)).toEqual(["stub"]);
      expect(audits(events, "NATIVE_ROUTE_FAILOVER")).toEqual([]);
      expect(hosts.every(host => host === "stub.invalid")).toBe(true);
    });
  }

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
      expect.objectContaining({ decision: "skip", route: { providerId: "backup-a", model: STUB_PROVIDER_MODEL }, reason: "residency" }),
      expect.objectContaining({ decision: "switch", from: { providerId: "stub", model: STUB_PROVIDER_MODEL }, to: { providerId: "backup-b", model: STUB_PROVIDER_MODEL } })]);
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

  it("stays on the fallback for the rest of the run: the next turn does not go back", async () => {
    const outcome = await runComposedTurn({ ...options("503"), onReady: handle => { handle.queue("and again"); } });
    const events = rows(outcome.sessionId);
    expect(events.filter(row => row.event_type === "turn/start")).toHaveLength(2);
    expect(headersOn(events)).toEqual(["stub", "backup-a", "backup-a"]);
    expect(routeFailoverProblems(events)).toEqual([]);
  });

  it("without a fallback list nothing changes: no plan row, one route, the composition digest of before", async () => {
    const plain = await runComposedTurn({ ...options("503"), fallbackRoutes: [], routes: [{ ...stubProviderRoute(), retry: NO_RETRY }] });
    const events = rows(plain.sessionId);
    expect(audits(events, "NATIVE_ROUTE_PLAN")).toEqual([]);
    expect(headersOn(events)).toEqual(["stub"]);
  });

  it("a resume re-admits under the same list, starts on the first route again, and is refused under a different list", async () => {
    const claimant = { pid: process.pid, hostId: hostname(), bootId: "hp09-test", startedAt: Date.now() };
    const first = await runComposedTurn({ ...options("503"), keepOpen: true });
    const again = await runComposedTurn({ ...options("ok"), sessionId: first.sessionId, resume: { claimant }, keepOpen: true });
    const events = rows(again.sessionId);
    expect(headersOn(events)).toEqual(["stub", "backup-a", "stub"]);
    expect(audits(events, "NATIVE_ROUTE_PLAN")).toHaveLength(2);
    expect(routeFailoverProblems(events)).toEqual([]);
    // MUTATION: drop `fallbacks` from compositionDigestOf and this resume is admitted under a list the session never signed.
    await expect(runComposedTurn({ ...options("ok", ["backup-b"]), sessionId: first.sessionId, resume: { claimant } })).rejects.toThrow(/original execution settings/);
  });

  function registry(providerHosts: readonly string[]): void {
    initDestinationRegistry(workspace, { schemaVersion: "amc.residency-destinations/v1", profile: { path: ".amc/residency/profile.yaml", storageUrl: "http://localhost/amc" },
      destinations: [{ destinationId: "this-laptop", match: { hosts: ["localhost"] }, channels: ["storage"], region: { jurisdiction: "US", code: "us-laptop" }, transferBasis: null },
        ...providerHosts.map((host, index) => ({ destinationId: `provider-${index}`, match: { hosts: [host] }, channels: ["provider" as const], region: { jurisdiction: "US", code: "us-east" }, transferBasis: null }))],
      rules: [{ ruleId: "us-only", controlId: "fixture-01", appliesTo: { dataClasses: ["health"], jurisdictions: ["US"] }, allowedJurisdictions: ["US"], acceptsTransferBasis: false }] });
  }
});
