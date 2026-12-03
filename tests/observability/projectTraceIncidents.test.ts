import { createServer } from "node:http";
import { join } from "node:path";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  governanceFixture,
  cleanupGovernanceFixtures,
  loginAs,
  AGENT,
} from "../governor/governanceFixture.js";
import { ensureLeaseRevocationStore, issueLeaseForCli } from "../../src/leases/leaseCli.js";
import { workspaceIdFromDirectory } from "../../src/workspaces/workspaceId.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import {
  FixedCredentials,
  LOOP_MODEL,
  LOOP_PROVIDER,
  scriptedAdapter,
  silentTransport,
  textStep,
} from "../helpers/agentLoopHarness.js";
import { AdapterRegistry } from "../../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../../src/llm/adapter/llmRuntime.js";
import { nativeTrialRunner } from "../../src/experiments/nativeTrialRunner.js";
import { writeRuntimeFirewallPolicy } from "../../src/runtime/firewall.js";
import { handleOtlpHttp } from "../../src/watch/otlpReceiver.js";
import { listProjectedSpans, projectionLeaseRoute } from "../../src/watch/traceProjection.js";
import { changeProjectTraceGrant } from "../../src/watch/projectTraceGrants.js";
import {
  saveProjectMetric,
  saveProjectMonitor,
  projectMetricDirectory,
} from "../../src/observability/projectTraceMetrics.js";
import { checkProjectMonitor } from "../../src/observability/projectTraceMonitor.js";
import {
  configureIncidentSink,
  deliverProjectIncident,
  flagProjectIncident,
  linkIncidentCase,
  projectIncidentRecurrence,
  projectIncidentStatus,
} from "../../src/observability/projectTraceIncidents.js";
import { registerProjectTraceMetricCommands } from "../../src/observability/projectTraceMetricCommands.js";
import { editDataset } from "../../src/eval/datasetRevisions.js";
import { createTraceCase, changeTraceCase, publishTraceCase } from "../../src/casebooks/traceCaseReview.js";
import { freezeReviewedDataset } from "../../src/casebooks/reviewedDatasetCasebook.js";
import {
  createExperiment,
  setExperimentBaseline,
  setExperimentCandidate,
} from "../../src/experiments/experimentRunner.js";
import { runExecutedExperimentAsync } from "../../src/experiments/executedExperiment.js";
import { createDecisionPacket } from "../../src/experiments/decisionPacket.js";
import { signHexDigest, getPrivateKeyPem } from "../../src/crypto/keys.js";
import { sha256Hex } from "../../src/utils/hash.js";

