import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { assuranceRunJsonPath } from "../src/assurance/assurancePolicyStore.js";
import { binderCachePath, binderExportsScopeDir } from "../src/audit/binderStore.js";
import { addCaseToCasebook, initCasebook, loadCasebook, verifyCasebook } from "../src/casebooks/casebookStore.js";
import { getTenants, registerTenant, resetDataResidencyState } from "../src/compliance/dataResidency.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { loadTypedMultiAgentGraph } from "../src/fleet/typedGraph.js";
import { forecastScopeLatestPath } from "../src/forecast/forecastStore.js";
import { captureWorkspaceRecordPredecessor, type RecordLocation } from "../src/storage/workspaceRecordStore.js";
import { targetProfileFile } from "../src/targets/targetProfile.js";
import { enc, filesUnder, idLeadingTo, storeIdFixture } from "./helpers/storeIdFixture.js";

// Targets, advisories, exports, forecasts, runs, graphs and records are files in a folder of their own. The ids that
// lead elsewhere are built from real folders, so this file holds none that could be pasted.
const fixture = storeIdFixture();
afterEach(() => fixture.cleanUp());

const graph = (graphId: string) => ({ graph: { schemaVersion: "2026-05-22", graphId, createdAt: "2026-01-01T00:00:00.000Z",
  nodes: [{ nodeId: "a", nodeType: "agent", label: "A", role: "r", contract: null, permissions: ["READ_ONLY"] }], edges: [] } });

describe("ids an owner sends", () => {
  test("each write route keeps its record in its own folder and answers any other id with 400", async () => {
    const f = await fixture.studio();
    const amc = (...parts: string[]) => join(f.workspace, ".amc", ...parts), outside = join(f.scratch, "made");
    const agent = getAgentPaths(f.workspace, "default");

    const saved = await f.post("/agents/default/targets/apply", { name: "release.v2", mapping: {} });
    expect(saved.status, saved.text).toBe(200);
    expect(filesUnder(agent.targetsDir)).toContain("release.v2.target.json");
    const stored = await f.post("/api/v1/fleet/graph", graph("a4-default"));
    expect(stored.status, stored.text).toBe(201);
    expect((await f.post("/advisories/adv_1700000000000_0123abcd/ack", { note: "seen" })).status).toBe(404);

    const refused: Array<[path: string, body: unknown]> = [
      ["/agents/default/targets/apply", { name: idLeadingTo(agent.targetsDir, outside), mapping: {} }],
      [`/advisories/${enc(idLeadingTo(amc("forecast", "advisories"), outside))}/ack`, { note: "seen" }],
      ["/passport/export", { approvalRequestId: idLeadingTo(amc("passport", "exports", "pending"), outside) }],
      ["/bench/create", { scope: "node", id: idLeadingTo(amc("forecast", "scopes", "nodes"), f.scratch) }],
      ["/api/v1/score/run", { targetName: idLeadingTo(agent.targetsDir, outside) }],
      ["/api/v1/benchmarks/export", { runId: idLeadingTo(agent.runsDir, outside), outFile: "bench.json" }],
      ["/api/v1/fleet/graph", graph(idLeadingTo(amc("fleet", "typed-graphs"), outside))]
    ];
    for (const [path, body] of refused) {
      const answer = await f.post(path, body);
      expect(answer.status, `${path}: ${answer.text}`).toBe(400);
      expect(answer.text).not.toContain(f.workspace);
    }
    expect(filesUnder(f.scratch)).toEqual([]);
    expect(filesUnder(agent.targetsDir).filter((name) => name.includes("made"))).toEqual([]);
  }, 180_000);

  test("an assurance run is read by its own id only", async () => {
    const f = await fixture.studio();
    const runs = join(f.workspace, ".amc", "assurance", "runs");
    expect((await f.get("/assurance/runs/run_none")).status).toBe(404);
    expect((await f.get(`/assurance/runs/${enc(idLeadingTo(runs, f.scratch))}`)).status).toBe(400);
    expect(() => assuranceRunJsonPath(f.workspace, idLeadingTo(runs, f.scratch))).toThrow(/^path escapes the assurance runs folder/);
  }, 120_000);
});

