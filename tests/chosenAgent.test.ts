import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { handleEvidenceRoute } from "../src/api/evidenceRouter.js";
import { handleScoreRoute } from "../src/api/scoreRouter.js";
import { resolveRunReport } from "../src/diagnostic/runReportResolution.js";
import { AgentNotNamedError, chosenAgentId } from "../src/fleet/chosenAgent.js";
import { getAgentPaths, setCurrentAgent } from "../src/fleet/paths.js";
import { buildAgentConfig, removeAgent, scaffoldAgent, useAgent } from "../src/fleet/registry.js";
import { openLedger } from "../src/ledger/ledger.js";
import { createAmcMcpServer } from "../src/mcp/amcMcpServer.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { callRoute } from "./helpers/routeCall.js";

/** A folder with its own agent ("default") and a second one, alpha. The newest run in the ledger is default's. */
const RUNS = [{ runId: "alpha-1", agentId: "alpha", ts: 1_000 }, { runId: "default-1", agentId: "default", ts: 2_000 },
  { runId: "alpha-2", agentId: "alpha", ts: 3_000 }, { runId: "default-2", agentId: "default", ts: 4_000 }];
const ASK = /^This folder has 2 agents: alpha, default \(this folder's own\)\. Say which one you mean: amc --agent <id> <command>\. To choose one for this folder: amc agent use <id>\. In a request, send agentId\.$/;
let root: string;
let workspace: string;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-chosen-agent-")));
  workspace = join(root, "ws");
  mkdirSync(workspace);
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "chosen-agent-fixture");
  vi.stubEnv("AMC_NO_SIGN", "0");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  scaffoldAgent(workspace, buildAgentConfig({ agentId: "alpha", agentName: "Alpha", role: "assistant", domain: "general", primaryTasks: ["fixture"],
    stakeholders: ["owner"], riskTier: "low", templateId: "openai", baseUrl: "http://127.0.0.1:1", routePrefix: "/alpha", auth: { type: "none" } }));
  const ledger = openLedger(workspace);
  try {
    for (const run of RUNS) {
      const { runsDir } = getAgentPaths(workspace, run.agentId);
      mkdirSync(runsDir, { recursive: true });
      writeFileSync(join(runsDir, `${run.runId}.json`), JSON.stringify({ ...run, status: "VALID", integrityIndex: 0.5, layerScores: [], questionScores: [] }));
      ledger.insertRun({ run_id: run.runId, ts: run.ts, window_start_ts: 0, window_end_ts: run.ts, target_profile_id: null, status: "VALID",
        report_json_sha256: "0".repeat(64), run_seal_sig: "unsigned" });
    }
    // A run whose report file somebody deleted, and a file where only folders of agents are expected.
    ledger.insertRun({ run_id: "lost-1", ts: 500, window_start_ts: 0, window_end_ts: 500, target_profile_id: null, status: "VALID",
      report_json_sha256: "0".repeat(64), run_seal_sig: "unsigned" });
    writeFileSync(join(workspace, ".amc", "agents", "notes.txt"), "not an agent\n");
  } finally { ledger.close(); }
}, 120_000);
beforeEach(() => {
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "chosen-agent-fixture");
  vi.stubEnv("AMC_AGENT_ID", "");
  setCurrentAgent(workspace, "default"); // what `amc init` writes by itself
});
afterEach(() => { vi.unstubAllEnvs(); });
afterAll(() => {
  try { lockVault(workspace); } catch { /* not unlocked here */ }
  rmSync(root, { recursive: true, force: true });
});

test("the named agent wins, then the environment, then the one chosen for the folder; with several and no choice AMC asks", () => {
  expect(() => chosenAgentId(workspace)).toThrow(AgentNotNamedError);
  expect(() => chosenAgentId(workspace, " ")).toThrow(ASK);
  setCurrentAgent(workspace, "alpha");
  expect(chosenAgentId(workspace)).toBe("alpha");
  vi.stubEnv("AMC_AGENT_ID", "from-env");
  expect(chosenAgentId(workspace)).toBe("from-env");
  expect(chosenAgentId(workspace, "default")).toBe("default");
  expect(chosenAgentId(workspace, " Alpha ")).toBe("alpha"); // a name is one agent, however it is typed
});

test("a folder with one agent means that one, whatever it is called", () => {
  const folder = join(root, "one");
  expect(chosenAgentId(folder)).toBe("default"); // nothing is set up yet
  mkdirSync(join(folder, ".amc", "agents", "solo"), { recursive: true });
  mkdirSync(join(folder, ".amc", "agents", "only-records", "runs"), { recursive: true });
  writeFileSync(join(folder, ".amc", "agents", "solo", "agent.config.yaml"), "id: solo\n");
  setCurrentAgent(folder, "default");
  expect(chosenAgentId(folder)).toBe("solo");
});

