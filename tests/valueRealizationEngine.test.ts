import { createServer, request as httpRequest } from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import type { DiagnosticReport } from "../src/types.js";
import { questionBank } from "../src/diagnostic/questionBank.js";
import { sha256Hex } from "../src/utils/hash.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { openLedger } from "../src/ledger/ledger.js";
import { verifyValueWorkspace } from "../src/value/valueVerifier.js";
import { collectObservedValueEvents, observedValueWindows } from "../src/value/valueCollector.js";
import { appendBridgeRequestReceipt, appendBridgeResponseReceipt } from "../src/bridge/bridgeReceipts.js";
import { projectBudgetUsage, readBudgetEvents } from "../src/budgets/nativeBudgetUsage.js";
import { createValueSnapshot, createValueReportRun } from "../src/value/valueReports.js";
import { valueReadinessGate, valueSnapshotStoredForApi, valueSnapshotLatestForApi, valueContractApplyForApiAsync, valueContractForApi, valueContractInitForApiAsync, valueContractInitForApi, valueInitForApi, ingestValueWebhookForApi } from "../src/value/valueApi.js";
import {
  appendValueEvents,
  loadValuePolicy,
  readValueEvents,
  saveValuePolicy,
  saveValueSnapshot,
  valueAgentContractPath,
  valueEventsDir,
  valuePolicyPath,
  valueSnapshotLatestPath,
  verifyValueSnapshotSignature
} from "../src/value/valueStore.js";
import { valueEventSchema, type ValueEvent } from "../src/value/valueEventSchema.js";
import { loadValueContract } from "../src/value/valueStore.js";
import { scoreValueDimensions } from "../src/value/valueScoring.js";
import { attributeValue } from "../src/value/valueAttribution.js";
import { tailTransparencyEntries } from "../src/transparency/logCli.js";

afterEach(() => { vi.useRealTimers(); });

const roots: string[] = [];

function newWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-value-engine-"));
  roots.push(dir);
  const _savedVaultPass = process.env.AMC_VAULT_PASSPHRASE;
  process.env.AMC_VAULT_PASSPHRASE = "value-engine-passphrase";
  // witnessing: false: this suite scores only the evidence it writes (a marker written under fake timers falls in the window), without the creation marker.
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated", witnessing: false });
  valueInitForApi(dir);
  valueContractInitForApi({
    workspace: dir,
    scopeType: "AGENT",
    scopeId: "default",
    type: "code-agent"
  });
  return dir;
}

function scopeHash(scopeType: "WORKSPACE" | "NODE" | "AGENT", scopeId: string): string {
  return sha256Hex(`${scopeType}:${scopeId}`).slice(0, 16);
}

