import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { handleEvidenceRoute } from "../src/api/evidenceRouter.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { callRoute } from "./helpers/routeCall.js";

/** The evidence routes over one real workspace with nothing recorded yet: empty answers, and each refusal in its own status. */
let workspace: string;
beforeAll(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "evidence-router-workspace");
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-evidence-router-")));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
}, 60_000);
afterAll(() => { lockVault(workspace); vi.unstubAllEnvs(); rmSync(workspace, { recursive: true, force: true }); });
const call = (method: string, url: string, body?: unknown) => callRoute(handleEvidenceRoute, workspace, method, url, body);

describe("evidence routes over a fresh workspace", () => {
  it("leaves other paths and unknown evidence paths to the next router", async () => {
    expect((await call("GET", "/api/v1/score")).handled).toBe(false);
    expect((await call("DELETE", "/api/v1/evidence/list")).handled).toBe(false);
  });

  it("gaps are empty without runs, and a named missing run returns 404", async () => {
    const runsDir = getAgentPaths(workspace, "agent-x").runsDir;
    expect((await call("GET", "/api/v1/evidence/gaps?agentId=agent-x")).json?.data).toEqual({ agentId: "agent-x", gaps: [], total: 0, note: "No runs found" });
    mkdirSync(runsDir, { recursive: true });
    expect((await call("GET", "/api/v1/evidence/gaps?agentId=agent-x")).json?.data).toEqual({ agentId: "agent-x", gaps: [], total: 0 });
    const missing = await call("GET", "/api/v1/evidence/gaps?runId=run-missing");
    expect([missing.status, missing.json?.ok, missing.json?.error]).toEqual([404, false, "run report not found"]);
  });

  it("each record looked up by an unknown selector is a 404, not a 500", async () => {
    for (const kind of ["episodes", "decisions", "trace-indexes", "observability", "finding-proofs", "lifecycle-receipts"]) {
      const found = await call("GET", `/api/v1/evidence/${kind}/no-such-record?agentId=default`);
      expect([kind, found.handled, found.status, found.json?.ok]).toEqual([kind, true, 404, false]);
    }
  });

  it("refuses a write without its required fields, in words", async () => {
    const refusals: Array<[string, unknown, string]> = [
      ["/api/v1/evidence/decisions/observe", {}, "runId required"],
      ["/api/v1/evidence/ingest", { type: "generic_json" }, "type and content required"],
      ["/api/v1/evidence/collect", { type: "generic_json" }, "inputPath and type required"],
      ["/api/v1/evidence/attest", { ingestSessionId: "ing-1" }, "attestedBy and statement are required to attest"],
      ["/api/v1/evidence/bundle", {}, "runId required for bundle"]
    ];
    for (const [url, body, error] of refusals) {
      const refused = await call("POST", url, body);
      expect([url, refused.status, refused.json?.error]).toEqual([url, 400, error]);
    }
  });

  it("refuses writes naming an absent run or input path", async () => {
    for (const [url, body, status] of [
      ["/api/v1/evidence/decisions/observe", { runId: "run-missing" }, 404],
      ["/api/v1/evidence/collect", { inputPath: join(workspace, "no-such-folder"), type: "generic_json" }, 500],
      ["/api/v1/evidence/bundle", { runId: "run-missing" }, 404]
    ] as const) {
      const failed = await call("POST", url, body);
      expect([url, failed.status, failed.json?.ok]).toEqual([url, status, false]);
      if (status === 404) expect(failed.json?.error).toBe("run report not found");
    }
  });
});

it("the list keeps each bundle and only the run reports of the chosen agent", async () => {
  const { writeFileSync } = await import("node:fs");
  const { bundlesDir, runsDir } = getAgentPaths(workspace, "desk");
  for (const dir of [bundlesDir, runsDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bundlesDir, "copy.zip"), "bundle");
  writeFileSync(join(runsDir, "today.json"), "{}");
  writeFileSync(join(runsDir, "today.md"), "Notes");
  expect((await call("GET", "/api/v1/evidence/list?agentId=desk")).json?.data).toEqual({
    agentId: "desk", total: 2, evidence: [{ file: "copy.zip", dir: "bundles" }, { file: "today.json", dir: "runs" }]
  });
  expect((await call("GET", "/api/v1/evidence/list?agentId=other")).json?.data).toEqual({ agentId: "other", total: 0, evidence: [] });
});

it("the gaps of a named run count unsupported claims and name each question raised", async () => {
  const { writeAnchoredRun } = await import("./helpers/sealedRun.js");
  const agentId = "gaps", runId = "run-desk", ts = Date.now();
  writeAnchoredRun(workspace, getAgentPaths(workspace, agentId).runsDir, {
    agentId, runId, ts, status: "VALID", windowStartTs: ts - 1000, windowEndTs: ts,
    unsupportedClaimCount: 2, inflationAttempts: [{ questionId: "AMC-1.1" }, { questionId: "AMC-1.2" }]
  });
  for (const query of ["&runId=" + runId, ""]) {
    const result = await call("GET", "/api/v1/evidence/gaps?agentId=" + agentId + query);
    expect(result.json?.data).toEqual({ runId, agentId, total: 3,
      gaps: ["2 unsupported claims detected", "Inflation attempt: AMC-1.1", "Inflation attempt: AMC-1.2"] });
  }
});

it.each([
  ["episodes", "episodes"], ["decisions", "receipts"], ["observability", "records"], ["trace-indexes", "indexes"],
  ["failure-clusters", "clusters"], ["finding-proofs", "proofs"], ["lifecycle-receipts", "receipts"]
] as const)("an agent without %s has an empty list even with an unreadable limit", async (path, list) => {
  for (const [query, agentId] of [["", "default"], ["?agentId=other&limit=unknown", "other"], ["?limit=0", "default"]]) {
    const result = await call("GET", "/api/v1/evidence/" + path + query);
    expect(result.status).toBe(200);
    expect(result.json?.data).toEqual({ agentId, total: 0, [list]: [] });
  }
});