test("a mistyped name that left a folder behind does not make AMC ask", () => {
  const folder = join(root, "typo");
  mkdirSync(join(folder, ".amc", "agents", "defualt"), { recursive: true });
  writeFileSync(join(folder, ".amc", "agent.config.yaml"), "id: default\n");
  writeFileSync(join(folder, ".amc", "agents", "defualt", "context-graph.json"), "{}\n"); // what `amc --agent defualt run` leaves
  setCurrentAgent(folder, "default");
  expect(chosenAgentId(folder)).toBe("default");
});

test("this folder's own agent can be chosen for good, and the choice ends when AMC writes the name by itself again", () => {
  expect(() => useAgent(workspace, "nobody")).toThrow("Agent not found: nobody");
  useAgent(workspace, "default"); // .amc/agents/default is not needed: this agent keeps its files in .amc itself
  expect(chosenAgentId(workspace)).toBe("default");
  expect(getAgentPaths(workspace).agentId).toBe("default"); // everything that never asks reads the same agent
  const folder = join(root, "removed");
  for (const id of ["alpha", "beta"]) {
    mkdirSync(join(folder, ".amc", "agents", id), { recursive: true });
    writeFileSync(join(folder, ".amc", "agents", id, "agent.config.yaml"), `id: ${id}\n`);
  }
  writeFileSync(join(folder, ".amc", "agent.config.yaml"), "id: default\n");
  useAgent(folder, "beta");
  removeAgent(folder, "beta");
  expect(() => chosenAgentId(folder)).toThrow(AgentNotNamedError); // the chosen agent is gone, and nobody chose another
});

test("the score routes ask for the agent instead of answering for \"default\", and score nothing", async () => {
  for (const [method, url] of [["POST", "/api/v1/score/run"], ["POST", "/api/v1/score/formal-spec"], ["POST", "/api/v1/score/adversarial"],
    ["GET", "/api/v1/score/latest"], ["GET", "/api/v1/score/runs"], ["GET", "/api/v1/score/history"]] as const) {
    const refused = await callRoute(handleScoreRoute, workspace, method, url, method === "POST" ? {} : undefined);
    expect.soft(refused.status, url).toBe(409);
    expect.soft(refused.json, url).toMatchObject({ ok: false, code: "AGENT_NOT_NAMED", error: expect.stringMatching(ASK) });
  }
  expect((await callRoute(handleEvidenceRoute, workspace, "GET", "/api/v1/evidence/gaps")).json).toMatchObject({ code: "AGENT_NOT_NAMED" });
  expect(() => resolveRunReport(workspace, "latest")).toThrow(ASK);
  expect(readdirSync(getAgentPaths(workspace, "default").runsDir).sort()).toEqual(["default-1.json", "default-2.json"]);
});

test("Studio's own score routes ask too, and record no run", async () => {
  const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "chosen-agent-admin" });
  try {
    for (const [method, path] of [["POST", "/diagnostic/run"], ["GET", "/diagnostic/auto-answer"]] as const) {
      const asked = await fetch(`${api.url}${path}`, { method, headers: { "x-amc-admin-token": "chosen-agent-admin" } });
      expect.soft(asked.status, path).toBe(409);
      expect.soft(await asked.json(), path).toMatchObject({ code: "AGENT_NOT_NAMED", error: expect.stringMatching(ASK) });
    }
  } finally { await api.close(); }
  expect(readdirSync(getAgentPaths(workspace, "default").runsDir).sort()).toEqual(["default-1.json", "default-2.json"]);
}, 120_000);

test("a history is one agent's, also when the folder's choice names it", async () => {
  const ids = async (url: string) => (await callRoute(handleScoreRoute, workspace, "GET", url)).json?.data;
  expect((await ids("/api/v1/score/history?agentId=alpha")).runs.map((run: { run_id: string }) => run.run_id)).toEqual(["alpha-2", "alpha-1"]);
  setCurrentAgent(workspace, "alpha");
  const own = await ids("/api/v1/score/history?limit=1");
  expect(own).toEqual({ agentId: "alpha", total: 1, runs: [expect.objectContaining({ run_id: "alpha-2" })], withoutReport: ["lost-1"] });
});