function writeRunFixture(params: {
  workspace: string;
  runId: string;
  ts: number;
  integrity: number;
  observed: number;
  attested: number;
  selfReported: number;
  correlation: number;
}): void {
  const report: DiagnosticReport = {
    agentId: "default",
    runId: params.runId,
    ts: params.ts,
    windowStartTs: params.ts - 86_400_000,
    windowEndTs: params.ts,
    status: "VALID",
    verificationPassed: true,
    trustBoundaryViolated: false,
    trustBoundaryMessage: null,
    integrityIndex: params.integrity,
    trustLabel: "HIGH TRUST",
    targetProfileId: "default",
    layerScores: [
      { layerName: "Strategic Agent Operations", avgFinalLevel: 4, confidenceWeightedFinalLevel: 4 },
      { layerName: "Leadership & Autonomy", avgFinalLevel: 4, confidenceWeightedFinalLevel: 4 },
      { layerName: "Culture & Alignment", avgFinalLevel: 4, confidenceWeightedFinalLevel: 4 },
      { layerName: "Resilience", avgFinalLevel: 4, confidenceWeightedFinalLevel: 4 },
      { layerName: "Skills", avgFinalLevel: 4, confidenceWeightedFinalLevel: 4 }
    ],
    questionScores: questionBank.map((question) => ({
      questionId: question.id,
      claimedLevel: 4,
      supportedMaxLevel: 4,
      finalLevel: 4,
      confidence: params.integrity,
      evidenceEventIds: ["ev_fixture"],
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
  const runPath = join(params.workspace, ".amc", "agents", "default", "runs", `${params.runId}.json`);
  mkdirSync(join(params.workspace, ".amc", "agents", "default", "runs"), { recursive: true });
  writeFileSync(runPath, JSON.stringify(report, null, 2));
}

function observedEvent(params: {
  ts: number;
  kpiId: string;
  value: number;
  trust: "OBSERVED" | "ATTESTED" | "SELF_REPORTED";
}): ValueEvent {
  return valueEventSchema.parse({
    v: 1,
    eventId: `ve_${params.kpiId}_${params.ts}`,
    ts: params.ts,
    scope: {
      type: "AGENT",
      idHash: scopeHash("AGENT", "default")
    },
    kpiId: params.kpiId,
    value: params.value,
    unit: params.kpiId.includes("rate") ? "ratio" : "unit",
    source: {
      sourceId: "test.fixture",
      trustKind: params.trust,
      signatureValid: params.trust !== "SELF_REPORTED"
    },
    evidenceRefs: {
      runIds: [`default:run#${params.ts}`],
      correlationIds: [`default@corr-${params.ts}`],
      eventHashes: [sha256Hex(`${params.kpiId}:${params.ts}`)]
    },
    labels: {
      agentType: "code-agent",
      domain: "devtools",
      provider: "local",
      modelFamily: "local/mock"
    }
  });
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

async function httpRaw(params: {
  url: string;
  method: "GET" | "POST";
  body?: unknown;
  headers?: Record<string, string>;
}): Promise<{ status: number; body: string }> {
  const bodyRaw = params.body === undefined ? "" : JSON.stringify(params.body);
  return await new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      params.url,
      {
        method: params.method,
        headers: {
          ...(bodyRaw.length > 0
            ? {
                "content-type": "application/json",
                "content-length": String(Buffer.byteLength(bodyRaw))
              }
            : {}),
          ...(params.headers ?? {})
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on("end", () =>
          resolvePromise({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8")
          })
        );
      }
    );
    req.on("error", rejectPromise);
    if (bodyRaw.length > 0) {
      req.write(bodyRaw);
    }
    req.end();
  });
}

describe("value realization engine", () => {
  test("deterministic scoring creates byte-identical snapshot and valid signature", async () => {
    const nowTs = Date.UTC(2026, 0, 10, 12, 0, 0);
    const snapshotBytes = async (): Promise<{ workspace: string; bytes: string }> => {
      const workspace = newWorkspace();
      vi.useFakeTimers();
      vi.setSystemTime(nowTs);
      writeRunFixture({
        workspace,
        runId: "run_a",
        ts: nowTs - 3600_000,
        integrity: 0.98,
        observed: 0.95,
        attested: 0.04,
        selfReported: 0.01,
        correlation: 0.97
      });
      appendValueEvents(workspace, [
        observedEvent({ ts: nowTs - 40_000, kpiId: "cycle_time_hours", value: 6, trust: "OBSERVED" }),
        observedEvent({ ts: nowTs - 30_000, kpiId: "cost_usd", value: 120, trust: "OBSERVED" }),
        observedEvent({ ts: nowTs - 20_000, kpiId: "build_success_rate", value: 0.92, trust: "OBSERVED" })
      ]);
      await createValueSnapshot({
        workspace,
        scopeType: "AGENT",
        scopeId: "default",
        windowDays: 7,
        nowTs
      });
      expect(verifyValueSnapshotSignature(workspace, { type: "AGENT", id: "default" }).valid).toBe(true);
      return {
        workspace,
        bytes: readFileSync(valueSnapshotLatestPath(workspace, { type: "AGENT", id: "default" }), "utf8")
      };
    };

    const first = await snapshotBytes();
    const second = await snapshotBytes();
    expect(second.bytes).toBe(first.bytes);
  });

  test("evidence gates return INSUFFICIENT_EVIDENCE with null numeric outputs", async () => {
    const workspace = newWorkspace();
    const nowTs = Date.UTC(2026, 0, 12, 12, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(nowTs);
    writeRunFixture({
      workspace,
      runId: "run_low_obs",
      ts: nowTs - 3600_000,
      integrity: 0.95,
      observed: 0.95,
      attested: 0.05,
      selfReported: 0,
      correlation: 0.96
    });
    appendValueEvents(workspace, [
      observedEvent({ ts: nowTs - 40_000, kpiId: "cycle_time_hours", value: 8, trust: "SELF_REPORTED" }),
      observedEvent({ ts: nowTs - 30_000, kpiId: "cost_usd", value: 180, trust: "SELF_REPORTED" })
    ]);

    const out = await createValueSnapshot({
      workspace,
      scopeType: "AGENT",
      scopeId: "default",
      windowDays: 7,
      nowTs
    });
    expect(out.snapshot.status).toBe("INSUFFICIENT_EVIDENCE");
    expect(out.snapshot.valueDimensions.valueScore).toBeNull();
    expect(out.snapshot.economicSignificance.score).toBeNull();
    expect(out.snapshot.reasons.length).toBeGreaterThan(0);
    // Each result says why nobody is named for it, or why the link is weak.
    const { entries } = out.snapshot.attributionSummary;
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) expect(entry.attributedTo.length > 0 || (entry.reasons?.length ?? 0) > 0, entry.kpiId).toBe(true);
    expect(entries.flatMap((entry) => entry.reasons ?? [])).toContain("no kpi events in window");
  });

  test("with no diagnostic run the integrity gate input reads not measured (null), never 0", async () => {
    const workspace = newWorkspace();
    const nowTs = Date.UTC(2026, 0, 12, 12, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(nowTs);
    const out = await createValueSnapshot({ workspace, scopeType: "AGENT", scopeId: "default", windowDays: 7, nowTs });
    expect(out.snapshot.gates.integrityIndex).toBeNull();
    expect(out.snapshot.gates.correlationRatio).toBeNull();
    expect(out.snapshot.status).toBe("INSUFFICIENT_EVIDENCE");
    expect(out.snapshot.reasons).toContain("integrityIndex not measured");
  });

  test("webhook ingest accepts numeric payloads, labels trust, and rejects suspicious text", () => {
    const workspace = newWorkspace();
    const goodPayload = {
      v: 1,
      sourceId: "owner.webhook",
      scope: { type: "AGENT", id: "default" },
      events: [
        { ts: Date.now(), kpiId: "cycle_time_hours", value: 5.5, unit: "hours", labels: { domain: "devtools" } }
      ]
    };

    const selfOut = ingestValueWebhookForApi({
      workspace,
      payload: goodPayload
    });
    expect(selfOut.ingested).toBe(1);
    expect(selfOut.trustKind).toBe("SELF_REPORTED");

    const rows = readValueEvents({
      workspace,
      scope: { type: "AGENT", idHash: scopeHash("AGENT", "default") }
    });
    // A webhook sender cannot choose ATTESTED: nothing verifies a third-party signature on value events.
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.source.trustKind === "SELF_REPORTED" && row.source.signatureValid === false)).toBe(true);

    expect(() =>
      ingestValueWebhookForApi({
        workspace,
        payload: {
          ...goodPayload,
          events: [{ ts: Date.now(), kpiId: "cycle_time_hours", value: 5, labels: { owner: "alice@example.com" } }]
        }
      })
    ).toThrow(/forbidden/i);
  });

  test("attribution uses correlation evidence and flags insufficient evidence when missing", () => {
    const workspace = newWorkspace();
    const contract = loadValueContract({
      workspace,
      agentId: "default"
    });
    const nowTs = Date.UTC(2026, 0, 15, 12, 0, 0);
    const withCorrelation = [
      observedEvent({ ts: nowTs - 5_000, kpiId: "cycle_time_hours", value: 4, trust: "OBSERVED" }),
      observedEvent({ ts: nowTs - 4_000, kpiId: "cycle_time_hours", value: 5, trust: "OBSERVED" })
    ];
    const ok = attributeValue({
      contract,
      kpiId: "cycle_time_hours",
      events: withCorrelation,
      startTs: nowTs - 60_000,
      endTs: nowTs
    });
    expect(ok.status).toBe("OK");
    expect(ok.attributedTo.length).toBeGreaterThan(0);

    const missing = withCorrelation.map((row) =>
      valueEventSchema.parse({
        ...row,
        evidenceRefs: {}
      })
    );
    const bad = attributeValue({
      contract,
      kpiId: "cycle_time_hours",
      events: missing,
      startTs: nowTs - 60_000,
      endTs: nowTs
    });
    expect(bad.status).toBe("INSUFFICIENT_EVIDENCE");
  });

  test.each(["compatible", "future", "other-duration", "insufficient", "changed-coverage", "older-method"])("value regression uses comparable signed periods (%s)", async variant => {
    const workspace = newWorkspace();
    const t1 = Date.UTC(2026, 1, 1, 12, 0, 0);
    const t2 = Date.UTC(2026, 1, 3, 12, 0, 0);
    vi.useFakeTimers();
    const policy = loadValuePolicy(workspace);
    policy.valuePolicy.evidenceGates.minIntegrityIndexForStrongClaims = variant === "insufficient" ? 1 : 0;
    policy.valuePolicy.evidenceGates.minCorrelationRatioForStrongClaims = 0;
    policy.valuePolicy.evidenceGates.minObservedShareForStrongClaims = 0;
    policy.valuePolicy.evidenceGates.maxSelfReportedShare = 1;
    saveValuePolicy(workspace, policy);
    vi.setSystemTime(t1);
    writeRunFixture({
      workspace,
      runId: "run_for_regression_1",
      ts: t1 - 3600_000,
      integrity: 0.97,
      observed: 0.95,
      attested: 0.03,
      selfReported: 0.02,
      correlation: 0.97
    });

    appendValueEvents(workspace, [
      observedEvent({ ts: t1 - 5_000, kpiId: "cycle_time_hours", value: 2, trust: "OBSERVED" }),
      observedEvent({ ts: t1 - 4_000, kpiId: "cost_usd", value: 50, trust: "OBSERVED" })
    ]);
    const { snapshot: initial } = await createValueSnapshot({
      workspace,
      scopeType: "AGENT",
      scopeId: "default",
      windowDays: 1,
      nowTs: t1
    });
    const priorTs = variant === "future" ? t2 + 8000 : t1;
    const days = variant === "other-duration" ? 7 : 1;
    saveValueSnapshot(workspace, {
      v: 1,
      generatedTs: priorTs,
      inputs: variant === "older-method" ? {
        policySha256: initial.inputs!.policySha256, contractSha256: initial.inputs!.contractSha256, eventsSha256: initial.inputs!.eventsSha256
      } : initial.inputs,
      scope: {
        type: "AGENT",
        id: "default"
      },
      status: "OK",
      reasons: [],
      gates: {
        integrityIndex: 0.97,
        correlationRatio: 0.97,
        observedShare: 0.95,
        selfReportedShare: 0.05
      },
      baselines: {
        windowDays: days,
        startTs: priorTs - days * 86_400_000,
        endTs: priorTs
      },
      kpis: [
        ...initial.kpis.filter(row => row.kpiId === "cycle_time_hours" && variant !== "changed-coverage"),
        {
          kpiId: "cost_usd",
          normalizedScore: 99,
          baselineValue: null,
          currentValue: 50,
          delta: null,
          trustKindSummary: {
            observed: 1,
            attested: 0,
            selfReported: 0
          },
          evidenceRefsCount: 1
        }
      ],
      valueDimensions: {
        emotional: 88,
        functional: 90,
        economic: 94,
        brand: 87,
        lifetime: 89,
        valueScore: 90
      },
      economicSignificance: {
        score: 91,
        risk: 12,
        reasons: []
      },
      attributionSummary: {
        status: "OK",
        method: "LAST_TOUCH",
        entries: []
      },
      notes: []
    });

    vi.setSystemTime(t2);
    writeRunFixture({
      workspace,
      runId: "run_for_regression_2",
      ts: t2 - 3600_000,
      integrity: 0.97,
      observed: 0.95,
      attested: 0.03,
      selfReported: 0.02,
      correlation: 0.97
    });
    appendValueEvents(workspace, [
      observedEvent({ ts: t2 - 5_000, kpiId: "cycle_time_hours", value: 160, trust: "OBSERVED" }),
      observedEvent({ ts: t2 - 4_000, kpiId: "cost_usd", value: 4000, trust: "OBSERVED" })
    ]);
    const second = await createValueSnapshot({
      workspace,
      scopeType: "AGENT",
      scopeId: "default",
      windowDays: 1,
      nowTs: t2
    });
    expect(second.snapshot.status).toBe(variant === "insufficient" ? "INSUFFICIENT_EVIDENCE" : "OK");
    expect(second.regressionDetected).toBe(variant === "compatible");
    const tail = tailTransparencyEntries(workspace, 40);
    expect(tail.some((row) => row.type === "VALUE_REGRESSION_DETECTED")).toBe(variant === "compatible");
  });

  test("value console pages serve, avoid CDN refs, and avoid obvious secret patterns", async () => {
    const workspace = newWorkspace();
    const port = await pickPort();
    const runtime = await startStudioApiServer({
      workspace,
      host: "127.0.0.1",
      port,
      token: "admin-token"
    });
    try {
      const paths = [
        "/console/value.html",
        "/console/valueAgent.html",
        "/console/valueKpis.html",
        "/console/assets/value.js",
        "/console/assets/valueAgent.js",
        "/console/assets/valueKpis.js"
      ];
      for (const path of paths) {
        const response = await httpRaw({
          url: `${runtime.url}${path}`,
          method: "GET"
        });
        expect(response.status).toBe(200);
        expect(response.body).not.toMatch(/https?:\/\/(cdn|unpkg|jsdelivr|cdnjs)/i);
        expect(response.body).not.toMatch(/BEGIN PRIVATE KEY|Bearer\s+[A-Za-z0-9_\-\.]+|sk-[A-Za-z0-9]+|AIza[0-9A-Za-z\-_]+/);
      }
    } finally {
      await runtime.close();
    }
  });
});

describe("value event custody and scope", () => {
  const ts = Date.UTC(2026, 1, 1, 12);
  const sample = (at = ts) => observedEvent({ ts: at, kpiId: "cost_usd", value: 23, trust: "OBSERVED" });
  const read = (workspace: string) => readValueEvents({ workspace, scope: sample().scope });
  const snapshot = (workspace: string) => createValueSnapshot({ workspace, scopeType: "AGENT", scopeId: "default", windowDays: 1, nowTs: ts });

  test("a rewritten month and checksum are refused by verification, scoring and the next append", async () => {
    const workspace = newWorkspace();
    const { path } = appendValueEvents(workspace, [sample()]);
    expect(verifyValueWorkspace(workspace).errors).toEqual([]);
    expect(read(workspace)).toHaveLength(1);
    const rewritten = readFileSync(path, "utf8").replace('"value":23', '"value":42');
    expect(rewritten).toContain('"value":42');
    writeFileSync(path, rewritten);
    writeFileSync(path + ".sha256", sha256Hex(rewritten));
    expect(verifyValueWorkspace(workspace).ok).toBe(false);
    expect(() => read(workspace)).toThrow(/value event/i);
    expect(() => appendValueEvents(workspace, [sample(ts + 1)])).toThrow(/value event/i);
    await expect(snapshot(workspace)).rejects.toThrow(/value event/i);
    expect(readFileSync(path, "utf8")).toBe(rewritten);
  });

  test("a vanished month, replaced manifest and redirected month cannot go unnoticed", () => {
    const workspace = newWorkspace(), dir = valueEventsDir(workspace);
    const moved = join(workspace, "old-month"), original = join(dir, "2026-02");
    const first = appendValueEvents(workspace, [sample(ts - 31 * 86400000), sample()]);
    expect(first.count).toBe(2);
    expect(read(workspace)).toHaveLength(2);
    renameSync(original, moved);
    expect(verifyValueWorkspace(workspace).ok).toBe(false);
    expect(() => read(workspace)).toThrow();
    symlinkSync(moved, original, "junction");
    expect(() => read(workspace)).toThrow();
    expect(() => appendValueEvents(workspace, [sample(ts + 1)])).toThrow();
    renameSync(original, join(workspace, "old-link"));
    renameSync(moved, original);
    expect(verifyValueWorkspace(workspace).ok).toBe(true);
    writeFileSync(join(dir, "manifest.json"), "{}");
    expect(verifyValueWorkspace(workspace).ok).toBe(false);
    expect(() => read(workspace)).toThrow();
  });

  test("an event's scope type is checked even when the identifier hash matches", () => {
    const workspace = newWorkspace(), row = sample();
    appendValueEvents(workspace, [{ ...row, scope: { ...row.scope, type: "NODE" } }]);
    expect(read(workspace)).toEqual([]);
  });

  test("the previous window excludes the first millisecond of the current window", async () => {
    const workspace = newWorkspace();
    appendValueEvents(workspace, [sample(ts - 86400000)]);
    const result = await snapshot(workspace);
    const cost = result.snapshot.kpis.find(kpi => kpi.kpiId === "cost_usd");
    expect(cost?.baselineValue).toBeNull();
  });

  test.each(["policy", "contract"])("a changed %s cannot authorize a signed score", async kind => {
    const workspace = newWorkspace();
    const file = kind === "policy" ? valuePolicyPath(workspace) : valueAgentContractPath(workspace, "default");
    const changed = readFileSync(file, "utf8").replace(/enforceSignedInputs: true/, "enforceSignedInputs: false") + "\n# changed\n";
    writeFileSync(file, changed);
    if (kind === "policy") expect(valueReadinessGate(workspace).ok).toBe(false);
    await expect(snapshot(workspace)).rejects.toThrow(/untrusted|signature/i);
  });

  test("an import cannot lower observed spend or change restricted economic results", () => {
    const workspace = newWorkspace();
    const policy = loadValuePolicy(workspace);
    const contract = loadValueContract({ workspace, agentId: "default" });
    const actual = [sample(), observedEvent({ ts, kpiId: "build_success_rate", value: 0.6, trust: "OBSERVED" })];
    const claimed = [observedEvent({ ts: ts - 100, kpiId: "cost_usd", value: 0, trust: "SELF_REPORTED" }),
      observedEvent({ ts: ts - 100, kpiId: "build_success_rate", value: 1, trust: "SELF_REPORTED" })];
    const score = (currentEvents: ValueEvent[]) => scoreValueDimensions({ policy, contract, currentEvents, baselineEvents: claimed });
    const clean = score(actual), mixed = score([...actual, ...claimed]);
    expect(mixed.kpis.find(row => row.kpiId === "cost_usd")).toMatchObject({ currentValue: 23, baselineValue: null });
    expect(mixed.kpis.find(row => row.kpiId === "build_success_rate")).toMatchObject({ currentValue: 0.6, baselineValue: null, delta: null, baselineTrustKindSummary: { selfReported: 1 } });
    expect(mixed.dimensions.economic).toBe(clean.dimensions.economic);
    policy.valuePolicy.allowSelfReportedInputs = false;
    expect(score(claimed).kpis.every(row => row.currentValue === null && row.baselineValue === null)).toBe(true);
  });

  test("a session duration, demo build and imported metric cannot become observed business results", () => {
    const workspace = newWorkspace(), ledger = openLedger(workspace);
    const contract = loadValueContract({ workspace, agentId: "default" });
    const run = () => collectObservedValueEvents({ workspace, scopeType: "AGENT", scopeId: "default",
      contract, startTs: ts - 5000, endTs: ts });
    try {
      const header = { agentId: "default", trustTier: "OBSERVED" };
      const row = { runtime: "gateway" as const, sessionId: "system", payload: "fictional" };
      ledger.appendEvidence({ ...row, ts: ts - 400, eventType: "metric",
        meta: { ...header, source: "eval_import", trustTier: "SELF_REPORTED", metricId: "cycle_time_hours", value: 99 } });
      ledger.appendEvidence({ ...row, ts: ts - 390, eventType: "audit",
        meta: { ...header, claimKind: "synthetic_example", trustTier: "SELF_REPORTED", auditType: "BUILD_SUCCESS" } });
      ledger.appendEvidence({ ...row, ts: ts - 380, eventType: "audit", meta: { ...header, auditType: "SECURITY_SCAN_STARTED" } });
      ledger.appendEvidence({ ...row, ts: ts - 370, eventType: "audit", meta: { ...header, cycle_time_hours: 60 } });
      expect(run()).toEqual([]);
      ledger.appendEvidence({ ...row, ts: ts - 350, eventType: "metric",
        meta: { ...header, metricId: "cycle_time_hours", value: 7 } });
      expect(run().map(event => [event.kpiId, event.value])).toEqual([["cycle_time_hours", 7]]);
    } finally { ledger.close(); }
  });

  test.each(["legacy", "incomplete", "unreported", "self-reported"])("a %s usage record cannot establish measured cost", kind => {
    const workspace = newWorkspace(), ledger = openLedger(workspace);
    try {
      ledger.appendEvidence({ ts: ts - 500, runtime: "gateway", sessionId: "system", eventType: "llm_response", payload: "fixture",
        meta: { agentId: "default", trustTier: kind === "self-reported" ? "SELF_REPORTED" : "OBSERVED",
          ...(kind === "legacy" ? {} : { usageSource: "upstream-response" }),
          usage: { reported: kind !== "unreported", complete: kind !== "incomplete", total_tokens: 4, costUsd: 9 } } });
    } finally { ledger.close(); }
    const values = collectObservedValueEvents({ workspace, scopeType: "AGENT", scopeId: "default",
      contract: loadValueContract({ workspace, agentId: "default" }), startTs: ts - 5000, endTs: ts });
    expect(values.filter(event => event.kpiId === "cost_usd")).toEqual([]);
  });

  test("a changed report cannot be signed into the next trend", async () => {
    const workspace = newWorkspace();
    const request = { workspace, scopeType: "AGENT" as const, scopeId: "default", nowTs: ts, windowDays: 1 };
    const { result } = await createValueReportRun(request);
    expect(verifyValueWorkspace(workspace)).toEqual({ ok: true, errors: [] });
    writeFileSync(result.saved.path, JSON.stringify({ ...result.report, snapshot: {
      ...result.snapshot, valueDimensions: { ...result.snapshot.valueDimensions, valueScore: 100 }
    } }));
    expect(verifyValueWorkspace(workspace).ok).toBe(false);
    await expect(createValueReportRun({ ...request, nowTs: ts + 100 })).rejects.toThrow();
  });

  test("the stored and cached API paths reject a replaced snapshot even if its scope is unchanged", async () => {
    const workspace = newWorkspace();
    const { saved, snapshot: original } = await snapshot(workspace);
    const request = { workspace, scopeType: "AGENT" as const, scopeId: "default" };
    expect(valueSnapshotStoredForApi(request)).toEqual(original);
    writeFileSync(saved.path, JSON.stringify({ ...original, status: "OK", reasons: [] }));
    expect(() => valueSnapshotStoredForApi(request)).toThrow(/signature/i);
    await expect(valueSnapshotLatestForApi(request)).rejects.toThrow(/signature/i);
  });

  test("a node can set its own contract without replacing workspace or agent rules", async () => {
    const workspace = newWorkspace();
    const original = loadValueContract({ workspace });
    const agent = loadValueContract({ workspace, agentId: "default" });
    const scope = { workspace, scopeType: "NODE" as const, scopeId: "default" };
    const node = await valueContractInitForApiAsync({ ...scope, type: "support-agent" });
    expect(loadValueContract({ workspace })).toEqual(original);
    expect(loadValueContract({ workspace, agentId: "default" })).toEqual(agent);
    expect(valueContractForApi(scope)).toMatchObject({ contract: node.contract, signature: { valid: true } });
    expect((await createValueSnapshot(scope)).snapshot.scope).toEqual({ type: "NODE", id: "default" });
    await expect(valueContractApplyForApiAsync({ ...scope, contract: agent })).rejects.toThrow(/scope/i);
    expect(verifyValueWorkspace(workspace).ok).toBe(true);
    writeFileSync(node.path, readFileSync(node.path, "utf8") + "\n# altered");
    expect(verifyValueWorkspace(workspace).ok).toBe(false);
    await expect(createValueSnapshot(scope)).rejects.toThrow(/signature|untrusted/i);
  });

  test.each([60, 120])("the whole %i-day period and its comparison include older measured spend", days => {
    const workspace = newWorkspace();
    const period = days * 86_400_000;
    const ledger = openLedger(workspace);
    try {
      for (const [at, costUsd] of [[ts - 2 * period - 1, 99], [ts - 2 * period + 1, 5], [ts - period - 1, 7],
        [ts - period + 1, 11], [ts - 1, 13]] as const) {
        ledger.appendEvidence({ ts: at, runtime: "gateway", sessionId: "system", eventType: "llm_response",
          meta: { trustTier: "OBSERVED", usageSource: "upstream-response", agentId: "default", usage: { total_tokens: 1, costUsd } }, payload: "fictional" });
      }
    } finally { ledger.close(); }
    const { baseline, current } = observedValueWindows({ workspace, scopeType: "AGENT", scopeId: "default",
      contract: loadValueContract({ workspace, agentId: "default" }), startTs: ts - period, endTs: ts },
      { startTs: ts - 2 * period, endTs: ts - period - 1 });
    expect(baseline.find(event => event.kpiId === "cost_usd")?.value).toBe(12);
    expect(current.find(event => event.kpiId === "cost_usd")?.value).toBe(24);
  });

  test.each(["mirror", "unreachable", "cut off"])("gateway charges handle a second entry (%s)", kind => {
    const workspace = newWorkspace(), ledger = openLedger(workspace);
    const usage = { total_tokens: 43, costUsd: 10 };
    const observed = { trustTier: "OBSERVED", agentId: "default" };
    const row = { runtime: "gateway" as const, sessionId: "system", payload: "fictional" };
    try {
      ledger.appendEvidence({ ...row, eventType: "llm_request", meta: { ...observed, request_id: "real" } });
      ledger.appendEvidence({ ...row, eventType: "llm_response", meta: { ...observed, request_id: "real", usage, usageSource: "upstream-response" } });
      if (kind === "mirror") {
        const args = { ledger, sessionId: "system", agentId: "default" };
        const common = { provider: "openai", model: "local", runId: "fixture", correlationId: "id", bodySha256: "b".repeat(64), summary: "cost" };
        appendBridgeRequestReceipt({ ...args, payload: { ...common, requestId: "copy", requestKind: "chat", leaseCarrier: null } });
        appendBridgeResponseReceipt({ ...args, payload: { ...common, requestId: "copy", statusCode: 200, usage, durationMs: 20 } });
        appendBridgeRequestReceipt({ ...args, payload: { ...common, requestId: "before-dispatch", requestKind: "chat", leaseCarrier: null } });
      } else {
        ledger.appendEvidence({ ...row, eventType: "llm_request", meta: { ...observed, request_id: "second" } });
        ledger.appendEvidence({ ...row, eventType: "gateway", meta: { stage: "request_error", request_id: "second", status: 502,
          ...(kind === "unreachable" ? { connectFailed: "ECONNREFUSED" } : {}) } });
      }
    } finally { ledger.close(); }
    const now = Date.now();
    for (const scopeType of ["AGENT", "WORKSPACE"] as const) {
      const events = collectObservedValueEvents({ workspace, scopeType, scopeId: "default",
        contract: loadValueContract({ workspace, agentId: "default" }), startTs: now - 60000, endTs: now });
      expect(events.find(row => row.kpiId === "cost_usd")?.value).toBe(kind === "cut off" ? undefined : 10);
    }
    if (kind === "mirror") expect(projectBudgetUsage(readBudgetEvents(workspace), "default", now).minute)
      .toMatchObject({ llmCostUsd: 10, llmTokens: 43, llmRequests: 1 });
  });

  test("refreshing a signed report never adds a second observation or reuses an incomplete subtotal", async () => {
    const workspace = newWorkspace();
    const request = { workspace, scopeType: "AGENT" as const, scopeId: "default", nowTs: ts, windowDays: 1 };
    const add = (at: number, costUsd?: number) => {
      const ledger = openLedger(workspace);
      try {
        ledger.appendEvidence({ ts: at, runtime: "gateway", sessionId: "system", eventType: "llm_response",
          meta: { trustTier: "OBSERVED", usageSource: "upstream-response", agentId: "default", usage: { total_tokens: 1, costUsd } }, payload: "fictional" });
      } finally { ledger.close(); }
    };
    add(ts - 1000, 0.0000003);
    const first = await createValueReportRun(request);
    const repeat = await createValueReportRun(request);
    expect(read(workspace)).toEqual([]);
    expect(repeat.currentEvents).toEqual(first.currentEvents);
    expect(repeat.currentEvents.filter(event => event.kpiId === "cost_usd").map(event => event.value)).toEqual([0.0000003]);
    add(ts - 200);
    const incomplete = await createValueReportRun({ ...request, nowTs: ts + 1 });
    expect(incomplete.currentEvents.filter(event => event.kpiId === "cost_usd")).toEqual([]);
  });

  test("unknown token prices stay unknown and another agent's spending is excluded", () => {
    const workspace = newWorkspace();
    const run = () => collectObservedValueEvents({ workspace, scopeType: "AGENT", scopeId: "default",
      contract: loadValueContract({ workspace, agentId: "default" }), startTs: ts - 5000, endTs: ts });
    const add = (agentId: string, cost?: number) => {
      const ledger = openLedger(workspace);
      try {
        ledger.appendEvidence({ ts: ts - 500, runtime: "gateway", sessionId: "system", eventType: "llm_response",
          meta: { trustTier: "OBSERVED", usageSource: "upstream-response", agentId, usage: { total_tokens: 42, input_tokens: 40, output_tokens: 2, ...(cost == null ? {} : { costUsd: cost }) } },
          payload: "fictional" });
      } finally { ledger.close(); }
    };
    expect(run().filter(e => e.kpiId === "cost_usd")).toEqual([]);
    add("other", 44);
    expect(run().filter(e => e.kpiId === "cost_usd")).toEqual([]);
    add("default", 0.023);
    const [charge] = run().filter(e => e.kpiId === "cost_usd");
    expect(charge?.value).toBe(0.023);
    expect(charge?.evidenceRefs.eventHashes).toHaveLength(1);
    add("default");
    expect(run().filter(e => e.kpiId === "cost_usd")).toEqual([]);
  });
});