describe("audit binders", () => {
  test("are kept by scope, and the answer names the file from the workspace folder", async () => {
    const f = await fixture.studio();
    const made = await f.post("/audit/scheduler/run-now", { scopeType: "WORKSPACE" });
    expect(made.status, made.text).toBe(200);
    expect(made.text).not.toContain(f.workspace);
    const { cache } = JSON.parse(made.text) as { cache: { path: string; sigPath: string } };
    expect([cache.path, cache.sigPath].map((path) => existsSync(join(f.workspace, path)))).toEqual([true, true]);
    const nested = await f.post("/audit/scheduler/run-now", { scopeType: "NODE", scopeId: "eu/team" });
    expect([nested.status, JSON.parse(nested.text).code], nested.text).toEqual([400, "AUDIT_SELECTION"]);
  }, 180_000);

  test("keep the file a stored id has today", () => {
    const { workspace, scratch } = fixture.workspace();
    const cached = binderCachePath(workspace, "NODE", "region:eu"), exported = binderExportsScopeDir(workspace, "NODE", "region:eu");
    expect([cached, exported].map((path) => path.endsWith("latest_node_region:eu.json") || path.endsWith(join("node", "region:eu")))).toEqual([true, true]);
    expect(() => binderCachePath(workspace, "NODE", "eu/team")).toThrow(/^path escapes the audit binder cache folder/);
    expect(() => binderExportsScopeDir(workspace, "NODE", idLeadingTo(join(exported, ".."), scratch))).toThrow(/^path escapes the audit binder exports folder/);
  }, 120_000);
});

describe("ids and names of today", () => {
  test("keep the file they have", () => {
    const { workspace, scratch } = fixture.workspace();
    const targets = getAgentPaths(workspace, "default").targetsDir;
    for (const name of ["default", "bundle", "release.v2", "team/release"]) expect(targetProfileFile(targets, name)).toBe(join(targets, `${name}.target.json`));
    expect(() => targetProfileFile(targets, idLeadingTo(targets, scratch))).toThrow(/^path escapes the targets folder/);

    const nodes = join(workspace, ".amc", "forecast", "scopes", "nodes");
    for (const id of ["team.a_b", "Team A", "region:eu", "eu/team"]) {
      expect(forecastScopeLatestPath(workspace, { type: "NODE", id })).toBe(join(nodes, id, "latest.json"));
    }
    const agents = join(workspace, ".amc", "forecast", "scopes", "agents");
    expect(forecastScopeLatestPath(workspace, { type: "AGENT", id: "default" })).toBe(join(agents, "default", "latest.json"));
    // A node never reads the forecast of an agent, or the other way round.
    expect(() => forecastScopeLatestPath(workspace, { type: "NODE", id: idLeadingTo(nodes, join(agents, "default")) })).toThrow(/^path escapes the forecast scopes folder/);

    const at: RecordLocation = { area: ["assurance"], kind: "false-positives", idField: "reportId" };
    expect(captureWorkspaceRecordPredecessor(workspace, at, "fp_1").file.endsWith("fp_1.json")).toBe(true);
    expect(() => captureWorkspaceRecordPredecessor(workspace, at, idLeadingTo(join(workspace, ".amc", "assurance", "false-positives"), scratch))).toThrow(/^path escapes the records folder/);
  }, 120_000);

  // On Windows a back slash separates folders, and a file name holds no tab.
  test.skipIf(process.platform === "win32")("a casebook, a graph and a tenant open by the id a person gave them, whatever characters it holds", async () => {
    const f = await fixture.studio(), agentId = "default", oneEntry = [" lead", "ends ", "team\\regression", "tab\tname", "line\nname"];
    const casebooks = join(getAgentPaths(f.workspace, agentId).rootDir, "casebooks"), graphs = join(f.workspace, ".amc", "fleet", "typed-graphs");
    for (const id of ["team/regression", ...oneEntry]) {
      expect(initCasebook(f.workspace, agentId, id).path).toBe(join(casebooks, id, "casebook.yaml"));
      addCaseToCasebook({ workspace: f.workspace, agentId, casebookId: id, title: "t", description: "d", riskTier: "low", allowedActionClasses: ["READ_ONLY"], prompt: "p" });
      expect([loadCasebook(f.workspace, id, agentId).casebook.caseIds.length, verifyCasebook(f.workspace, id, agentId).valid]).toEqual([2, true]);
      const stored = await f.post("/api/v1/fleet/graph", graph(id));
      expect(stored.status, stored.text).toBe(201);
      expect([existsSync(join(graphs, `${id}.json`)), loadTypedMultiAgentGraph(f.workspace, id).graphId]).toEqual([true, id]);
    }
    for (const tenantId of oneEntry) registerTenant({ tenantId, workspaceId: "w", region: "eu-west-1" }, f.workspace);
    resetDataResidencyState();
    expect(getTenants(f.workspace).map((tenant) => tenant.tenantId).sort()).toEqual([...oneEntry].sort());
    for (const id of ["a\0b", idLeadingTo(graphs, f.scratch)]) expect((await f.post("/api/v1/fleet/graph", graph(id))).status, JSON.stringify(id)).toBe(400);
  }, 180_000);
});