const cwd = process.cwd();
afterEach(() => {
  process.chdir(cwd);
  vi.restoreAllMocks();
  cleanupGovernanceFixtures();
});
async function fixture() {
  const { workspace } = governanceFixture(),
    scope = { agentId: AGENT, projectId: "support" };
  const owner = loginAs(workspace, "alerts-owner", ["OWNER"]),
    ops = loginAs(workspace, "alerts-operator", ["OPERATOR"]),
    other = loginAs(workspace, "alerts-other", ["OPERATOR"]);
  await changeProjectTraceGrant(
    workspace,
    { action: "issue", ...scope, subjectUserId: ops.userId, expiresMs: Date.now() + 300000 },
    () => owner.userId
  );
  ensureLeaseRevocationStore(workspace);
  const { token } = issueLeaseForCli({
    workspace,
    workspaceId: workspaceIdFromDirectory(workspace),
    agentId: AGENT,
    ttl: "5m",
    scopes: "hook:observe",
    routes: "/hooks/otlp," + projectionLeaseRoute(scope.projectId),
    models: "*",
    rpm: 100,
    tpm: 100,
    claimKind: "synthetic_example",
  });
  const post = async (n: number, status: number) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url!, "http://127.0.0.1");
      void handleOtlpHttp({ workspace, req, res, url, pathname: url.pathname });
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    try {
      const body = {
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: "e".repeat(32),
                    spanId: n.toString(16).padStart(16, "0"),
                    status: { code: status },
                    name: "operator-private-sentinel",
                    attributes: [{ key: "openinference.span.kind", value: { stringValue: "TOOL" } }],
                  },
                ],
              },
            ],
          },
        ],
      };
      const response = await fetch(
        "http://127.0.0.1:" + (server.address() as { port: number }).port + "/v1/traces",
        {
          method: "POST",
          headers: { "x-amc-lease": token, "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      );
      expect(response.status).toBe(200);
      await response.text();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((ok) => server.close(() => ok()));
    }
  };
  const metricId = saveProjectMetric(workspace, {
    schema: "amc.project-trace-metric/v1",
    ...scope,
    name: "Error rate",
    operation: "error_rate",
    groupBy: "kind",
    traffic: "synthetic_example",
    minimum: 1,
    windowMs: 60000,
  });
  const monitorId = saveProjectMonitor(workspace, {
    schema: "amc.project-trace-monitor/v1",
    ...scope,
    name: "Support",
    metricId,
    direction: "above",
    threshold: 0.5,
    owner: "local",
    delayMs: 0,
    breachWindows: 1,
    recoveryWindows: 1,
  });
  await post(1, 2);
  await post(2, 2);
  await new Promise((resolve) => setTimeout(resolve, 3));
  const end = Date.now();
  const result = await checkProjectMonitor(workspace, scope, monitorId, end);
  expect(result.record.transition).toBe("breach");
  return {
    workspace,
    scope,
    post,
    end,
    monitorId,
    breach: result.record,
    owner,
    ops,
    other,
    ctx: { workspace, session: ops.tokenFile, scope, monitorId },
  };
}
describe("signed local incident actions", () => {
  it("checks scoped roles, equal retries, finite silence, failure receipts, no raw delivery and recovery", async () => {
    const f = await fixture(),
      { ctx, workspace, scope, end, monitorId } = f;
    process.chdir(workspace);
    const p = new Command().exitOverride();
    registerProjectTraceMetricCommands(p);
    const logs = vi.spyOn(console, "log").mockImplementation(() => {});
    await p.parseAsync([
      "node",
      "amc",
      "incident",
      "status",
      monitorId,
      "--agent",
      AGENT,
      "--project",
      scope.projectId,
      "--breach-end",
      String(end),
      "--session-token-file",
      f.ops.tokenFile,
    ]);
    expect(JSON.parse(String(logs.mock.calls[0]?.[0]))).toMatchObject({
      acknowledged: false,
      silenced: false,
      sink: null,
    });
    expect(() => projectIncidentStatus({ ...ctx, session: f.other.tokenFile }, end)).toThrow(
      /grant|operator/
    );
    await expect(deliverProjectIncident(ctx, end, "breach")).rejects.toThrow("configured");
    const [a, b] = await Promise.all([1, 2].map(() => flagProjectIncident(ctx, end, "ack", "triaged")));
    expect(a).toEqual(b);
    await expect(flagProjectIncident(ctx, end, "silence", "invalid", end - 1)).rejects.toThrow("expire");
    await configureIncidentSink(ctx, "operations");
    await flagProjectIncident(ctx, end, "silence", "quiet window", Date.now() + 10000);
    expect(await deliverProjectIncident(ctx, end, "breach")).toMatchObject({ state: "silenced" });
    const now = Date.now() + 70000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const dest = join(workspace, projectMetricDirectory(workspace, scope), "outbox", "operations");
    mkdirSync(join(workspace, projectMetricDirectory(workspace, scope), "outbox"), { recursive: true });
    writeFileSync(dest, "blocked local outlet");
    const failure = await deliverProjectIncident(ctx, end, "breach");
    expect(failure).toMatchObject({ state: "error", recorded: true });
    expect(await deliverProjectIncident(ctx, end, "breach")).toMatchObject({
      state: "error",
      recorded: false,
    });
    rmSync(dest);
    const results = await Promise.all([1, 2].map(() => deliverProjectIncident(ctx, end, "breach")));
    expect(results.map((r) => r.recorded).sort()).toEqual([false, true]);
    expect(readdirSync(dest)).toHaveLength(1);
    const notice = readFileSync(join(dest, readdirSync(dest)[0]!), "utf8");
    expect(notice).not.toContain("operator-private-sentinel");
    expect(notice).not.toContain("triaged");
    const actions = join(workspace, projectMetricDirectory(workspace, scope), "incidents", monitorId);
    // Restore the on-disk state after the notice reached disk and the process exited before its receipt.
    rmSync(join(actions, readdirSync(actions).sort().at(-1)!));
    expect(await deliverProjectIncident(ctx, end, "breach")).toMatchObject({
      state: "delivered",
      recorded: true,
    });
    expect(readdirSync(dest)).toHaveLength(1);
    expect(readFileSync(join(dest, readdirSync(dest)[0]!), "utf8")).toBe(notice);
    await f.post(3, 1);
    clock.mockReturnValue(now + 1);
    expect((await checkProjectMonitor(workspace, scope, monitorId, now + 1)).record.transition).toBe(
      "recovery"
    );
    expect(await deliverProjectIncident(ctx, end, "recovery")).toMatchObject({
      state: "delivered",
      recorded: true,
    });
    await expect(flagProjectIncident(ctx, end, "ack", "new ack")).rejects.toThrow("recovered");
    const status = projectIncidentStatus(ctx, end);
    expect(status.events.map((r) => r.action)).toEqual([
      "ack",
      "silence",
      "delivery-error",
      "delivered",
      "delivered",
    ]);
    expect(status.recoveredAt).toBe(now + 1);
    clock.mockRestore();
    await changeProjectTraceGrant(
      workspace,
      { action: "revoke", ...scope, subjectUserId: f.ops.userId },
      () => f.owner.userId
    );
    expect(() => projectIncidentStatus(ctx, end)).toThrow("grant");
    expect(projectIncidentStatus({ ...ctx, session: f.owner.tokenFile }, end).events).toHaveLength(5);
    const lastAction = join(actions, readdirSync(actions).sort().at(-1)!);
    const tampered = JSON.parse(readFileSync(lastAction, "utf8"));
    tampered.record.actor = "unauthorized";
    writeFileSync(lastAction, JSON.stringify(tampered));
    expect(() => projectIncidentStatus({ ...ctx, session: f.owner.tokenFile }, end)).toThrow("verification");
  }, 60000);

  it("links only the issue's exact signed review and its verified held-out decision", async () => {
    const f = await fixture(),
      { ctx, workspace, scope, end, breach } = f;
    const dataset = "cases",
      a = loginAs(workspace, "incident-left", ["APPROVER"]),
      b = loginAs(workspace, "incident-right", ["APPROVER"]);
    let revision = editDataset(workspace, dataset, "new", "create", () => {}).revision;
    const spans = listProjectedSpans(workspace, scope).spans;
    async function reviewSpan(s: (typeof spans)[number], expectedHead: string) {
      const source = { ...scope, eventId: s.eventId, leaseId: s.leaseId };
      const draft = await createTraceCase(workspace, ctx.session, {
        source,
        dataset,
        expectedHead,
        prompt: "What was the support policy?",
        reviewers: [a.userId, b.userId],
      });
      for (const [i, reviewer] of [a, b].entries())
        await changeTraceCase(workspace, reviewer.tokenFile, draft.id, i, draft.rubricSha256, {
          action: "label",
          label: { kind: "reference", value: "14 days" },
        });
      return publishTraceCase(workspace, ctx.session, draft.id);
    }
    for (const s of spans) revision = (await reviewSpan(s, revision)).revision;
    const frozen = await freezeReviewedDataset({
      workspace,
      sessionTokenFile: ctx.session,
      name: dataset,
      revision,
      agent: AGENT,
    });
    const { experimentId } = createExperiment({
      workspace,
      agentId: AGENT,
      name: "incident-reviewed",
      casebookId: frozen.casebookId,
    });
    pinWorkspaceMonitor(workspace);
    const baseline = join(workspace, "baseline.txt"),
      candidate = join(workspace, "candidate.txt");
    writeFileSync(baseline, "Baseline config.");
    writeFileSync(candidate, "Candidate config.");
    setExperimentBaseline({ workspace, agentId: AGENT, experimentId, config: { path: baseline } });
    const sha = sha256Hex(readFileSync(candidate));
    writeFileSync(
      candidate + ".sig",
      JSON.stringify({
        digestSha256: sha,
        signature: signHexDigest(sha, getPrivateKeyPem(workspace, "auditor")),
        signedTs: Date.now(),
        signer: "auditor",
      })
    );
    setExperimentCandidate({ workspace, agentId: AGENT, experimentId, candidateFile: candidate });
    writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
    const registry = new AdapterRegistry();
    registry.register({
      providerId: LOOP_PROVIDER,
      baseUrl: "https://fixture.invalid",
      credentialRef: null,
      models: [LOOP_MODEL],
      adapter: scriptedAdapter(Array.from({ length: 4 }, () => textStep("14 days"))),
    });
    const runTrial = nativeTrialRunner({
      workspace,
      agentId: AGENT,
      harnessVersion: "fixture",
      maxSteps: 2,
      route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: { max_tokens: 256 } },
      makeLlm: (session) =>
        new LlmRuntime({
          session,
          registry,
          credentials: new FixedCredentials(),
          transport: silentTransport,
        }),
    });
    const { report } = await runExecutedExperimentAsync({
      workspace,
      agentId: AGENT,
      experimentId,
      mode: "supervise",
      trials: { executorIdentity: "native:offline-fixture", runTrial },
    });
    const policyPath = join(workspace, "incident-gate.json");
    writeFileSync(
      policyPath,
      JSON.stringify({
        minUpliftSuccessRate: 0,
        minUpliftValuePoints: 0,
        minPairedCases: 1,
        valueUnit: "points",
        denyIfRegression: true,
      })
    );
    const decision = await createDecisionPacket({ workspace, agentId: AGENT, experimentId, policyPath });
    const heldout = report.execution!.caseIds[0]!;
    const link = { fingerprint: breach.window.issues[0]!.fingerprint, dataset, revision, exampleId: heldout };
    const caseOnly = await linkIncidentCase(ctx, end, link);
    expect(caseOnly.data.link?.decision).toBeNull();
    const attached = await linkIncidentCase(ctx, end, { ...link, decisionPacket: decision });
    expect(attached.data.link?.decision).toMatchObject({
      runId: report.runId,
      packetSha256: decision.sha256,
      status: decision.payload.status,
    });
    expect(await linkIncidentCase(ctx, end, { ...link, decisionPacket: decision })).toEqual(attached);
    await expect(linkIncidentCase(ctx, end, { ...link, fingerprint: "0".repeat(64) })).rejects.toThrow(
      "issue"
    );
    await expect(
      linkIncidentCase(ctx, end, { ...link, decisionPacket: { ...decision, sha256: "0".repeat(64) } })
    ).rejects.toThrow();
    await f.post(4, 2);
    const later = listProjectedSpans(workspace, scope).spans.find((s) => s.spanId.endsWith("4"))!;
    const other = await reviewSpan(later, revision);
    await expect(
      linkIncidentCase(ctx, end, { ...link, revision: other.revision, exampleId: other.exampleId })
    ).rejects.toThrow("exact issue");

    const from = attached.at;
    const clock = vi.spyOn(Date, "now").mockReturnValue(from + 60001);
    expect(() => projectIncidentRecurrence(ctx, end, caseOnly.sequence, from + 60000)).toThrow("decision link");
    expect(() => projectIncidentRecurrence({ ...ctx, session: f.other.tokenFile }, end, attached.sequence, from + 60000)).toThrow();
    const recurrence = (through: number) => projectIncidentRecurrence(ctx, end, attached.sequence, through);
    expect(recurrence(from + 60000)).toMatchObject({ state: "unknown", gaps: [{ startMs: from, endMs: from + 60000 }] });
    // The first interval includes the independent error inserted during the negative link test above.
    const postedAt = later.receivedMs;
    await checkProjectMonitor(workspace, scope, f.monitorId, from + 60000);
    if (postedAt > from) expect(recurrence(postedAt)).toMatchObject({ state: "absent", gaps: [] });
    expect(recurrence(postedAt + 1)).toMatchObject({ state: "observed", windows: [{ minimumObserved: 1 }] });
    expect(recurrence(from + 60000)).toMatchObject({ state: "observed", gaps: [], windows: [{ state: "observed", observedErrorSpans: 1 }] });
    await f.post(5, 1);
    clock.mockReturnValue(from + 120000);
    await checkProjectMonitor(workspace, scope, f.monitorId, from + 120000);
    clock.mockReturnValue(from + 180000);
    await checkProjectMonitor(workspace, scope, f.monitorId, from + 180000);
    clock.mockReturnValue(from + 180001);
    process.chdir(workspace);
    const program = new Command().exitOverride();
    registerProjectTraceMetricCommands(program);
    const printed = vi.spyOn(console, "log").mockImplementation(() => {});
    await program.parseAsync(["node", "amc", "incident", "recurrence", f.monitorId, "--agent", AGENT,
      "--project", scope.projectId, "--breach-end", String(end), "--link-sequence", String(attached.sequence),
      "--through", String(from + 180001), "--session-token-file", f.ops.tokenFile]);
    expect(JSON.parse(String(printed.mock.calls.at(-1)?.[0]))).toMatchObject({
      state: "observed", decisionPacketSha256: decision.sha256,
      windows: [{ state: "observed" }, { state: "absent", observedErrorSpans: 0 }, { state: "unknown", observedErrorSpans: null }],
      gaps: [{ startMs: from + 180000, endMs: from + 180001 }],
    });
    clock.mockRestore();
  }, 120000);
});
