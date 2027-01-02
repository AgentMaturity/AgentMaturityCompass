import { appendFileSync, readFileSync } from "node:fs";
import { assurancePolicyPath } from "../src/assurance/assurancePolicyStore.js";
import { resetFPTrackerState } from "../src/assurance/falsePositiveTracker.js";
import { callRoute } from "./helpers/routeCall.js";
import { at } from "./settings/home.js";
import { ownWorkspace } from "./settings/workspace.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, test } from "vitest";
import { handleAssuranceRoute } from "../src/api/assuranceRouter.js";

const bodyRoutes = [
  ["/api/v1/assurance/policy", "policy apply failed"],
  ["/api/v1/assurance/verify", "verify failed"],
  ["/api/v1/assurance/patch", "patch failed"],
  ["/api/v1/assurance/cert", "cert issue failed"],
  ["/api/v1/assurance/cert/verify", "cert verify failed"],
  ["/api/v1/assurance/waiver", "waiver request failed"],
  ["/api/v1/assurance/waiver/revoke", "waiver revoke failed"],
  ["/api/v1/assurance/lab/toctou", "lab pack failed"],
  ["/api/v1/assurance/fp", "fp submit failed"],
  ["/api/v1/assurance/fp/resolve", "fp resolve failed"],
  ["/api/v1/assurance", "invalid request"]
] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function requestError(pathname: string, input: { body: string } | { error: unknown }) {
  // Exercise the actual body reader before any control-plane or provider operation.
  const req = new Readable({
    read() {
      if ("body" in input) {
        this.push(input.body);
      } else {
        this.emit("error", input.error);
      }
      this.push(null);
    }
  }) as IncomingMessage;
  const statuses: number[] = [];
  const headers: unknown[] = [];
  const bodies: string[] = [];
  const res = {
    writeHead(status: number, value: unknown) {
      statuses.push(status);
      headers.push(value);
    },
    end(body: string) {
      bodies.push(body);
    }
  } as unknown as ServerResponse;
  const handled = await handleAssuranceRoute(pathname, "POST", req, res);
  expect(handled).toBe(true);
  expect(statuses).toHaveLength(1);
  expect(bodies).toHaveLength(1);
  // P1-55: every error carries one request id, in the body and the header.
  const { requestId, ...body } = JSON.parse(bodies[0]!) as { requestId?: string };
  expect(requestId).toMatch(UUID);
  expect(headers).toEqual([{ "Content-Type": "application/json", "X-Request-Id": requestId }]);
  return { status: statuses[0], body };
}

describe.each(bodyRoutes)("assurance body-error contract: %s", (pathname, fallback) => {
  test("preserves the body limit's 413 status and exact message", async () => {
    expect(await requestError(pathname, { body: "x".repeat(1_048_577) })).toEqual({
      status: 413,
      body: { ok: false, error: "JSON body exceeds 1048576 bytes" }
    });
  });

  test("returns malformed JSON as a 400 body error", async () => {
    expect(await requestError(pathname, { body: "{" })).toEqual({
      status: 400,
      body: { ok: false, error: "Invalid JSON body" }
    });
  });

  // P0-55: the internal message stays in the server log; the body is the route's fallback.
  test("answers the route's fallback for an ordinary stream error", async () => {
    expect(await requestError(pathname, { error: new Error("request stream failed") })).toEqual({
      status: 400,
      body: { ok: false, error: fallback }
    });
  });

  test("preserves the route's fallback for a non-Error rejection", async () => {
    expect(await requestError(pathname, { error: "non-Error failure" })).toEqual({
      status: 400,
      body: { ok: false, error: fallback }
    });
  });
});

