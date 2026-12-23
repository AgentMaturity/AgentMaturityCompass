import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { handleBomRoute } from "../src/api/bomRouter.js";
import { handleEvidenceRoute } from "../src/api/evidenceRouter.js";
import { handleScoreRoute } from "../src/api/scoreRouter.js";
import { collectPublicLeaderboardEntries } from "../src/benchmarks/publicLeaderboard.js";
import { registerLeaderboardCommands } from "../src/cli-business-commands.js";
import { buildFleetHealthDashboard } from "../src/fleet/governance.js";
import { generateTransparencyReport } from "../src/transparency/transparencyReport.js";
import { callRoute } from "./helpers/routeCall.js";

/** Run ids are random, so a run file's name says nothing about its age. Here the newest run has the smallest name. */
const OLD = { runId: "ffffffff-old", ts: Date.parse("2026-01-01T00:00:00Z"), integrityIndex: 0.2 };
const MID = { runId: "88888888-mid", ts: Date.parse("2026-02-01T00:00:00Z"), integrityIndex: 0.4 };
const NEW = { runId: "00000000-new", ts: Date.parse("2026-03-01T00:00:00Z"), integrityIndex: 0.6 };
const previousCwd = process.cwd();
let workspace: string;

beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-latest-run-")));
  const agent = join(workspace, ".amc", "agents", "alpha");
  mkdirSync(join(agent, "runs"), { recursive: true });
  writeFileSync(join(agent, "agent.config.yaml"), YAML.stringify({ id: "alpha", agentName: "Alpha", role: "assistant", domain: "general",
    primaryTasks: ["fixture"], stakeholders: ["owner"], riskTier: "low", environment: "development", createdTs: 1, updatedTs: 1,
    provider: { templateId: "custom", routePrefix: "/alpha", upstreamId: "alpha", baseUrl: "http://127.0.0.1:1", openaiCompatible: true, auth: { type: "none" } } }));
  for (const run of [NEW, OLD, MID]) {
    writeFileSync(join(agent, "runs", `${run.runId}.json`), JSON.stringify({ ...run, agentId: "alpha", status: "VALID", trustLabel: "LOW TRUST",
      windowStartTs: run.ts - 1, windowEndTs: run.ts, unsupportedClaimCount: 0, inflationAttempts: [], questionScores: [],
      layerScores: [{ layerName: "Skills", avgFinalLevel: 1, confidenceWeightedFinalLevel: 1 }] }));
  }
});
afterEach(() => {
  process.chdir(previousCwd);
  vi.restoreAllMocks();
  rmSync(workspace, { recursive: true, force: true });
});

test("the routes that read back the latest run return the newest one", async () => {
  const latest = await callRoute(handleScoreRoute, workspace, "GET", "/api/v1/score/latest?agentId=alpha");
  expect(latest.json?.data.runId).toBe(NEW.runId);
  const runs = await callRoute(handleScoreRoute, workspace, "GET", "/api/v1/score/runs?agentId=alpha&limit=2");
  expect(runs.json?.data.runIds).toEqual([NEW.runId, MID.runId]);
  const gaps = await callRoute(handleEvidenceRoute, workspace, "GET", "/api/v1/evidence/gaps?agentId=alpha");
  expect(gaps.json?.data.runId).toBe(NEW.runId);
  const bom = await callRoute(handleBomRoute, workspace, "POST", "/api/v1/bom/generate", { runId: "latest", agentId: "alpha", outFile: "bom.json" });
  expect(bom.status, bom.body).toBe(201);
  expect(JSON.parse(readFileSync(join(workspace, "bom.json"), "utf8")).runId).toBe(NEW.runId);
});

test("the leaderboard, the fleet dashboard and the transparency report show the newest run", async () => {
  expect(collectPublicLeaderboardEntries({ workspace }).map((entry) => entry.compositeScore)).toEqual([60]);
  expect(buildFleetHealthDashboard({ workspace }).agents.find((row) => row.agentId === "alpha")).toMatchObject({ runId: NEW.runId, runTs: NEW.ts });
  expect(generateTransparencyReport("alpha", workspace).trustEvidence).toMatchObject({ latestRunId: NEW.runId, integrityIndex: NEW.integrityIndex });

  process.chdir(workspace);
  const said = vi.spyOn(console, "log").mockImplementation(() => {});
  const run = async (...args: string[]): Promise<string> => {
    said.mockClear();
    const program = new Command().exitOverride();
    registerLeaderboardCommands(program);
    await program.parseAsync(["node", "amc", "leaderboard", ...args]);
    return said.mock.calls.map((call) => String(call[0])).join("\n");
  };
  expect(JSON.parse(await run("show", "--json"))).toEqual([expect.objectContaining({ agentId: "alpha", ts: NEW.ts })]);
  expect(JSON.parse(await run("export")).agents).toEqual([expect.objectContaining({ agentId: "alpha", ts: NEW.ts })]);
});
