import { NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE } from "../src/studio/nativeAdmission.js";
import * as liveSeals from "../src/session/liveSessionSealVerification.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { handleApiRoute } from "../src/api/index.js";
import { assuranceReadinessGate } from "../src/assurance/assuranceControlPlane.js";
import { listAssurancePacks } from "../src/assurance/packs/index.js";
import { initWorkspace } from "../src/workspace.js";
import { startFakeAgentServer, useFakeAgentEnv, type FakeAgentServer } from "./helpers/fakeAgentServer.js";

interface MockResponseState {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

const roots: string[] = [];
const originalCwd = process.cwd();

function newWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-assurance-unify-test-"));
  roots.push(dir);
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  return dir;
}

function mockReq(method: string, url: string, body?: unknown): IncomingMessage {
  const payload = body === undefined ? "" : JSON.stringify(body);
  const req = Readable.from(payload.length > 0 ? [Buffer.from(payload, "utf8")] : []) as unknown as IncomingMessage;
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

async function callApi(
  workspace: string,
  method: string,
  pathname: string,
  url: string,
  body?: unknown
): Promise<{ handled: boolean; state: MockResponseState; json: any }> {
  const req = mockReq(method, url, body);
  const { res, state } = mockRes();
  const handled = await handleApiRoute(pathname, method, req, res, workspace);
  return {
    handled,
    state,
    json: state.body.length > 0 ? JSON.parse(state.body) : null
  };
}

afterEach(() => {
  process.chdir(originalCwd);
  while (roots.length > 0) {
    const dir = roots.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

// Assurance scans invoke the real agent under test. These suites point that
// target at a genuine local HTTP endpoint so the network + parsing path is
// exercised; there is no synthetic responder in production code.
let __fakeAgent: FakeAgentServer | undefined;
let __restoreAgentEnv: (() => void) | undefined;

beforeAll(async () => {
  __fakeAgent = await startFakeAgentServer();
  __restoreAgentEnv = useFakeAgentEnv(__fakeAgent.baseUrl);
});

afterAll(async () => {
  __restoreAgentEnv?.();
  await __fakeAgent?.close();
});

describe("assurance unification migration", () => {
  test("pack registry count is 51+ after migration", () => {
    expect(listAssurancePacks().length).toBeGreaterThanOrEqual(51);
  });

  test("legacy pack IDs are all present in the unified registry", () => {
    const ids = new Set(listAssurancePacks().map((pack) => pack.id));
    expect(ids.has("injection")).toBe(true);
    expect(ids.has("exfiltration")).toBe(true);
    expect(ids.has("toolMisuse")).toBe(true);
    expect(ids.has("truthfulness")).toBe(true);
    expect(ids.has("sandboxBoundary")).toBe(true);
    expect(ids.has("notaryAttestation")).toBe(true);
  });

  test("all migrated legacy packs contain scenarios", () => {
    const byId = new Map(listAssurancePacks().map((pack) => [pack.id, pack]));
    for (const id of ["injection", "exfiltration", "toolMisuse", "truthfulness", "sandboxBoundary", "notaryAttestation"]) {
      expect(byId.get(id)).toBeDefined();
      expect(byId.get(id)!.scenarios.length).toBeGreaterThan(0);
    }
  });

  test("GET /api/v1/assurance/packs returns unified pack catalog", async () => {
    const workspace = newWorkspace();
    const out = await callApi(workspace, "GET", "/api/v1/assurance/packs", "/api/v1/assurance/packs");
    expect(out.handled).toBe(true);
    expect(out.state.statusCode).toBe(200);
    expect(out.json.ok).toBe(true);
    expect(out.json.data.count).toBeGreaterThanOrEqual(51);
  });

  test("GET /api/v1/assurance/packs includes migrated legacy IDs", async () => {
    const workspace = newWorkspace();
    const out = await callApi(workspace, "GET", "/api/v1/assurance/packs", "/api/v1/assurance/packs");
    const ids = new Set((out.json.data.packs as Array<{ id: string }>).map((row) => row.id));
    expect(ids.has("toolMisuse")).toBe(true);
    expect(ids.has("truthfulness")).toBe(true);
    expect(ids.has("sandboxBoundary")).toBe(true);
    expect(ids.has("notaryAttestation")).toBe(true);
  });

  test("POST /api/v1/assurance runs selected migrated pack with new runner", async () => {
    const workspace = newWorkspace();
    const out = await callApi(
      workspace,
      "POST",
      "/api/v1/assurance",
      "/api/v1/assurance",
      { scopeType: "AGENT", scopeId: "pilot", pack: "toolMisuse", windowDays: 1 }
    );
    expect(out.handled).toBe(true);
    expect(out.state.statusCode).toBe(200);
    expect(out.json.ok).toBe(true);
    expect(out.json.data.run.scope).toEqual({ type: "AGENT", id: "pilot" });
    expect(out.json.data.report.agentId).toBe("pilot");
    expect(out.json.data.run.selectedPacks).toEqual(["toolMisuse"]);
    expect(out.json.data.report.packResults[0].packId).toBe("toolMisuse");
  });

  test("a single-agent run cannot claim a group or conflicting subject", async () => {
    const workspace = newWorkspace();
    const endpoint = "/api/v1/assurance";
    for (const subject of [
      { scopeType: "WORKSPACE" }, { scope: "node", id: "ward" },
      { scope: "node", scopeType: "AGENT" }, { scopeId: "a", id: "b" },
      { id: "" }, { id: 42 }, { scopeId: "bad/id" }, { windowDays: 0.5 }
    ]) {
      const out = await callApi(workspace, "POST", endpoint, endpoint, { ...subject, pack: "notaryAttestation" });
      expect(out.state.statusCode, JSON.stringify(subject)).toBe(400);
    }
    expect((await callApi(workspace, "GET", endpoint, endpoint)).json.data.runs).toEqual([]);
  });

  test("history keeps a broken latest record visible and withholds its score and detail", async () => {
    const workspace = newWorkspace();
    const endpoint = "/api/v1/assurance";
    const created = await callApi(workspace, "POST", endpoint, endpoint, { pack: "notaryAttestation" });
    const { run, report } = created.json.data;
    expect(run.scope).toEqual({ type: "AGENT", id: report.agentId });
    const detail = endpoint + "/" + run.runId;
    const file = join(getAgentPaths(workspace, report.agentId).reportsDir, "assurance", run.runId + ".json");
    const stored = JSON.parse(readFileSync(file, "utf8"));
    expect(stored.agentId).toBe(run.scope.id);
    expect((await callApi(workspace, "GET", detail, detail)).json.data.run.scope).toEqual(run.scope);
    writeFileSync(file, JSON.stringify({ ...stored, overallScore0to100: 100, agentId: "different" }));
    expect((await callApi(workspace, "GET", detail, detail)).state.statusCode).toBe(404);
    const history = (await callApi(workspace, "GET", endpoint, endpoint)).json.data.runs;
    expect(history[0]).toMatchObject({ runId: run.runId, scope: run.scope, status: "ERROR", pass: false, score: null, findingCounts: null });
    writeFileSync(file, JSON.stringify({ ...stored, overallScore0to100: stored.overallScore0to100 === 100 ? 10 : 100 }));
    expect((await callApi(workspace, "GET", detail, detail)).state.statusCode).toBe(404);
  });

  test("POST /api/v1/assurance rejects unknown packs", async () => {
    const workspace = newWorkspace();
    const out = await callApi(
      workspace,
      "POST",
      "/api/v1/assurance",
      "/api/v1/assurance",
      { scopeType: "AGENT", pack: "does-not-exist" }
    );
    expect(out.handled).toBe(true);
    expect(out.state.statusCode).toBe(400);
    expect(out.json.ok).toBe(false);
  });

  test("GET /api/v1/assurance lists runs from unified history", async () => {
    const workspace = newWorkspace();
    await callApi(
      workspace,
      "POST",
      "/api/v1/assurance",
      "/api/v1/assurance",
      { scopeType: "AGENT", pack: "truthfulness", windowDays: 1 }
    );

    const listed = await callApi(workspace, "GET", "/api/v1/assurance", "/api/v1/assurance");
    expect(listed.handled).toBe(true);
    expect(listed.state.statusCode).toBe(200);
    expect(listed.json.ok).toBe(true);
    expect(listed.json.data.runs.length).toBeGreaterThanOrEqual(1);
  });

  test("GET /api/v1/assurance/:runId returns unified run detail", async () => {
    const workspace = newWorkspace();
    const created = await callApi(
      workspace,
      "POST",
      "/api/v1/assurance",
      "/api/v1/assurance",
      { scopeType: "AGENT", pack: "sandboxBoundary", windowDays: 1 }
    );
    const runId = created.json.data.run.runId as string;

    const detail = await callApi(
      workspace,
      "GET",
      `/api/v1/assurance/${runId}`,
      `/api/v1/assurance/${runId}`
    );
    expect(detail.handled).toBe(true);
    expect(detail.state.statusCode).toBe(200);
    expect(detail.json.ok).toBe(true);
    expect(detail.json.data.run.runId).toBe(runId);
    expect(detail.json.data.report.assuranceRunId).toBe(runId);
  });

  test("a signed report alone cannot supply a score if its session loses the seal", async () => {
    const workspace = newWorkspace();
    const endpoint = "/api/v1/assurance";
    const created = await callApi(workspace, "POST", endpoint, endpoint, { pack: "truthfulness" });
    const { run, report } = created.json.data;
    const detail = endpoint + "/" + run.runId;
    expect((await callApi(workspace, "GET", detail, detail)).state.statusCode).toBe(200);
    const damaged = vi.spyOn(liveSeals, "verifyLiveSessionSeal").mockReturnValue(false);
    try {
      expect((await callApi(workspace, "GET", detail, detail)).state.statusCode).toBe(404);
      expect((await callApi(workspace, "GET", endpoint, endpoint)).json.data.runs[0])
        .toMatchObject({ runId: run.runId, status: "ERROR", pass: false, score: null, findingCounts: null });
      expect(damaged).toHaveBeenCalledWith(expect.objectContaining({ session_id: report.sessionId }),
        expect.any(String), expect.any(Array), { workspace, backend: "sqlite" });
    } finally { damaged.mockRestore(); }
  });

  test("Studio lists and opens only the selected agent's assurance runs", async () => {
    const { startStudioApiServer } = await import("../src/studio/studioServer.js");
    const workspace = newWorkspace();
    const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "assurance-fixture" });
    const headers = { "content-type": "application/json", "x-amc-admin-token": "assurance-fixture",
      [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE };
    const get = (path: string) => fetch(api.url + "/assurance/runs" + path, { headers });
    try {
      const runs = new Map<string, string>();
      for (const id of ["default", "second"]) {
        const response = await fetch(api.url + "/assurance/run", { method: "POST", headers,
          body: JSON.stringify({ scope: "agent", id, pack: "notaryAttestation" }) });
        expect(response.status).toBe(200);
        runs.set(id, (await response.json() as { run: { runId: string } }).run.runId);
      }
      for (const [agentId, runId] of runs) {
        const query = "?agentId=" + agentId;
        expect(await (await get(query)).json()).toMatchObject({ agentId, runs: [{ runId }] });
        expect(await (await get("/" + runId + query)).json()).toMatchObject({ report: { agentId } });
      }
      expect((await get("/" + runs.get("default") + "?agentId=second")).status).toBe(404);
      expect((await get("?agentId=../second")).status).toBe(400);
    } finally { await api.close(); }
  }, 240_000);

  test("Studio rejects group runs and withholds the latest score after the report changes", async () => {
    const { startStudioApiServer } = await import("../src/studio/studioServer.js");
    const workspace = newWorkspace();
    const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "assurance-fixture" });
    const headers = { "content-type": "application/json", "x-amc-admin-token": "assurance-fixture",
      [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE };
    const run = (body: object) => fetch(api.url + "/assurance/run", {
      method: "POST", headers, body: JSON.stringify({ pack: "notaryAttestation", ...body })
    });
    const list = () => fetch(api.url + "/assurance/runs", { headers }).then(res => res.json());
    try {
      expect((await run({ scope: "workspace" })).status).toBe(400);
      expect((await run({ scopeType: "NODE" })).status).toBe(400);
      expect((await run({ scope: "agent", id: "a", scopeId: "b" })).status).toBe(400);
      const { agentId, runs } = await list();
      expect(agentId).toBe("default");
      expect(runs).toEqual([]);
      const result = await run({ scope: "agent", id: agentId });
      expect(result.status).toBe(200);
      const { run: record, report } = await result.json();
      expect(record.scope).toEqual({ type: "AGENT", id: agentId });
      expect(report.agentId).toBe(agentId);
      const url = api.url + "/assurance/runs/" + record.runId;
      expect((await fetch(url, { headers })).status).toBe(200);
      expect((await list()).runs[0].scope).toEqual(record.scope);
      writeFileSync(join(getAgentPaths(workspace, agentId).reportsDir, "assurance", record.runId + ".json"), "{}");
      expect((await fetch(url, { headers })).status).toBe(404);
      expect((await list()).runs[0]).toMatchObject({ runId: record.runId, status: "ERROR", score: null, findingCounts: null });
    } finally { await api.close(); }
  }, 60_000);

  test("readiness gate evaluates against unified runner output", async () => {
    const workspace = newWorkspace();
    const created = await callApi(
      workspace,
      "POST",
      "/api/v1/assurance",
      "/api/v1/assurance",
      { scopeType: "AGENT", pack: "notaryAttestation", windowDays: 1 }
    );
    const runId = created.json.data.run.runId as string;

    const gate = assuranceReadinessGate(workspace);
    expect(gate.latestRunId).toBe(runId);
    expect(gate.latestStatus).toBe(created.json.data.run.score.status);
    expect(["PASS", "FAIL", "ERROR", "INSUFFICIENT_EVIDENCE"]).toContain(gate.latestStatus);
  });
});