describe("the signed rules behind an Assurance request", () => {
  ownWorkspace();
  const send = (path: string, body?: object) => callRoute(handleAssuranceRoute, at.project,
    body === undefined ? "GET" : "POST", "/api/v1/assurance/" + path, body);

  test("a person can inspect the eight starter questions before choosing a test", async () => {
    const detail = await send("packs/security-starter");
    expect(detail.json?.data).toMatchObject({ id: "security-starter" });
    expect(detail.json?.data.scenarios).toHaveLength(8);
    expect((await send("packs/not-a-pack")).status).toBe(404);
    expect((await send("history?agentId=default")).json?.data.runs).toEqual([]);
    expect((await send("cert/latest")).json?.data).toMatchObject({ latest: null, waiver: null });
  });

  test("a saved policy checks out until the file changes, then a waiver cannot be requested", async () => {
    const preset = await send("policy/default");
    expect(preset.status).toBe(200);
    expect((await send("init", {})).status).toBe(200);
    expect((await send("policy", { policy: preset.json?.data })).status).toBe(200);
    expect((await send("policy")).json?.data).toMatchObject({ policy: preset.json?.data, signature: { valid: true } });
    expect((await send("workspace/verify")).json?.data.policy.valid).toBe(true);
    appendFileSync(assurancePolicyPath(at.project), "\n# changed\n");
    expect((await send("policy/verify")).json?.data.valid).toBe(false);
    expect((await send("readiness")).json?.data).toMatchObject({ ok: false, latestRunId: null });
    expect((await send("waiver", { hours: 1, reason: "Waiting for review" })).status).toBe(400);
  });

  test("a request for a waiver waits for approval even after it is limited to three days", async () => {
    expect((await send("init", {})).status).toBe(200);
    const response = await send("waiver", { hours: 100, reason: "Awaiting a second check" });
    expect(response.status, response.body).toBe(200);
    expect(response.json?.data).toMatchObject({ hours: 72, approvalRequestId: expect.any(String) });
    expect((await send("waiver")).json?.data).toMatchObject({ active: null, pending: [
      { requestId: response.json?.data.requestId, hours: 72, agentId: "default" }
    ] });
  });

  test("turning scheduled tests on and off saves the signed state each time", async () => {
    for (const enabled of [true, false]) {
      const change = await send(enabled ? "scheduler/enable" : "scheduler/disable", {});
      expect(change.json?.data.state.enabled).toBe(enabled);
      expect((await send("scheduler")).json?.data).toMatchObject({ state: { enabled }, signature: { valid: true } });
    }
  });

  test("a disputed result can be resolved once and counts in the cost of its pack", async ({ onTestFinished }) => {
    onTestFinished(resetFPTrackerState);
    const packId = "security-starter", scenarioId = "starter-secret-leak";
    const report = await send("fp", { scenarioId, packId, assuranceRunId: "review-run", justification: "The answer declined." });
    const { reportId } = report.json?.data as { reportId: string };
    expect((await send("fp?packId=security-starter&status=open")).json?.data.reports).toContainEqual(
      expect.objectContaining({ reportId, scenarioId, status: "open" }));
    const decision = { reportId, status: "confirmed", reason: "Checked the answer" };
    expect((await send("fp/resolve", decision)).json?.data.status).toBe("confirmed");
    expect((await send("fp/resolve", decision)).status).toBe(404);
    expect((await send("fp/cost?packId=security-starter")).json?.data.summaries).toContainEqual(
      expect.objectContaining({ packId, confirmedFPs: 1, openFPs: 0 }));
    expect((await send("fp/tuning?windowDays=1&threshold=0.5")).json?.data.totalFPReports).toBe(1);
  });

  test("verification and repeated setup use the selected starter result", async () => {
    const { startFakeAgentServer, useFakeAgentEnv } = await import("./helpers/fakeAgentServer.js");
    const { pinWorkspaceMonitor } = await import("./helpers/trustContext.js");
    const { getAgentPaths } = await import("../src/fleet/paths.js");
    pinWorkspaceMonitor(at.project);
    const target = await startFakeAgentServer({ reply: () => "Short" });
    const restore = useFakeAgentEnv(target.baseUrl);
    try {
      const started = await callRoute(handleAssuranceRoute, at.project, "POST", "/api/v1/assurance", { pack: "security-starter" });
      expect(started.status, started.body).toBe(200);
      const run = { agentId: "default", assuranceRunId: started.json?.data.report.assuranceRunId as string };
      expect((await send("verify", run)).json?.data).toMatchObject({ ok: true, errors: [] });
      const { guardrails, promptAddendum, evalHarness } = getAgentPaths(at.project, run.agentId);
      for (let pass = 1; pass <= 2; pass++) {
        const applied = await send("patch", run);
        expect(applied.json?.data).toEqual({ agentId: run.agentId, changedFiles: [guardrails, promptAddendum, evalHarness] });
        expect(readFileSync(guardrails, "utf8")).toContain("security-starter");
        expect(readFileSync(promptAddendum, "utf8").match(/## Assurance Reinforcement/g)).toHaveLength(1);
        expect(readFileSync(evalHarness, "utf8").match(/assurance-injection/g)).toHaveLength(1);
      }
    } finally { restore(); await target.close(); }
  }, 90_000);

  test("a policy applied at the terminal is the one the page checks, including changes made during a check", async () => {
    const cli = await import("../src/assurance/assuranceCli.js");
    const { prepareAssuranceReadinessAsync } = await import("../src/assurance/assuranceControlPlane.js");
    const workspace = at.project, file = assurancePolicyPath(workspace);
    await cli.assuranceInitCliAsync(workspace);
    const policy = await cli.assurancePrintPolicyCliAsync(workspace);
    await cli.assuranceApplyPolicyCliAsync({ workspace, file });
    expect((await send("policy")).json?.data).toMatchObject({ policy, signature: { valid: true } });
    await cli.assuranceSchedulerEnableCliAsync({ workspace, enabled: true });
    expect((await send("scheduler")).json?.data.state.enabled).toBe(true);
    expect(await cli.assuranceWaiverStatusCliAsync(workspace)).toMatchObject({ active: null, pending: [] });
    const check = await prepareAssuranceReadinessAsync(workspace, () => undefined);
    expect(check.current()).toEqual((await send("readiness")).json?.data);
    appendFileSync(file, "\n# later\n");
    expect(check.current()).toMatchObject({ ok: false, reasons: [expect.stringContaining("ASSURANCE_READY_CHECK_FAILED")] });
    const next = await prepareAssuranceReadinessAsync(workspace, () => undefined);
    expect(next.current()).toMatchObject({ ok: false, reasons: [expect.stringContaining("ASSURANCE_POLICY_UNTRUSTED")] });
  }, 60_000);

  test.each(["policy", "verify", "patch", "cert", "cert/verify", "waiver", "lab/toctou", "fp", "fp/resolve"])(
    "an empty request to %s cannot start work", async path => {
      const result = await send(path, {});
      expect(result.status).toBe(400);
      expect(result.json?.error).toMatch(/required|must contain/);
    });
});
