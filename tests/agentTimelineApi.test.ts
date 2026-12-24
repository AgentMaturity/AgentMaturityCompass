import { mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Command } from "commander";
import { afterEach, describe, expect, test, vi } from "vitest";
import { registerObservabilityCommands } from "../src/cli-observability-commands.js";
import { runDiagnostic } from "../src/diagnostic/runner.js";
import { ensureAgentDirs, getAgentPaths } from "../src/fleet/paths.js";
import { openLedger } from "../src/ledger/ledger.js";
import { handleApiRoute } from "../src/api/index.js";
import { writeFileAtomic } from "../src/utils/fs.js";
import { initWorkspace } from "../src/workspace.js";

interface MockResponseState {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

const roots: string[] = [];
const originalCwd = process.cwd();

function newWorkspace(): string {
  const workspace = mkdtempSync(join(tmpdir(), "amc-agent-timeline-api-test-"));
  roots.push(workspace);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  return workspace;
}

function mockReq(method: string, url: string): IncomingMessage {
  const req = Readable.from([]) as unknown as IncomingMessage;
  (req as any).method = method;
  (req as any).url = url;
  return req;
}

function mockRes(): { res: ServerResponse; state: MockResponseState } {
  const state: MockResponseState = {
    statusCode: 0,
    headers: {},
    body: ""
  };
  const res = {
    writeHead: (statusCode: number, headers?: Record<string, string>) => {
      state.statusCode = statusCode;
      state.headers = headers ?? {};
      return res;
    },
    end: (chunk?: string | Buffer) => {
      if (chunk !== undefined) {
        state.body += chunk.toString();
      }
    }
  } as unknown as ServerResponse;
  return { res, state };
}

function appendEvidence(params: {
  workspace: string;
  id: string;
  ts: number;
  agentId: string;
  trustTier: "OBSERVED" | "OBSERVED_HARDENED" | "ATTESTED" | "SELF_REPORTED";
  questionId?: string;
}): void {
  const ledger = openLedger(params.workspace);
  try {
    ledger.appendEvidence({
      id: params.id,
      ts: params.ts,
      sessionId: "session-api",
      runtime: "gateway",
      eventType: "audit",
      meta: {
        agentId: params.agentId,
        trustTier: params.trustTier,
        questionId: params.questionId ?? "AMC-2.3",
        severity: params.trustTier === "SELF_REPORTED" ? "warn" : "info"
      }
    });
  } finally {
    ledger.close();
  }
}

function writeRun(
  workspace: string,
  agentId: string,
  runId: string,
  ts: number,
  finalLevels: Array<number | undefined>, // undefined: the report has the question without a level
  evidenceEventIds: string[],
  integrityIndex: number | undefined = 0.9
): void {
  const paths = getAgentPaths(workspace, agentId);
  ensureAgentDirs(paths);
  const payload = {
    runId,
    ts,
    integrityIndex,
    trustLabel: "HIGH TRUST",
    questionScores: finalLevels.map((level, index) => ({
      questionId: `AMC-${index + 1}.1`,
      finalLevel: level,
      evidenceEventIds
    }))
  };
  writeFileAtomic(join(paths.runsDir, `${runId}.json`), `${JSON.stringify(payload, null, 2)}\n`);
}

async function timelineOf(workspace: string, agentId: string) {
  const { res, state } = mockRes();
  await handleApiRoute(`/api/v1/agents/${agentId}/timeline`, "GET", mockReq("GET", `/api/v1/agents/${agentId}/timeline`), res, workspace);
  expect(state.statusCode).toBe(200);
  return (JSON.parse(state.body) as { data: { scoreSeries: unknown[]; timeline: unknown[]; anomalies: unknown[]; summary: { runCount: number } } }).data;
}

afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(originalCwd);
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

describe("agent timeline API route", () => {
  test("GET /api/v1/agents/:id/timeline returns score + evidence timeline data", async () => {
    const workspace = newWorkspace();
    process.chdir(workspace);

    appendEvidence({
      workspace,
      id: "ev-1",
      ts: 1_700_000_000_000,
      agentId: "agent-api",
      trustTier: "OBSERVED",
      questionId: "AMC-2.3"
    });
    appendEvidence({
      workspace,
      id: "ev-2",
      ts: 1_700_000_100_000,
      agentId: "agent-api",
      trustTier: "OBSERVED_HARDENED",
      questionId: "AMC-2.3"
    });
    writeRun(workspace, "agent-api", "run-a", 1_700_000_050_000, [2, 3], ["ev-1"]);
    writeRun(workspace, "agent-api", "run-b", 1_700_000_150_000, [4, 4], ["ev-2"]);

    const req = mockReq("GET", "/api/v1/agents/agent-api/timeline");
    const { res, state } = mockRes();
    const handled = await handleApiRoute("/api/v1/agents/agent-api/timeline", "GET", req, res, workspace);
    expect(handled).toBe(true);
    expect(state.statusCode).toBe(200);

    const body = JSON.parse(state.body) as {
      ok: boolean;
      data: {
        scoreSeries: Array<{ runId: string; scorePercent: number }>;
        evidenceSeries: Array<{ eventId: string }>;
        timeline: Array<{ kind: string }>;
      };
    };
    expect(body.ok).toBe(true);
    expect(body.data.scoreSeries).toHaveLength(2);
    expect(body.data.scoreSeries[0]!.runId).toBe("run-a");
    expect(body.data.evidenceSeries.map((row) => row.eventId)).toEqual(["ev-1", "ev-2"]);
    expect(body.data.timeline.some((row) => row.kind === "score_change")).toBe(true);
    expect(body.data.timeline.some((row) => row.kind === "evidence_event")).toBe(true);
  });

  test("filters out evidence for other agents", async () => {
    const workspace = newWorkspace();
    process.chdir(workspace);

    appendEvidence({
      workspace,
      id: "ev-match",
      ts: 1_700_000_010_000,
      agentId: "agent-filter",
      trustTier: "OBSERVED"
    });
    appendEvidence({
      workspace,
      id: "ev-other",
      ts: 1_700_000_020_000,
      agentId: "different-agent",
      trustTier: "OBSERVED"
    });
    writeRun(workspace, "agent-filter", "run-filter", 1_700_000_030_000, [3], ["ev-match", "ev-other"]);

    const req = mockReq("GET", "/api/v1/agents/agent-filter/timeline");
    const { res, state } = mockRes();
    await handleApiRoute("/api/v1/agents/agent-filter/timeline", "GET", req, res, workspace);
    const body = JSON.parse(state.body) as {
      data: { evidenceSeries: Array<{ eventId: string }> };
    };
    expect(body.data.evidenceSeries.map((row) => row.eventId)).toEqual(["ev-match"]);
  });

  test("returns empty timeline sections when no runs or evidence exist", async () => {
    const workspace = newWorkspace();
    process.chdir(workspace);

    const req = mockReq("GET", "/api/v1/agents/agent-empty/timeline");
    const { res, state } = mockRes();
    await handleApiRoute("/api/v1/agents/agent-empty/timeline", "GET", req, res, workspace);
    const body = JSON.parse(state.body) as {
      ok: boolean;
      data: { scoreSeries: unknown[]; evidenceSeries: unknown[]; timeline: unknown[]; summary: { runCount: number } };
    };
    expect(body.ok).toBe(true);
    expect(body.data.scoreSeries).toEqual([]);
    expect(body.data.evidenceSeries).toEqual([]);
    expect(body.data.timeline).toEqual([]);
    expect(body.data.summary.runCount).toBe(0);
  });

  test("includes anomaly detections in timeline response", async () => {
    const workspace = newWorkspace();
    process.chdir(workspace);

    appendEvidence({
      workspace,
      id: "ev-t1",
      ts: 1_700_000_000_000,
      agentId: "agent-anomaly",
      trustTier: "OBSERVED_HARDENED"
    });
    appendEvidence({
      workspace,
      id: "ev-t2",
      ts: 1_700_000_001_000,
      agentId: "agent-anomaly",
      trustTier: "SELF_REPORTED"
    });
    writeRun(workspace, "agent-anomaly", "run-1", 1_700_000_050_000, [2], ["ev-t1"]);
    writeRun(workspace, "agent-anomaly", "run-2", 1_700_000_060_000, [2], ["ev-t2"]);
    writeRun(workspace, "agent-anomaly", "run-3", 1_700_000_070_000, [2], ["ev-t2"]);
    writeRun(workspace, "agent-anomaly", "run-4", 1_700_000_080_000, [2], ["ev-t2"]);
    writeRun(workspace, "agent-anomaly", "run-5", 1_700_000_090_000, [1], ["ev-t2"]);
    writeRun(workspace, "agent-anomaly", "run-6", 1_700_000_100_000, [5], ["ev-t2"]);
    writeRun(workspace, "agent-anomaly", "run-7", 1_700_000_110_000, [1], ["ev-t2"]);
    writeRun(workspace, "agent-anomaly", "run-8", 1_700_000_120_000, [5], ["ev-t2"]);

    const req = mockReq("GET", "/api/v1/agents/agent-anomaly/timeline");
    const { res, state } = mockRes();
    await handleApiRoute("/api/v1/agents/agent-anomaly/timeline", "GET", req, res, workspace);
    const body = JSON.parse(state.body) as {
      data: { anomalies: Array<{ type: string }> };
    };
    const types = body.data.anomalies.map((row) => row.type);
    expect(types).toContain("TRUST_TIER_REGRESSION");
    expect(types).toContain("SCORE_VOLATILITY_SPIKE");
  });

  test("a run without question levels has no score, and the next change counts from the last measured run", async () => {
    const workspace = newWorkspace();
    process.chdir(workspace);
    const minute = (n: number) => 1_700_000_000_000 + n * 60_000;
    writeRun(workspace, "agent-gaps", "first", minute(1), [2, 4], []);
    writeRun(workspace, "agent-gaps", "empty", minute(2), [], [], NaN); // JSON has no NaN: the report holds null
    writeRun(workspace, "agent-gaps", "unread", minute(3), [undefined], []);
    writeRun(workspace, "agent-gaps", "partly", minute(4), [undefined, 4], []);
    writeRun(workspace, "agent-gaps", "zero", minute(5), [0], []);
    // A steady score stays steady when one run between two others was not measured.
    for (let n = 1; n <= 9; n += 1) writeRun(workspace, "agent-steady", `run-${n}`, minute(n), n === 7 ? [] : [3], []);

    const gaps = await timelineOf(workspace, "agent-gaps");
    const expected = [
      { runId: "first", scorePercent: 60, deltaPercent: null, integrityIndex: 0.9 },
      { runId: "empty", scorePercent: null, deltaPercent: null, integrityIndex: null },
      { runId: "unread", scorePercent: null, deltaPercent: null, integrityIndex: 0.9 },
      { runId: "partly", scorePercent: 80, deltaPercent: 20, integrityIndex: 0.9 },
      { runId: "zero", scorePercent: 0, deltaPercent: -80, integrityIndex: 0.9 }
    ];
    expect(gaps.scoreSeries).toMatchObject(expected.map((point, index) => ({ ...point, score: [3, null, null, 4, 0][index] })));
    expect(gaps.timeline).toMatchObject(expected.map((point) => ({ ...point, kind: "score_change" })));
    expect(await timelineOf(workspace, "agent-steady")).toMatchObject({ anomalies: [], summary: { runCount: 9 } });
  });

  test("a real run that accepted no evidence has no score, moves no other run and raises no alarm", async () => {
    const workspace = newWorkspace();
    process.chdir(workspace);
    const empty = await runDiagnostic({ workspace, agentId: "default", window: "14d", targetName: "default", claimMode: "auto" });
    expect(empty).toMatchObject({ evidenceCoverage: 0, integrityIndex: 0 });
    expect(new Set(empty.questionScores.map((row) => row.finalLevel))).toEqual(new Set([0]));
    const notMeasured = { runId: empty.runId, scorePercent: null, deltaPercent: null, integrityIndex: null };
    const alone = await timelineOf(workspace, "default");
    expect(alone.scoreSeries).toMatchObject([{ ...notMeasured, score: null }]);
    expect(alone.timeline).toContainEqual(expect.objectContaining({ ...notMeasured, kind: "score_change" }));

    writeRun(workspace, "default", "after", empty.ts + 60_000, [2], []);
    expect((await timelineOf(workspace, "default")).scoreSeries).toMatchObject([notMeasured, { runId: "after", scorePercent: 40, deltaPercent: null }]);

    for (let n = 1; n <= 9; n += 1) writeRun(workspace, "default", `before-${n}`, empty.ts - n * 60_000, [2], []);
    const steady = await timelineOf(workspace, "default");
    expect(steady.scoreSeries.slice(-2)).toMatchObject([notMeasured, { runId: "after", scorePercent: 40, deltaPercent: 0 }]);
    expect(steady.anomalies).toEqual([]);
  }, 120_000);
});

describe("amc observe timeline", () => {
  test("shows the percentage of each run and says which run was not measured", async () => {
    const workspace = newWorkspace();
    process.chdir(workspace);
    writeRun(workspace, "agent-cli", "measured", 1_700_000_000_000, [3], []);
    writeRun(workspace, "agent-cli", "empty", 1_700_000_060_000, [], []);
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown = "") => { lines.push(String(line)); });
    const program = new Command().exitOverride();
    registerObservabilityCommands(program, () => undefined);
    await program.parseAsync(["observe", "timeline", "--agent", "agent-cli"], { from: "user" });
    expect(lines).toContain(`    2023-11-14T22:13:20  ${"█".repeat(12)} 60.0%  (measured)`);
    expect(lines).toContain("    2023-11-14T22:14:20  not measured  (empty)");
    // Only an event with a severity shows one.
    expect(lines.filter((line) => line.startsWith("    2023-11-14T22:13:20  score_change"))).toHaveLength(1);
    expect(lines.join("\n")).not.toContain("undefined");
  });
});
