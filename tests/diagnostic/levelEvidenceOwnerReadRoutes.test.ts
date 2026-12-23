import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { setQuestionApplicability } from "../../src/diagnostic/questionApplicability.js";
import { getQuestionSet } from "../../src/diagnostic/questionSets.js";
import { handleScoreRoute } from "../../src/api/scoreRouter.js";
import { agentAssessmentStatus } from "../../src/studio/agentAssessment.js";
import { getPublicKeyPem } from "../../src/crypto/keys.js";
import { setCurrentAgent } from "../../src/fleet/paths.js";
import { buildAgentConfig, scaffoldAgent } from "../../src/fleet/registry.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";

// Exact ids select runs. Only unqualified lists and latest use the chosen agent.
const exactRoutes = ["run", "reportPath", "reportQuery", "drilldown", "compareGet", "comparePost"];
const QUESTION = "AMC-5.29";
const roots: string[] = [];

beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "owned-read-routes-test");
  vi.stubEnv("AMC_NO_SIGN", "0");
  vi.stubEnv("AMC_AGENT_ID", "");
});
afterEach(() => {
  for (const root of roots.splice(0)) {
    try { lockVault(join(root, "ws")); } catch { /* a workspace that never initialised has no vault */ }
    rmSync(root, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

function workspaceFixture(agents: readonly string[]): string {
  const root = mkdtempSync(join(tmpdir(), "amc-level-owner-read-"));
  roots.push(root);
  const workspace = join(root, "ws");
  mkdirSync(workspace);
  vi.stubEnv("AMC_HOME", join(root, "home"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  for (const agentId of agents) {
    scaffoldAgent(workspace, buildAgentConfig({ agentId, agentName: `Read routes ${agentId}`, role: "assistant", domain: "general",
      primaryTasks: ["fixture"], stakeholders: ["fixture-owner"], riskTier: "med", templateId: "openai",
      baseUrl: "http://127.0.0.1:1", routePrefix: `/${agentId}`, auth: { type: "none" } }));
  }
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", sha256Hex(getPublicKeyPem(workspace, "monitor")));
  return workspace;
}

async function call(workspace: string, method: "GET" | "POST", url: string, body?: Record<string, unknown>):
  Promise<{ status: number; data: Record<string, unknown>; code?: string; error?: string }> {
  const pathname = url.split("?")[0]!;
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  const req = Object.assign(Readable.from(chunks), { method, url, headers: {} }) as unknown as IncomingMessage;
  let status = 0;
  let payload = "";
  const res = { headersSent: false, writeHead: (code: number) => { status = code; return res; }, setHeader: () => res,
    end: (chunk?: string) => { payload += chunk ?? ""; } } as unknown as ServerResponse;
  expect(await handleScoreRoute(pathname, method, req, res, workspace)).toBe(true);
  const parsed = JSON.parse(payload) as { data?: Record<string, unknown>; code?: string; error?: string };
  return { status, data: parsed.data ?? {}, code: parsed.code, error: parsed.error };
}

/** Two runs through POST /api/v1/score/run with the given body; returns their run ids. */
async function twoRuns(workspace: string, body: Record<string, unknown>): Promise<[string, string]> {
  const ids: string[] = [];
  for (let i = 0; i < 2; i++) {
    const run = await call(workspace, "POST", "/api/v1/score/run", body);
    expect(run.status, JSON.stringify(run.data)).toBe(200);
    ids.push(run.data.runId as string);
  }
  return [ids[0]!, ids[1]!];
}

/** Every read route, called with `suffix` (empty, or `agentId=...`) as its only agent selection. */
async function readAll(workspace: string, runA: string, runB: string, suffix: string): Promise<Record<string, { status: number; data: Record<string, unknown> }>> {
  const q = (base: string, extra = ""): string => {
    const parts = [extra, suffix].filter(part => part.length > 0).join("&");
    return parts.length > 0 ? `${base}?${parts}` : base;
  };
  const agentId = suffix.startsWith("agentId=") ? suffix.slice("agentId=".length) : undefined;
  return {
    latest: await call(workspace, "GET", q("/api/v1/score/latest")),
    runs: await call(workspace, "GET", q("/api/v1/score/runs")),
    run: await call(workspace, "GET", q(`/api/v1/score/run/${runB}`)),
    reportPath: await call(workspace, "GET", q(`/api/v1/score/report/${runB}`)),
    reportQuery: await call(workspace, "GET", q("/api/v1/score/report", `runId=${runB}`)),
    drilldown: await call(workspace, "GET", q(`/api/v1/score/evidence-drilldown/${runB}/${QUESTION}`)),
    compareGet: await call(workspace, "GET", q("/api/v1/score/compare", `runA=${runA}&runB=${runB}`)),
    comparePost: await call(workspace, "POST", "/api/v1/score/compare", { runA, runB, ...(agentId === undefined ? {} : { agentId }) }),
  };
}

function expectReadsOf(reads: Awaited<ReturnType<typeof readAll>>, agentId: string, runA: string, runB: string): void {
  for (const [route, read] of Object.entries(reads)) expect.soft(read.status, `${route} ${JSON.stringify(read.data).slice(0, 200)}`).toBe(200);
  expect.soft(reads.latest!.data.agentId, "latest agent").toBe(agentId);
  // "Latest" is the run made last: run ids are random, so the file name says nothing about the order.
  expect.soft(reads.latest!.data.runId, "latest run").toBe(runB);
  expect.soft(reads.runs!.data.agentId, "runs agent").toBe(agentId);
  expect.soft(reads.runs!.data.runIds, "runs list, newest first").toEqual([runB, runA]);
  for (const route of ["run", "reportPath", "reportQuery"]) {
    expect.soft(reads[route]!.data.agentId, `${route} agent`).toBe(agentId);
    expect.soft(reads[route]!.data.runId, `${route} run`).toBe(runB);
  }
  expect.soft(reads.drilldown!.data.agentId, "drilldown agent").toBe(agentId);
  for (const route of ["compareGet", "comparePost"]) {
    expect.soft(reads[route]!.data.runA, `${route} runA`).toBe(runA);
    expect.soft(reads[route]!.data.runB, `${route} runB`).toBe(runB);
    expect.soft(Array.isArray(reads[route]!.data.questionDeltas), `${route} question deltas`).toBe(true);
  }
}

test("the score menu describes the available checks without changing either question set or creating a report", async () => {
  const workspace = workspaceFixture(["alfa"]);
  const result = await call(workspace, "GET", "/api/v1/score/question-sets");
  expect(result.status).toBe(200);
  const sets = result.data.questionSets as Array<{ version: string; levelReach: {
    canReach: Record<string, number>; questions: Array<{ id: string; checks: Array<{ level: number; requires: string[] }> }>
  } }>;
  expect(sets).toHaveLength(2);
  for (const { version, levelReach, ...rest } of sets) {
    const { info, questions } = getQuestionSet({ version });
    expect({ version, ...rest }).toEqual(info);
    expect(levelReach.canReach).toEqual({ L0: questions.length, L1: questions.length, L2: 4, L3: 1, L4: 1, L5: 1 });
    expect(levelReach.questions.map(q => q.id).sort()).toEqual(["AMC-2.15", "AMC-5.29", "AMC-OPDISC-6", "AMC-SCI-2"]);
    expect(levelReach.questions.find(q => q.id === QUESTION)).toEqual({
      id: QUESTION, title: "Per-Step Tool Least-Privilege", checks: [
        { level: 2, minEvents: 4, minSessions: 2, minDistinctDays: 2, requires: ["tool-call-allowed", "tool-call-denied"] },
        { level: 3, minEvents: 8, minSessions: 3, minDistinctDays: 3, requires: ["native-step-tool-admitted", "native-step-tool-refused"] },
        { level: 4, minEvents: 12, minSessions: 5, minDistinctDays: 7, requires: ["anchored-sampling"] },
        { level: 5, minEvents: 16, minSessions: 8, minDistinctDays: 10, requires: ["independent-attestation"] }
      ]
    });
    expect(levelReach.questions.filter(q => q.id !== QUESTION).map(q => q.checks.map(c => c.level))).toEqual([[2], [2], [2]]);
  }
  expect(agentAssessmentStatus(workspace, "alfa").state).toBe("empty");
});

test("scoring a new A4 project explains the missing setup without exposing a workspace path", async () => {
  const workspace = workspaceFixture([]);
  const result = await call(workspace, "POST", "/api/v1/score/run", { agentId: "not-built", claimMode: "auto", window: "14d" });
  expect(result.status).toBe(409);
  expect(result.code).toBe("AGENT_CONTEXT_REQUIRED");
  expect(result.error).toContain("Aspire");
  expect(result.error).not.toContain(workspace);
});

test("A4 distinguishes initial setup, an empty history and two sealed runs without accepted evidence", async () => {
  const workspace = workspaceFixture(["alfa", "bravo"]);
  setCurrentAgent(workspace, "bravo");
  expect(agentAssessmentStatus(workspace, "not-built")).toMatchObject({ state: "setup", latest: null });
  expect(agentAssessmentStatus(workspace, "alfa")).toMatchObject({ state: "empty", latest: null });
  const [first, second] = await twoRuns(workspace, { agentId: "alfa", window: "14d", claimMode: "auto" });
  expect(agentAssessmentStatus(workspace, "alfa")).toMatchObject({
    agentId: "alfa", state: "reported",
    latest: { runId: second, level: null, evidenceStatus: "INSUFFICIENT_EVIDENCE", reasons: expect.arrayContaining(["NO_ACCEPTED_EVIDENCE"]) },
    comparison: { kind: "withheld", previousRunId: first }
  });
  expect(agentAssessmentStatus(workspace, "bravo")).toMatchObject({ state: "empty", latest: null });
});

test("quick scores cannot issue a partial grade for the selected agent", async () => {
  const workspace = workspaceFixture(["bravo"]);
  for (const question of getQuestionSet().questions.filter(q => q.layerName === "Strategic Agent Operations")) {
    setQuestionApplicability({ workspace, agentId: "bravo", question, reason: "Out of scope" });
  }
  for (const route of ["quickscore", "quick"]) {
    const response = await call(workspace, "POST", "/api/v1/score/" + route, { agentId: "bravo", answers: { "AMC-1.1": 5 } });
    expect.soft(response.data.result).toMatchObject({ incomplete: true, overallScore: null });
    expect.soft(response.data.result).not.toHaveProperty("percentage");
    const control = await call(workspace, "POST", "/api/v1/score/" + route, { agentId: "default", answers: { "AMC-1.1": 5 } });
    expect.soft(control.data.result).not.toHaveProperty("incomplete");
  }
});

describe("score read routes distinguish exact runs from agent-wide reads", () => {
  test("a run made with no agent named is read back with no agent named on every read route", async () => {
    const workspace = workspaceFixture(["alpha"]);
    setCurrentAgent(workspace, "alpha");
    const [runA, runB] = await twoRuns(workspace, {});
    expectReadsOf(await readAll(workspace, runA, runB, ""), "alpha", runA, runB);
  }, 240_000);

  test("an agent named by the caller still wins on every read route", async () => {
    const workspace = workspaceFixture(["alpha", "beta"]);
    for (const result of [await call(workspace, "POST", "/api/v1/score/run", {}),
      await call(workspace, "GET", "/api/v1/score/latest"), await call(workspace, "GET", "/api/v1/score/runs")]) {
      expect(result).toMatchObject({ status: 409, code: "AGENT_NOT_NAMED" });
    }
    setCurrentAgent(workspace, "alpha");
    const [runA, runB] = await twoRuns(workspace, { agentId: "beta" });
    const named = await readAll(workspace, runA, runB, "agentId=beta");
    expectReadsOf(named, "beta", runA, runB);
    const wrong = await readAll(workspace, runA, runB, "agentId=alpha");
    const unnamed = await readAll(workspace, runA, runB, "");
    for (const route of exactRoutes) {
      expect.soft(unnamed[route], route).toEqual(named[route]);
      expect.soft(wrong[route]!.status, route).toBe(404);
    }
    expect.soft(unnamed.latest!.status, "latest without agentId").toBe(404);
    expect.soft(unnamed.runs!.data.runIds, "runs without agentId").toEqual([]);
  }, 240_000);

  test("a default run stored at the workspace root is never returned as another agent's run", async () => {
    const workspace = workspaceFixture(["alpha"]);
    const [runA, runB] = await twoRuns(workspace, { agentId: "default" });
    const wrong = await readAll(workspace, runA, runB, "agentId=alpha");
    for (const route of exactRoutes) {
      expect.soft(wrong[route]!.status, route).toBe(404);
    }
  });

  test("with no current agent and no AMC_AGENT_ID every read route still reads `default`", async () => {
    const workspace = workspaceFixture([]);
    const [runA, runB] = await twoRuns(workspace, {});
    expectReadsOf(await readAll(workspace, runA, runB, ""), "default", runA, runB);
  }, 240_000);
});
