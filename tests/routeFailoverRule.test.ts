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
  it("allows only a connection that never opened, a 503 or 529, and a 429 rate limit, all with nothing produced (review H3)", () => {
    expect(failoverClassOf(failed({ connectFailed: "ECONNREFUSED" }))).toBe("connect-failed");
    expect(failoverClassOf(failed({ httpStatus: 503, failure: { code: "SERVER" } }))).toBe("unavailable");
    expect(failoverClassOf(failed({ httpStatus: 529, failure: { code: "SERVER" } }))).toBe("unavailable");
    expect(failoverClassOf(failed({ httpStatus: 429, failure: { code: "RATE_LIMIT" } }))).toBe("rate-limited");
    // MUTATION: accept any 5xx and the 500, 502 and 504 rows below move the session.
    for (const refusal of [failed({}), failed({ failure: { code: "TIMEOUT" } }), failed({ httpStatus: 500, failure: { code: "SERVER" } }),
      failed({ httpStatus: 502, failure: { code: "SERVER" } }), failed({ httpStatus: 504, failure: { code: "SERVER" } }),
      failed({ httpStatus: 200, failure: { code: "SERVER" } }), failed({ httpStatus: 401, failure: { code: "AUTH" } }),
      failed({ httpStatus: 429, failure: { code: "QUOTA" } }), failed({ httpStatus: 400, failure: { code: "INVALID_REQUEST" } }),
      failed({ httpStatus: 400, failure: { code: "CONTEXT_WINDOW_EXCEEDED" } }), failed({ failure: { code: "AMC_RESIDENCY_EGRESS_BLOCKED" } }),
      failed({ failure: { code: "AMC_NATIVE_BUDGET_REFUSED" } }), failed({ failure: { code: "MISSING_CREDENTIAL" } }),
      failed({ httpStatus: 200, failure: { code: "EMPTY_RESPONSE" } }), failed({ httpStatus: 503, failure: { code: "SERVER" }, blocks: [{ kind: "text" }] }),
      failed({ httpStatus: 503, failure: { code: "SERVER" }, usage: { reported: true } }), { outcome: "completed" }]) {
      expect(failoverClassOf(refusal), JSON.stringify(refusal)).toBeNull();
    }
  });
});