test("a run named by its id is found whoever's it is, and only a named agent narrows that down", async () => {
  expect(resolveRunReport(workspace, "alpha-1")).toMatchObject({ resolvedRunId: "alpha-1", resolvedBy: "exact", report: { agentId: "alpha" } });
  const only = join(getAgentPaths(workspace, "alpha").runsDir, "only-here.json");
  writeFileSync(only, JSON.stringify({ ...RUNS[0], runId: "only-here", status: "VALID", integrityIndex: 0.5, layerScores: [], questionScores: [] }));
  expect(resolveRunReport(workspace, "only-")).toMatchObject({ resolvedRunId: "only-here", resolvedBy: "prefix", report: { agentId: "alpha" } });
  expect(() => resolveRunReport(workspace, "alpha-")).toThrow("ambiguous; matched 2 runs");
  for (const id of ["alpha-1", "alpha-", "only-"]) expect(() => resolveRunReport(workspace, id, "default")).toThrow("No runId found matching");
  rmSync(only);
  const read = async (url: string, method: "GET" | "POST" = "GET", body?: unknown) => callRoute(handleScoreRoute, workspace, method, url, body);
  for (const url of ["/api/v1/score/run/alpha-1", "/api/v1/score/report?runId=alpha-1", "/api/v1/score/report/alpha-1"]) {
    expect.soft((await read(url)).json?.data, url).toMatchObject({ runId: "alpha-1", agentId: "alpha" });
    expect.soft((await read(`${url}${url.includes("?") ? "&" : "?"}agentId=default`)).status, url).toBe(404);
  }
  expect((await read("/api/v1/score/compare?runA=alpha-1&runB=default-1")).status).toBe(200);
  expect((await read("/api/v1/score/compare", "POST", { runA: "alpha-1", runB: "alpha-2" })).status).toBe(200);
});

test("the MCP tool answers with the asked agent's run, not with the newest of anybody", async () => {
  const server = createAmcMcpServer(workspace);
  const client = new Client({ name: "chosen-agent", version: "1.0.0" });
  const [mine, theirs] = InMemoryTransport.createLinkedPair();
  await server.connect(theirs);
  await client.connect(mine);
  try {
    const say = async (agentId: string) => JSON.stringify((await client.callTool({ name: "amc_query_diagnostic", arguments: { agentId, workspace } })).content);
    expect(await say("alpha")).toContain("Run ID: alpha-2");
    expect(await say("nobody")).toContain("No diagnostic runs found for agent");
  } finally { await client.close(); await server.close(); }
});

test("the commands ask too, and one agent's history leaves the others out", () => {
  const amc = (...args: string[]) => {
    const run = spawnSync(process.execPath, [resolve("dist/cli.js"), ...args], { cwd: workspace, encoding: "utf8", timeout: 110_000,
      env: { ...process.env, HOME: root, AMC_HOME: join(root, "home"), AMC_NO_AUTO_REBUILD: "1", NO_COLOR: "1", AMC_VAULT_PASSPHRASE: "chosen-agent-fixture" } });
    return { status: run.status, out: run.stdout, err: run.stderr.trim() };
  };
  const written = () => readdirSync(join(workspace, ".amc"), { recursive: true }).filter((path) => /runs|mechanic|cgx|applicab/.test(String(path))).sort();
  const before = written();
  for (const args of [["history"], ["quickscore", "--auto", "--json"], ["run", "--score-only", "--json"], ["report", "latest"], ["lite-score", "--json"],
    // These write or sign something about one agent …
    ["mechanic", "gap"], ["mechanic", "plan", "create"], ["mechanic", "gap", "--scope", "agent"], ["explain", "AMC-1.1", "--not-applicable", "no such feature"],
    ["cgx", "build", "--scope", "agent"], ["passport", "create", "--scope", "agent", "--out", "own.amcpass"],
    // … and these answer with one agent's scores and records.
    ["dashboard", "build"], ["snapshot", "--out", "own.md"], ["drift", "check"], ["export", "badge", "--run", "latest", "--out", "own.svg"], ["ci", "check", "--min-level", "0"],
    ["sessions", "list"], ["quality-report"], ["costs", "show"]]) {
    const asked = amc(...args);
    expect.soft(asked.status, args.join(" ")).toBe(1);
    expect.soft(asked.err.split("\n").at(-1), args.join(" ")).toMatch(ASK);
  }
  expect(written()).toEqual(before);
  expect(amc("trace", "list").status).toBe(0); // no name means every agent there
  expect(amc("agent", "use", "default")).toMatchObject({ status: 0, out: expect.stringContaining("Current agent set to: default") });
  expect(amc("history")).toMatchObject({ status: 0, out: expect.stringContaining("default-2") });
  setCurrentAgent(workspace, "default");
  const alpha = amc("--agent", "alpha", "history");
  expect(alpha.out).toContain("alpha-2");
  expect(alpha.out).not.toContain("default-");
  expect(alpha.out).toContain("1 run in the signed record has no report file any more, so AMC cannot say whose: lost-1");
}, 600_000);
