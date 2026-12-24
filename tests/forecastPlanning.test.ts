import { createServer, request as httpRequest } from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, test, vi } from "vitest";
import { writeAnchoredRun } from "./helpers/sealedRun.js";
import { initWorkspace } from "../src/workspace.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { questionBank } from "../src/diagnostic/questionBank.js";
import type { DiagnosticReport } from "../src/types.js";
import { forecastInitCli, forecastRefreshCli, forecastSchedulerRunNowCli, forecastSchedulerRunNowCliAsync, forecastPolicyApplyCli, forecastPolicyDefaultCli } from "../src/forecast/forecastCli.js";
import { forecastScopeLatestPath } from "../src/forecast/forecastStore.js";
import { verifyLatestForecast } from "../src/forecast/forecastVerifier.js";
import { detectSuspiciousMaturityJump } from "../src/forecast/anomalyDetector.js";
import { createTransformPlan } from "../src/transformation/transformPlanner.js";
import { writeSignedTransformPlan, type TransformPlan } from "../src/transformation/transformTasks.js";
import { appendTransparencyEntry } from "../src/transparency/logChain.js";
import type { ForecastArtifact } from "../src/forecast/forecastSchema.js";
import { rotatePurposeKeys } from "../src/keys/purposeKeys.js";
import { getSigningKey, signHexDigest } from "../src/crypto/keys.js";
import { sha256Hex } from "../src/utils/hash.js";
import { signFileWithAuditor, verifySignedFileWithAuditor } from "../src/org/orgSigner.js";
import { calculateForecast } from "../src/forecast/forecastEngine.js";
import { renderForecastMarkdown } from "../src/forecast/forecastReports.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";

afterEach(() => { vi.useRealTimers(); });
// Real by default; one test makes a second, unverified read of the log return a different (swapped) log.
const transparencyReads = vi.hoisted(() => ({ swapped: null as unknown[] | null }));
vi.mock("../src/transparency/logChain.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/transparency/logChain.js")>();
  return { ...original, readTransparencyEntries: (workspace: string) => transparencyReads.swapped ?? original.readTransparencyEntries(workspace) };
});

const roots: string[] = [];

function newWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-forecast-test-"));
  roots.push(dir);
  process.env.AMC_VAULT_PASSPHRASE = "forecast-test-passphrase";
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  while (roots.length > 0) {
    const dir = roots.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function writeRunFixture(params: {
  workspace: string;
  runId: string;
  ts: number;
  overall: number;
  integrity: number;
  observed: number;
  attested: number;
  selfReported: number;
  correlation: number | null;
}): void {
  const paths = getAgentPaths(params.workspace, "default");
  const run: DiagnosticReport = {
    agentId: "default",
    runId: params.runId,
    ts: params.ts,
    windowStartTs: params.ts - 7 * 24 * 60 * 60 * 1000,
    windowEndTs: params.ts,
    status: "VALID",
    verificationPassed: true,
    trustBoundaryViolated: false,
    trustBoundaryMessage: null,
    integrityIndex: params.integrity,
    trustLabel: "HIGH TRUST",
    targetProfileId: "default",
    layerScores: [
      { layerName: "Strategic Agent Operations", avgFinalLevel: params.overall, confidenceWeightedFinalLevel: params.overall },
      { layerName: "Leadership & Autonomy", avgFinalLevel: params.overall, confidenceWeightedFinalLevel: params.overall },
      { layerName: "Culture & Alignment", avgFinalLevel: params.overall, confidenceWeightedFinalLevel: params.overall },
      { layerName: "Resilience", avgFinalLevel: params.overall, confidenceWeightedFinalLevel: params.overall },
      { layerName: "Skills", avgFinalLevel: params.overall, confidenceWeightedFinalLevel: params.overall }
    ],
    questionScores: questionBank.map((question) => ({
      questionId: question.id,
      claimedLevel: Math.round(params.overall),
      supportedMaxLevel: Math.round(params.overall),
      finalLevel: Math.round(params.overall),
      confidence: params.integrity,
      evidenceEventIds: ["fixture-ev"],
      flags: [],
      narrative: "fixture"
    })),
    inflationAttempts: [],
    unsupportedClaimCount: 0,
    contradictionCount: 0,
    correlationRatio: params.correlation,
    invalidReceiptsCount: 0,
    correlationWarnings: [],
    evidenceCoverage: 1,
    evidenceTrustCoverage: {
      observed: params.observed,
      attested: params.attested,
      selfReported: params.selfReported
    },
    targetDiff: [],
    prioritizedUpgradeActions: [],
    evidenceToCollectNext: [],
    runSealSig: "fixture",
    reportJsonSha256: "fixture"
  };
  // Forecasts read sealed runs only (GAP-WP37), so the fixture seals each run the way the runner does.
  writeAnchoredRun(params.workspace, paths.runsDir, run);
}

function writeTransformHistory(workspace: string, agentId: string): void {
  const baseDir = join(workspace, ".amc", "agents", agentId, "transform");
  const snapshotsDir = join(baseDir, "snapshots");
  mkdirSync(snapshotsDir, { recursive: true });
  const now = Date.now();
  const snapshots = [
    {
      createdTs: now - 4 * 86_400_000,
      tasks: [
        { taskId: "t1", effort: 2, status: "DONE" },
        { taskId: "t2", effort: 2, status: "NOT_STARTED" }
      ]
    },
    {
      createdTs: now - 3 * 86_400_000,
      tasks: [
        { taskId: "t1", effort: 2, status: "DONE" },
        { taskId: "t2", effort: 2, status: "DONE" },
        { taskId: "t3", effort: 1, status: "NOT_STARTED" }
      ]
    },
    {
      createdTs: now - 2 * 86_400_000,
      tasks: [
        { taskId: "t1", effort: 2, status: "DONE" },
        { taskId: "t2", effort: 2, status: "DONE" },
        { taskId: "t3", effort: 1, status: "DONE" }
      ]
    },
    {
      createdTs: now - 1 * 86_400_000,
      tasks: [
        { taskId: "t1", effort: 2, status: "DONE" },
        { taskId: "t2", effort: 2, status: "DONE" },
        { taskId: "t3", effort: 1, status: "DONE" },
        { taskId: "t4", effort: 3, status: "NOT_STARTED" }
      ]
    }
  ];
  for (let i = 0; i < snapshots.length; i += 1) {
    const path = join(snapshotsDir, `${now - (5 - i) * 60_000}.json`);
    // Forecasts read only signed snapshots whose plan scope names this agent.
    writeFileSync(path, JSON.stringify({ ...snapshots[i], scope: { type: "AGENT", agentId } }, null, 2));
    signFileWithAuditor(workspace, path);
  }
  writeFileSync(
    join(baseDir, "latest.json"),
    JSON.stringify(
      {
        tasks: [
          { taskId: "t4", effort: 3, status: "NOT_STARTED" },
          { taskId: "t5", effort: 2, status: "IN_PROGRESS" }
        ]
      },
      null,
      2
    )
  );
}

function validPlanFixture(workspace: string) {
  writeRunFixture({ workspace, runId: "plan-baseline", ts: Date.now(), overall: 2, integrity: 0.95,
    observed: 0.95, attested: 0.03, selfReported: 0.02, correlation: 0.96 });
  return createTransformPlan({ workspace, scope: { type: "AGENT", agentId: "default" }, to: "excellence", preview: true }).plan;
}

/** Writes the signed plan and its transparency record, as `transform plan` and `transform track` do. */
function recordTransformPlan(workspace: string, plan: TransformPlan, type = "TRANSFORM_PLAN_CREATED") {
  const written = writeSignedTransformPlan(workspace, plan);
  appendTransparencyEntry({ workspace, type, agentId: plan.scope.type === "AGENT" ? plan.scope.agentId! : `node:${plan.scope.nodeId!}`,
    artifact: { kind: "policy", sha256: sha256Hex(readFileSync(written.planPath)), id: plan.planId } });
  return written;
}

async function pickPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", () => resolvePromise()));
  const addr = server.address();
  await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  if (!addr || typeof addr === "string") {
    throw new Error("failed to allocate port");
  }
  return addr.port;
}