describe("the route switch replay rule", () => {
  let workspace: string; let home: string; let events: EvidenceEvent[]; let skipRun: EvidenceEvent[];
  const routes = (ids: readonly string[]) => [{ ...stubProviderRoute(), retry: NO_RETRY }, ...ids.map(providerId => ({ providerId, adapter: stubProviderAdapter,
    baseUrl: `http://${providerId}.invalid`, credentialRef: null, models: [STUB_PROVIDER_MODEL], retry: NO_RETRY }))];
  const base = (): ComposedTurnOptions => ({
    workspace, agentId: "default", systemPrompt: "You are an AMC-governed agent.", prompt: "hello",
    route: route(STUB_PROVIDER_ID), fallbackRoutes: [route("backup-a"), route("backup-b")], routes: routes(["backup-a", "backup-b"]),
    credentials: { homeDir: home, env: {}, watch: false, projectDir: null, workspace: null }
  });
  /** Turn 1 answers on stub; turn 2 meets a 503 on stub and moves. `refused` hosts answer 503 too. */
  const transport = (refused: readonly string[] = []) => {
    const echo = stubProviderTransport();
    let primary = 0;
    return async (request: HttpRequest) => {
      const host = new URL(request.url).hostname;
      if (host === "stub.invalid" ? primary++ > 0 : refused.includes(host)) {
        return { status: 503, headers: { "content-type": "application/json" }, body: bodyFromChunks([JSON.stringify({ error: { type: "overloaded_error", message: "x" } })]) };
      }
      return echo(request);
    };
  };
  const read = (sessionId: string) => {
    const ledger = openLedger(workspace, { readonly: true });
    try { return ledger.getAllEvents().filter(row => row.session_id === sessionId); } finally { ledger.close(); }
  };
  beforeAll(async () => {
    workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp09-rule-")));
    home = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp09-rule-home-")));
    initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
    const outcome = await runComposedTurn({ ...base(), transport: transport(), onReady: handle => { handle.queue("and again"); } });
    events = read(outcome.sessionId);
    // backup-a answers 503 as well, so the session moves stub -> backup-a -> backup-b.
    const walked = await runComposedTurn({ ...base(), transport: transport(["backup-a.invalid"]), onReady: handle => { handle.queue("and again"); } });
    skipRun = read(walked.sessionId);
  }, 60_000); // two whole composed runs
  afterAll(() => { rmSync(workspace, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });
  const failures = (rows: readonly EvidenceEvent[]) => rows.filter(row => row.event_type === "request/failure");

  it("holds for the recorded runs", () => {
    expect(events.filter(row => isAudit(row, "NATIVE_ROUTE_FAILOVER", "switch"))).toHaveLength(1);
    expect(routeFailoverProblems(events)).toEqual([]);
    expect(skipRun.filter(row => isAudit(row, "NATIVE_ROUTE_FAILOVER", "switch"))).toHaveLength(2);
    expect(routeFailoverProblems(skipRun)).toEqual([]);
  });

  it("refuses a request on a fallback with no switch row before it", () => {
    // MUTATION: drop the "route in use" check in SessionCheck.header and this verifies.
    expect(routeFailoverProblems(events.filter(row => !isAudit(row, "NATIVE_ROUTE_FAILOVER")))).toEqual([expect.stringMatching(/with no signed switch row/)]);
  });

  it("refuses a request on a route that is not on the signed list", () => {
    const forged = events.map(row => row.event_type === "request/header" && meta(row).providerId === "backup-a" ? withMeta(row, value => ({ ...value, providerId: "elsewhere" })) : row);
    expect(routeFailoverProblems(forged)).toEqual([expect.stringMatching(/elsewhere\/amc-stub-1, which is not on the session's signed route list/)]);
  });

  it("(M1a) refuses a session that sent requests on two routes and declared no list", () => {
    // MUTATION: return early from SessionCheck.header when no list is declared and this verifies.
    const noList = events.filter(row => !isAudit(row, "NATIVE_ROUTE_PLAN") && !isAudit(row, "NATIVE_ROUTE_FAILOVER"));
    expect(routeFailoverProblems(noList)).toEqual([expect.stringMatching(/went to backup-a\/amc-stub-1 although the session used stub\/amc-stub-1 and declared no signed fallback list/)]);
  });

  it("(M1b) refuses a switch citing a failure from an earlier turn when the route took requests since", () => {
    // A copy of the 503 (with its give-up row) placed in turn 1, before turn 2's request on stub; the switch cites the copy.
    // MUTATION: drop the latest-failure check in switchProblem and this verifies.
    const failure = failures(events)[0]!, giveUp = events.find(row => row.event_type === "loop/retry" && meta(row).outcomeEventId === failure.id)!;
    const turn2Header = events.findIndex((row, index) => row.event_type === "request/header" && index > events.findIndex(other => other.event_type === "request/response"));
    const header = { ...events.find(row => row.id === meta(failure).headerEventId)!, id: "forged-early-header" };
    const copy = withMeta({ ...failure, id: "forged-early-failure" }, value => ({ ...value, headerEventId: header.id }));
    const copyGiveUp = withMeta({ ...giveUp, id: "forged-give-up" }, value => ({ ...value, outcomeEventId: copy.id }));
    const forged = [...events.slice(0, turn2Header), header, copy, copyGiveUp, ...events.slice(turn2Header)]
      .map(row => isAudit(row, "NATIVE_ROUTE_FAILOVER", "switch") ? withMeta(row, value => ({ ...value, failureEventId: copy.id })) : row);
    expect(routeFailoverProblems(forged)[0]).toMatch(/cites a failure that is not the latest on the route it leaves/);
  });

  it("(M1c) refuses a skip row citing a failure the session did not record", () => {
    // MUTATION: drop the recorded-failure check for skip rows and this verifies.
    const forged = events.flatMap(row => isAudit(row, "NATIVE_ROUTE_FAILOVER", "switch")
      ? [withMeta({ ...row, id: "forged-skip" }, value => ({ ...value, decision: "skip", route: { providerId: "backup-b", model: STUB_PROVIDER_MODEL }, reason: "residency", failureEventId: "no-such-failure" })), row]
      : [row]);
    expect(routeFailoverProblems(forged)).toEqual([expect.stringMatching(/skip row forged-skip cites a failure this session did not record/)]);
  });

  it("(M1d) refuses a switch that jumps a listed route with no skip row for it", () => {
    // MUTATION: drop the jumped-route check in switchProblem and this verifies.
    const forged = events.map(row => isAudit(row, "NATIVE_ROUTE_FAILOVER", "switch") ? withMeta(row, value => ({ ...value, to: { providerId: "backup-b", model: STUB_PROVIDER_MODEL } })) : row)
      .map(row => row.event_type === "request/header" && meta(row).providerId === "backup-a" ? withMeta(row, value => ({ ...value, providerId: "backup-b" })) : row);
    expect(routeFailoverProblems(forged)).toEqual([expect.stringMatching(/jumps backup-a\/amc-stub-1 with no skip row for it/), expect.stringMatching(/no signed switch row/)]);
  });

  it("(H1) refuses a switch away from a route that took an earlier attempt of the same step", () => {
    // MUTATION: drop the stepTookRequest check in switchProblem and this verifies.
    const failure = failures(events)[0]!;
    const at = events.indexOf(failure), took = withMeta({ ...failure, id: "forged-2xx" }, value => ({ ...value, httpStatus: 200 }));
    const forged = [...events.slice(0, at), took, ...events.slice(at)];
    expect(routeFailoverProblems(forged)).toEqual([expect.stringMatching(/leaves a route that took a request of that step/), expect.stringMatching(/no signed switch row/)]);
  });

  it("refuses a switch that cites a refusal or a failure the retry policy did not give up on, or moves backwards", () => {
    const failureId = failures(events)[0]!.id;
    const auth = events.map(row => row.id === failureId ? withMeta(row, value => ({ ...value, httpStatus: 401, failure: { code: "AUTH", message: "x" } })) : row);
    expect(routeFailoverProblems(auth)).toEqual([expect.stringMatching(/cites a failure that does not allow a move/), expect.stringMatching(/no signed switch row/)]);
    const noGiveUp = events.filter(row => !(row.event_type === "loop/retry" && meta(row).decision === "give-up"));
    expect(routeFailoverProblems(noGiveUp)).toEqual([expect.stringMatching(/had not given up/), expect.stringMatching(/no signed switch row/)]);
    const backwards = events.map(row => isAudit(row, "NATIVE_ROUTE_FAILOVER", "switch") ? withMeta(row, value => ({ ...value, to: value.from })) : row);
    expect(routeFailoverProblems(backwards)[0]).toMatch(/does not move forward/);
  });

  it("refuses a request back on the first route after a move, a later run starting there, or a changed list (stickiness)", () => {
    // MUTATION: reset the route in use at session/resume in SessionCheck and the appended request verifies.
    const primaryHeader = events.find(row => row.event_type === "request/header" && meta(row).providerId === "stub")!;
    const resume = { ...events[0]!, id: "forged-resume", event_type: "session/resume" } as EvidenceEvent;
    const back = [...events, resume, { ...primaryHeader, id: "forged-back" }];
    expect(routeFailoverProblems(back)).toEqual([expect.stringMatching(/request forged-back went to stub\/amc-stub-1 while the route in use was backup-a/)]);
    const plan = events.find(row => isAudit(row, "NATIVE_ROUTE_PLAN"))!;
    const restart = [...events, resume, { ...plan, id: "forged-plan" }];
    expect(routeFailoverProblems(restart)).toEqual([expect.stringMatching(/starts the run on stub\/amc-stub-1, not on the route the session is on/)]);
    const changed = [...events, withMeta({ ...plan, id: "forged-list" }, value => ({ ...value, fallbacks: [{ providerId: "backup-b", model: STUB_PROVIDER_MODEL }], startsOn: value.fallbacks }))];
    expect(routeFailoverProblems(changed)[0]).toMatch(/differs from the list this session declared first/);
  });

  it("refuses a route row in a session that declared no list", () => {
    expect(routeFailoverProblems(events.filter(row => !isAudit(row, "NATIVE_ROUTE_PLAN")))[0]).toMatch(/declared no fallback routes|declared no signed fallback list/);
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
