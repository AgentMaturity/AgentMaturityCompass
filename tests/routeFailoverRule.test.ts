/**
 * HP-09 verifier: a recorded run that moved to a fallback route verifies; the same rows with one fact forged do not.
 * The rows come from a real composed run on the stand-in provider, then are edited in memory (a forged ledger would
 * also break the hash chain; this checks the replay rule on its own).
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { openLedger } from "../src/ledger/ledger.js";
import { runComposedTurn, type ComposedTurnOptions } from "../src/kernel/agentLoopRunner.js";
import { compositionDigestOf, promptProfileFor } from "../src/kernel/composedTurnIdentity.js";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL, stubProviderAdapter, stubProviderRoute, stubProviderTransport } from "../src/agent/stubProvider.js";
import { bodyFromChunks, type HttpRequest } from "../src/llm/adapter/transport.js";
import { failoverClassOf, routeFailoverProblems } from "../src/session/routeFailoverRule.js";
import type { EvidenceEvent } from "../src/types.js";

const NO_RETRY = { mode: "normal" as const, maxRetries: 0 };
const route = (providerId: string) => ({ providerId, model: STUB_PROVIDER_MODEL, params: { max_tokens: 64, stream: true } });
const meta = (row: EvidenceEvent) => JSON.parse(row.meta_json) as Record<string, unknown>;
const withMeta = (row: EvidenceEvent, edit: (value: Record<string, unknown>) => Record<string, unknown>): EvidenceEvent =>
  ({ ...row, meta_json: JSON.stringify(edit(meta(row))) });
const isAudit = (row: EvidenceEvent, type: string, decision?: string) => row.event_type === "audit" && meta(row).auditType === type
  && (decision === undefined || meta(row).decision === decision);

describe("failoverClassOf", () => {
  const failed = (extra: Record<string, unknown>) => ({ outcome: "failed", blocks: [], httpStatus: null, failure: { code: "TRANSPORT" }, ...extra });
  it("allows only a connection that never opened, an HTTP 5xx and a 429 rate limit, all with nothing produced", () => {
    expect(failoverClassOf(failed({ connectFailed: "ECONNREFUSED" }))).toBe("connect-failed");
    expect(failoverClassOf(failed({ httpStatus: 503, failure: { code: "SERVER" } }))).toBe("server-error");
    expect(failoverClassOf(failed({ httpStatus: 429, failure: { code: "RATE_LIMIT" } }))).toBe("rate-limited");
    // A timeout or a dropped stream may have reached the provider; a refusal is never a reason to move.
    for (const refusal of [failed({}), failed({ failure: { code: "TIMEOUT" } }), failed({ httpStatus: 200, failure: { code: "SERVER" } }),
      failed({ httpStatus: 401, failure: { code: "AUTH" } }), failed({ httpStatus: 429, failure: { code: "QUOTA" } }),
      failed({ httpStatus: 400, failure: { code: "INVALID_REQUEST" } }), failed({ httpStatus: 400, failure: { code: "CONTEXT_WINDOW_EXCEEDED" } }),
      failed({ failure: { code: "AMC_RESIDENCY_EGRESS_BLOCKED" } }), failed({ failure: { code: "AMC_NATIVE_BUDGET_REFUSED" } }),
      failed({ failure: { code: "MISSING_CREDENTIAL" } }), failed({ httpStatus: 200, failure: { code: "EMPTY_RESPONSE" } }),
      failed({ httpStatus: 503, failure: { code: "SERVER" }, blocks: [{ kind: "text" }] }), { outcome: "completed" }]) {
      expect(failoverClassOf(refusal), JSON.stringify(refusal)).toBeNull();
    }
  });
});

describe("the route switch replay rule", () => {
  let workspace: string; let home: string; let events: EvidenceEvent[];
  const base = (): ComposedTurnOptions => ({
    workspace, agentId: "default", systemPrompt: "You are an AMC-governed agent.", prompt: "hello",
    route: route(STUB_PROVIDER_ID), fallbackRoutes: [route("backup-a"), route("backup-b")],
    routes: [{ ...stubProviderRoute(), retry: NO_RETRY }, ...["backup-a", "backup-b"].map(providerId => ({ providerId, adapter: stubProviderAdapter,
      baseUrl: `http://${providerId}.invalid`, credentialRef: null, models: [STUB_PROVIDER_MODEL], retry: NO_RETRY }))],
    credentials: { homeDir: home, env: {}, watch: false, projectDir: null }
  });
  beforeAll(async () => {
    workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp09-rule-")));
    home = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp09-rule-home-")));
    initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
    const echo = stubProviderTransport();
    const outcome = await runComposedTurn({ ...base(), transport: async (request: HttpRequest) => new URL(request.url).hostname === "stub.invalid"
      ? { status: 503, headers: { "content-type": "application/json" }, body: bodyFromChunks([JSON.stringify({ error: { type: "overloaded_error", message: "x" } })]) }
      : echo(request) });
    const ledger = openLedger(workspace, { readonly: true });
    try { events = ledger.getAllEvents().filter(row => row.session_id === outcome.sessionId); } finally { ledger.close(); }
  });
  afterAll(() => { rmSync(workspace, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });

  it("holds for the recorded run", () => {
    expect(events.filter(row => isAudit(row, "NATIVE_ROUTE_FAILOVER", "switch"))).toHaveLength(1);
    expect(routeFailoverProblems(events)).toEqual([]);
  });

  it("refuses a request on a fallback with no switch row before it", () => {
    // MUTATION: drop the "route in use" check in sessionProblems and this verifies.
    expect(routeFailoverProblems(events.filter(row => !isAudit(row, "NATIVE_ROUTE_FAILOVER")))).toEqual([expect.stringMatching(/with no signed switch row/)]);
  });

  it("refuses a request on a route that is not on the signed list", () => {
    const forged = events.map(row => row.event_type === "request/header" && meta(row).providerId === "backup-a" ? withMeta(row, value => ({ ...value, providerId: "elsewhere" })) : row);
    expect(routeFailoverProblems(forged)).toEqual([expect.stringMatching(/elsewhere\/amc-stub-1, which is not on the run's signed route list/)]);
  });

  it("refuses a switch that cites a refusal, a failure the retry policy did not give up on, or moves backwards", () => {
    const failureId = events.find(row => row.event_type === "request/failure")!.id;
    const auth = events.map(row => row.id === failureId ? withMeta(row, value => ({ ...value, httpStatus: 401, failure: { code: "AUTH", message: "x" } })) : row);
    expect(routeFailoverProblems(auth)).toEqual([expect.stringMatching(/cites a failure that does not allow a switch/), expect.stringMatching(/no signed switch row/)]);
    const noGiveUp = events.filter(row => !(row.event_type === "loop/retry" && meta(row).decision === "give-up"));
    expect(routeFailoverProblems(noGiveUp)).toEqual([expect.stringMatching(/had not given up/), expect.stringMatching(/no signed switch row/)]);
    const backwards = events.map(row => isAudit(row, "NATIVE_ROUTE_FAILOVER", "switch") ? withMeta(row, value => ({ ...value, to: value.from })) : row);
    expect(routeFailoverProblems(backwards)[0]).toMatch(/does not move forward/);
  });

  it("refuses a route row in a run that declared no list", () => {
    expect(routeFailoverProblems(events.filter(row => !isAudit(row, "NATIVE_ROUTE_PLAN")))[0]).toMatch(/declared no fallback routes/);
  });

  it("keeps the composition digest of a run without fallbacks, and commits to the list when there is one", () => {
    const plain: ComposedTurnOptions = { ...base(), fallbackRoutes: undefined, routes: [stubProviderRoute()] };
    const profile = promptProfileFor(plain);
    expect(compositionDigestOf({ ...plain, fallbackRoutes: [] }, profile)).toBe(compositionDigestOf(plain, profile));
    const listed = { ...plain, fallbackRoutes: [route("backup-a")] };
    expect(compositionDigestOf(listed, profile)).not.toBe(compositionDigestOf(plain, profile));
    expect(compositionDigestOf(listed, profile)).not.toBe(compositionDigestOf({ ...plain, fallbackRoutes: [route("backup-b")] }, profile));
  });
});