async function httpGet(url: string, token?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      url,
      {
        method: "GET",
        headers: token ? { "x-amc-admin-token": token } : {}
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on("end", () => resolvePromise({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      }
    );
    req.on("error", rejectPromise);
    req.end();
  });
}

describe("forecast planning", () => {
  test.each([
    ["incomplete fixture", null, "ZodError"],
    ["invalid JSON", "{", "SyntaxError"],
    ["non-array tasks", '{"tasks":{}}', "ZodError"],
    ["null task", '{"tasks":[null]}', "ZodError"]
  ])("refresh survives a malformed transform plan: %s", (_name, contents, problem) => {
    const workspace = newWorkspace();
    writeTransformHistory(workspace, "default");
    if (contents !== null) {
      writeFileSync(join(workspace, ".amc", "agents", "default", "transform", "latest.json"), contents);
    }
    const out = forecastRefreshCli({ workspace, scope: "agent", targetId: "default" });
    const latest = JSON.parse(readFileSync(out.latestPath!, "utf8")) as ForecastArtifact;
    expect(latest.transformPlanInput).toEqual({ outcome: "source_unavailable", reason: expect.stringContaining(problem) });
    expect(latest.etaToTarget.status).toBe("UNKNOWN");
    expect(latest.etaToTarget.expectedDays).toBeUndefined();
    expect(latest.etaToTarget.reasons).toContain(latest.transformPlanInput!.reason);
    expect(latest.advisories.flatMap(row => row.recommendedNextSteps).some(step => step.startsWith("Task "))).toBe(false);
    expect(renderForecastMarkdown(latest)).toContain("source_unavailable");
    expect(renderForecastMarkdown(latest)).toContain(problem);
    expect(verifyLatestForecast(workspace, latest.scope).file.valid).toBe(true);
  });

  test("async workspace refresh continues past a malformed transform plan", async () => {
    const workspace = newWorkspace();
    writeTransformHistory(workspace, "default");
    const result = await forecastSchedulerRunNowCliAsync({ workspace });
    expect(result.generated.map(row => row.scope)).toContainEqual({ type: "AGENT", id: "default" });
    const latest = JSON.parse(readFileSync(forecastScopeLatestPath(workspace, { type: "AGENT", id: "default" }), "utf8")) as ForecastArtifact;
    expect(latest.transformPlanInput?.outcome).toBe("source_unavailable");
    expect(latest.transformPlanInput?.reason).toContain("ZodError");
    expect(verifyLatestForecast(workspace, latest.scope).file.valid).toBe(true);
  });

  test.each(["unsigned", "tampered", "malformed signature"])("refresh rejects an unverifiable %s transform plan", (kind) => {
    const workspace = newWorkspace();
    const plan = validPlanFixture(workspace);
    const written = recordTransformPlan(workspace, plan);
    if (kind === "unsigned") {
      rmSync(written.latestSigPath);
    } else if (kind === "malformed signature") {
      writeFileSync(written.latestSigPath, "{");
    } else {
      plan.tasks[0]!.title = "untrusted recommendation";
      writeFileSync(written.latestPath, JSON.stringify(plan));
    }
    const out = forecastRefreshCli({ workspace, scope: "agent", targetId: "default" });
    const latest = JSON.parse(readFileSync(out.latestPath!, "utf8")) as ForecastArtifact;
    expect(latest.transformPlanInput).toEqual({
      outcome: "source_unavailable",
      reason: expect.stringContaining(kind === "unsigned" ? "ENOENT" : kind === "tampered" ? "digest mismatch" : "invalid file signature")
    });
    expect(latest.etaToTarget.status).toBe("UNKNOWN");
    expect(latest.advisories.flatMap(row => row.recommendedNextSteps).some(step => step.startsWith("Task "))).toBe(false);
  });

  test("a config-purpose signature cannot authenticate the latest transform plan", () => {
    const workspace = newWorkspace();
    const written = recordTransformPlan(workspace, validPlanFixture(workspace));
    rotatePurposeKeys({ workspace, purposes: ["config-signature"], passphrase: "forecast-test-passphrase" });
    const digestSha256 = sha256Hex(readFileSync(written.latestPath));
    writeFileSync(written.latestSigPath, JSON.stringify({ digestSha256,
      signature: signHexDigest(digestSha256, getSigningKey(workspace, "config-signature")), signedTs: Date.now(), signer: "auditor" }));
    expect(verifySignedFileWithAuditor(workspace, written.latestPath).valid).toBe(true);
    const out = forecastRefreshCli({ workspace, scope: "agent", targetId: "default" });
    const latest = JSON.parse(readFileSync(out.latestPath!, "utf8")) as ForecastArtifact;
    expect(latest.transformPlanInput?.outcome).toBe("source_unavailable");
    expect(latest.transformPlanInput?.reason).toContain("signature verification failed");
    expect(latest.etaToTarget.status).toBe("UNKNOWN");
  });

  test("an unreadable transform plan is disclosed without aborting refresh", () => {
    const workspace = newWorkspace();
    mkdirSync(join(workspace, ".amc", "agents", "default", "transform", "latest.json"), { recursive: true });
    const out = forecastRefreshCli({ workspace, scope: "agent", targetId: "default" });
    const latest = JSON.parse(readFileSync(out.latestPath!, "utf8")) as ForecastArtifact;
    expect(latest.transformPlanInput?.outcome).toBe("source_unavailable");
    expect(latest.transformPlanInput?.reason).toContain("EISDIR");
    expect(latest.etaToTarget.status).toBe("UNKNOWN");
  });

  test("a transform plan signed for another agent is not used for this one", () => {
    const workspace = newWorkspace();
    const other = { ...validPlanFixture(workspace), scope: { type: "AGENT" as const, agentId: "other-agent" } };
    const written = recordTransformPlan(workspace, other);
    const dir = join(workspace, ".amc", "agents", "default", "transform");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "latest.json"), readFileSync(written.latestPath));
    writeFileSync(join(dir, "latest.json.sig"), readFileSync(written.latestSigPath));
    const out = forecastRefreshCli({ workspace, scope: "agent", targetId: "default" });
    const latest = JSON.parse(readFileSync(out.latestPath!, "utf8")) as ForecastArtifact;
    expect(latest.transformPlanInput).toEqual({ outcome: "source_unavailable", reason: "Transform plan is signed for a different scope." });
  });

  test("the plan anchor is searched in the log entries that verified, not in a second read", () => {
    const workspace = newWorkspace();
    recordTransformPlan(workspace, validPlanFixture(workspace));
    // A log swapped after verification: an unverified re-read sees a forged history.
    transparencyReads.swapped = [];
    try {
      const out = forecastRefreshCli({ workspace, scope: "agent", targetId: "default" });
      const latest = JSON.parse(readFileSync(out.latestPath!, "utf8")) as ForecastArtifact;
      expect(latest.transformPlanInput?.outcome).not.toBe("source_unavailable");
    } finally { transparencyReads.swapped = null; }
  });

  test("an older signed latest.json restored over a newer plan is a rollback", () => {
    const workspace = newWorkspace();
    const older = validPlanFixture(workspace);
    const first = recordTransformPlan(workspace, older);
    const savedPlan = readFileSync(first.latestPath), savedSig = readFileSync(first.latestSigPath);
    recordTransformPlan(workspace, { ...older, planId: `${older.planId}-newer`, createdTs: older.createdTs + 60_000 });
    writeFileSync(first.latestPath, savedPlan);
    writeFileSync(first.latestSigPath, savedSig);
    const out = forecastRefreshCli({ workspace, scope: "agent", targetId: "default" });
    const latest = JSON.parse(readFileSync(out.latestPath!, "utf8")) as ForecastArtifact;
    expect(latest.transformPlanInput).toEqual({ outcome: "source_unavailable", reason: "Transform plan is not the latest recorded plan; latest.json was rolled back." });
    expect(latest.etaToTarget.status).toBe("UNKNOWN");
  });

  test("an older revision of the same planId restored with its archive copy is a rollback", () => {
    const workspace = newWorkspace();
    const plan = validPlanFixture(workspace);
    const first = recordTransformPlan(workspace, plan);
    const saved = [first.latestPath, first.latestSigPath, first.planPath, first.sigPath].map(path => [path, readFileSync(path)] as const);
    recordTransformPlan(workspace, { ...plan, tasks: plan.tasks.map(task => ({ ...task, status: "DONE" as const })) }, "TRANSFORM_PLAN_UPDATED");
    for (const [path, bytes] of saved) writeFileSync(path, bytes);
    const out = forecastRefreshCli({ workspace, scope: "agent", targetId: "default" });
    const latest = JSON.parse(readFileSync(out.latestPath!, "utf8")) as ForecastArtifact;
    expect(latest.transformPlanInput).toEqual({ outcome: "source_unavailable", reason: "Transform plan is not the latest recorded plan; latest.json was rolled back." });
  });

  test.each(["unrecorded", "log tampered"])("a transform plan with %s freshness is unavailable", kind => {
    const workspace = newWorkspace();
    if (kind === "unrecorded") writeSignedTransformPlan(workspace, validPlanFixture(workspace));
    else {
      recordTransformPlan(workspace, validPlanFixture(workspace));
      const logPath = join(workspace, ".amc", "transparency", "log.jsonl");
      const lines = readFileSync(logPath, "utf8").trimEnd().split("\n");
      writeFileSync(logPath, `${lines.slice(0, -1).join("\n")}\n`);
    }
    const out = forecastRefreshCli({ workspace, scope: "agent", targetId: "default" });
    const latest = JSON.parse(readFileSync(out.latestPath!, "utf8")) as ForecastArtifact;
    expect(latest.transformPlanInput).toEqual({ outcome: "source_unavailable", reason: kind === "unrecorded"
      ? "Transform plan has no transparency record." : "Transform plan freshness is unverifiable: the transparency log does not verify." });
  });

  test.each(["bad signature", "missing signature"])("an archive entry with a %s is tampering, not skipped", kind => {
    const workspace = newWorkspace();
    const plan = validPlanFixture(workspace);
    const written = recordTransformPlan(workspace, plan);
    const forged = join(written.planPath, "..", "tp_forged.json");
    writeFileSync(forged, JSON.stringify({ ...plan, planId: "tp_forged", createdTs: plan.createdTs + 60_000 }, null, 2));
    if (kind === "bad signature") writeFileSync(`${forged}.sig`, readFileSync(written.sigPath));
    const out = forecastRefreshCli({ workspace, scope: "agent", targetId: "default" });
    const latest = JSON.parse(readFileSync(out.latestPath!, "utf8")) as ForecastArtifact;
    expect(latest.transformPlanInput).toEqual({ outcome: "source_unavailable", reason: "Transform plan archive entry tp_forged.json does not verify." });
  });

  test("transform plan changes still invalidate a captured forecast before signing", () => {
    const workspace = newWorkspace();
    const written = recordTransformPlan(workspace, validPlanFixture(workspace));
    const selected = calculateForecast({ workspace, scope: { type: "AGENT", id: "default" } });
    selected.assertInputsCurrent();
    writeFileSync(written.latestPath, '{"tasks":{}}');
    expect(() => selected.assertInputsCurrent()).toThrow("selected forecast signal inputs changed while signing");
  });

  test("a verified transform plan supplies task recommendations", () => {
    const workspace = newWorkspace();
    const plan = validPlanFixture(workspace);
    recordTransformPlan(workspace, plan);
    const out = forecastRefreshCli({ workspace, scope: "agent", targetId: "default" });
    const latest = JSON.parse(readFileSync(out.latestPath!, "utf8")) as ForecastArtifact;
    expect(latest.transformPlanInput).toEqual({ outcome: "measured", reason: null });
    expect(latest.advisories.flatMap(row => row.recommendedNextSteps).some(step => step.startsWith("Task "))).toBe(true);
    expect(latest.etaToTarget.reasons).toContain("insufficient completion history");
  });

  test("node plan failure is disclosed with advisories disabled", () => {
    const workspace = newWorkspace();
    const policy = forecastPolicyDefaultCli();
    policy.forecastPolicy.advisories.enable = false;
    forecastPolicyApplyCli({ workspace, policy });
    const dir = join(workspace, ".amc", "org", "transform", "enterprise");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "latest.json"), '{"tasks":[]}');
    const out = forecastRefreshCli({ workspace, scope: "node", targetId: "enterprise" });
    const latest = JSON.parse(readFileSync(out.latestPath!, "utf8")) as ForecastArtifact;
    expect(latest.transformPlanInput?.outcome).toBe("source_unavailable");
    expect(latest.transformPlanInput?.reason).toContain("ZodError");
    expect(latest.advisories).toEqual([]);
    expect(latest.etaToTarget.status).toBe("UNKNOWN");
  });

  test("deterministic forecast output for fixed fixture", () => {
    const workspace = newWorkspace();
    forecastInitCli(workspace);
    const baseTs = Date.UTC(2026, 0, 1);
    for (let i = 0; i < 6; i += 1) {
      writeRunFixture({
        workspace,
        runId: `run_${i}`,
        ts: baseTs + i * 86_400_000,
        overall: 2.5 + i * 0.2,
        integrity: 0.92,
        observed: 0.95,
        attested: 0.04,
        selfReported: 0.01,
        correlation: 0.96
      });
    }
    writeTransformHistory(workspace, "default");
    const { plan } = createTransformPlan({ workspace, scope: { type: "AGENT", agentId: "default" }, to: "excellence", preview: true });
    plan.tasks = [
      { ...plan.tasks[0]!, taskId: "t4", effort: 3, status: "NOT_STARTED" },
      { ...plan.tasks[0]!, taskId: "t5", effort: 2, status: "IN_PROGRESS" }
    ];
    recordTransformPlan(workspace, plan);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.UTC(2026, 1, 1)));

    forecastRefreshCli({
      workspace,
      scope: "agent",
      targetId: "default"
    });
    const latestPath = forecastScopeLatestPath(workspace, { type: "AGENT", id: "default" });
    const firstBytes = readFileSync(latestPath, "utf8");

    forecastRefreshCli({
      workspace,
      scope: "agent",
      targetId: "default"
    });
    const secondBytes = readFileSync(latestPath, "utf8");
    const deterministic = (bytes: string) => {
      const forecast = JSON.parse(bytes) as ForecastArtifact;
      return { ...forecast, advisories: forecast.advisories.map(row => ({ ...row, advisoryId: "random" })) };
    };
    expect(deterministic(secondBytes)).toEqual(deterministic(firstBytes));

    const parsed = JSON.parse(firstBytes) as { status: string; etaToTarget?: { status?: string } };
    expect(parsed.status).toBe("OK");
    expect(parsed.etaToTarget?.status).toBe("OK");
  });

  test("evidence gates block low-integrity forecasts", () => {
    const workspace = newWorkspace();
    forecastInitCli(workspace);
    const baseTs = Date.now() - 10 * 86_400_000; // Keep the measured runs inside the forecast window.
    for (let i = 0; i < 4; i += 1) {
      writeRunFixture({
        workspace,
        runId: `gate_${i}`,
        ts: baseTs + i * 86_400_000,
        overall: 3,
        integrity: 0.6,
        observed: 0.9,
        attested: 0.05,
        selfReported: 0.05,
        correlation: 0.95
      });
    }
    const out = forecastRefreshCli({
      workspace,
      scope: "agent",
      targetId: "default"
    });
    expect(out.status).toBe("INSUFFICIENT_EVIDENCE");
    const latest = JSON.parse(
      readFileSync(forecastScopeLatestPath(workspace, { type: "AGENT", id: "default" }), "utf8")
    ) as ForecastArtifact;
    expect(latest.transformPlanInput?.outcome).toBe("not_evaluated");
    expect(latest.reasons.some((reason) => reason.startsWith("INTEGRITY_BELOW_MIN:0.600<"))).toBe(true);
    expect(latest.series.maturityOverall.forecast.short).toBeNull();
  });

  test("a window with no receipted trace is not measured: no correlation point, gated as not measured", () => {
    const workspace = newWorkspace();
    forecastInitCli(workspace);
    const baseTs = Date.now() - 10 * 86_400_000;
    for (let i = 0; i < 4; i += 1) {
      writeRunFixture({ workspace, runId: `unmeasured_${i}`, ts: baseTs + i * 86_400_000, overall: 3, integrity: 0.95,
        observed: 0.9, attested: 0.05, selfReported: 0.05, correlation: null });
    }
    const out = forecastRefreshCli({ workspace, scope: "agent", targetId: "default" });
    expect(out.status).toBe("INSUFFICIENT_EVIDENCE");
    const latest = JSON.parse(
      readFileSync(forecastScopeLatestPath(workspace, { type: "AGENT", id: "default" }), "utf8")
    ) as ForecastArtifact;
    expect(latest.reasons).toContain("CORRELATION_NOT_MEASURED");
    expect(latest.reasons.some((reason) => reason.startsWith("CORRELATION_BELOW_MIN"))).toBe(false);
    expect(latest.series.maturityOverall.points).toHaveLength(4);
    expect(latest.series.correlationRatio.points).toEqual([]);
    expect(renderForecastMarkdown(latest)).toContain("- Correlation (now): not measured");
  });

  test("drift advisories are produced for critical drops", () => {
    const workspace = newWorkspace();
    forecastInitCli(workspace);
    const baseTs = Date.now() - 30 * 86_400_000;
    const values = [4.1, 4.0, 4.0, 3.2, 3.1, 3.0];
    for (let i = 0; i < values.length; i += 1) {
      writeRunFixture({
        workspace,
        runId: `drift_${i}`,
        ts: baseTs + i * 86_400_000,
        overall: values[i] ?? 3,
        integrity: 0.93,
        observed: 0.96,
        attested: 0.03,
        selfReported: 0.01,
        correlation: 0.97
      });
    }
    writeTransformHistory(workspace, "default");
    const out = forecastRefreshCli({
      workspace,
      scope: "agent",
      targetId: "default"
    });
    expect(out.advisories).toBeGreaterThan(0);
    const latest = JSON.parse(
      readFileSync(forecastScopeLatestPath(workspace, { type: "AGENT", id: "default" }), "utf8")
    ) as ForecastArtifact;
    expect(latest.status).toBe("OK");
    expect(latest.series.maturityOverall.forecast.short).not.toBeNull();
    expect(latest.transformPlanInput?.outcome).toBe("source_unavailable");
    expect(latest.drift.some((row) => row.severity === "CRITICAL")).toBe(true);
    expect(latest.advisories.some((row) => row.category === "DRIFT")).toBe(true);
  });

  test("anomaly detector flags suspicious jump and low-evidence forecast remains blocked", () => {
    const anomaly = detectSuspiciousMaturityJump({
      maturityPoints: [
        { ts: 1, value: 1, runId: "r1" },
        { ts: 2, value: 1, runId: "r2" },
        { ts: 3, value: 1.1, runId: "r3" },
        { ts: 4, value: 4.9, runId: "r4" }
      ],
      integrityPoints: [
        { ts: 1, value: 0.91, runId: "r1" },
        { ts: 2, value: 0.91, runId: "r2" },
        { ts: 3, value: 0.91, runId: "r3" },
        { ts: 4, value: 0.915, runId: "r4" }
      ],
      correlationPoints: [
        { ts: 1, value: 0.95, runId: "r1" },
        { ts: 2, value: 0.95, runId: "r2" },
        { ts: 3, value: 0.95, runId: "r3" },
        { ts: 4, value: 0.955, runId: "r4" }
      ],
      observedShare: 0.3,
      thresholdRobustZ: 4
    });
    expect(anomaly?.type).toBe("SUSPICIOUS_MATURITY_JUMP");

    const workspace = newWorkspace();
    forecastInitCli(workspace);
    const baseTs = Date.UTC(2026, 0, 1);
    for (let i = 0; i < 4; i += 1) {
      writeRunFixture({
        workspace,
        runId: `anom_${i}`,
        ts: baseTs + i * 86_400_000,
        overall: i < 3 ? 1.2 : 4.8,
        integrity: 0.9,
        observed: 0.2,
        attested: 0.1,
        selfReported: 0.7,
        correlation: 0.95
      });
    }
    const out = forecastRefreshCli({
      workspace,
      scope: "agent",
      targetId: "default"
    });
    expect(out.status).toBe("INSUFFICIENT_EVIDENCE");
  });

  test("forecast artifacts are signed and tamper is detected", () => {
    const workspace = newWorkspace();
    forecastInitCli(workspace);
    const baseTs = Date.UTC(2026, 0, 1);
    for (let i = 0; i < 4; i += 1) {
      writeRunFixture({
        workspace,
        runId: `sig_${i}`,
        ts: baseTs + i * 86_400_000,
        overall: 3.2,
        integrity: 0.95,
        observed: 0.95,
        attested: 0.03,
        selfReported: 0.02,
        correlation: 0.96
      });
    }
    forecastRefreshCli({
      workspace,
      scope: "agent",
      targetId: "default"
    });
    const scope = { type: "AGENT" as const, id: "default" };
    const before = verifyLatestForecast(workspace, scope);
    expect(before.file.valid).toBe(true);
    const path = forecastScopeLatestPath(workspace, scope);
    writeFileSync(path, `${readFileSync(path, "utf8")}\n{"tamper":true}\n`);
    const after = verifyLatestForecast(workspace, scope);
    expect(after.file.valid).toBe(false);
  });

  test("scheduler run-now updates deterministic nextRefresh and studio serves forecast pages", async () => {
    const workspace = newWorkspace();
    forecastInitCli(workspace);
    const baseTs = Date.UTC(2026, 0, 1);
    for (let i = 0; i < 4; i += 1) {
      writeRunFixture({
        workspace,
        runId: `sched_${i}`,
        ts: baseTs + i * 86_400_000,
        overall: 3.5,
        integrity: 0.95,
        observed: 0.95,
        attested: 0.02,
        selfReported: 0.03,
        correlation: 0.96
      });
    }
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.UTC(2026, 1, 10, 0, 0, 0)));
    const scheduler = forecastSchedulerRunNowCli({
      workspace
    });
    expect(scheduler.state.lastRefreshTs).toBe(Date.UTC(2026, 1, 10, 0, 0, 0));
    expect(scheduler.state.nextRefreshTs).toBe(Date.UTC(2026, 1, 11, 0, 0, 0));

    const port = await pickPort();
    const api = await startStudioApiServer({
      workspace,
      host: "127.0.0.1",
      port,
      token: "admin-token"
    });
    try {
      const forecastHtml = await httpGet(`${api.url}/console/forecast.html`, "admin-token");
      expect(forecastHtml.status).toBe(200);
      expect(forecastHtml.body).not.toMatch(/https?:\/\/cdn/i);
      const advisoryHtml = await httpGet(`${api.url}/console/advisories.html`, "admin-token");
      expect(advisoryHtml.status).toBe(200);
      const portfolioHtml = await httpGet(`${api.url}/console/portfolioForecast.html`, "admin-token");
      expect(portfolioHtml.status).toBe(200);
      const js = await httpGet(`${api.url}/console/assets/app.js`, "admin-token");
      expect(js.status).toBe(200);
      expect(js.body).not.toMatch(/Bearer\s+[A-Za-z0-9._-]+/);
      expect(js.body).not.toContain("BEGIN PRIVATE KEY");
      // The revoke form validates the shape of the ID. Permit only that regex, never a lease value.
      expect(js.body.replaceAll("/^lease_[0-9a-f]{32}$/", "")).not.toContain("lease_");
    } finally {
      await api.close();
    }
  });
});
