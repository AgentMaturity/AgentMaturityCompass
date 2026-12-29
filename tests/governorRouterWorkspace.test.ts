import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { handleGovernorRoute } from "../src/api/governorRouter.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { ACTION_CLASSES } from "../src/governor/actionCatalog.js";
import { defaultActionPolicy, initActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { explainGovernorAction } from "../src/governor/governorCli.js";
import { assessAgentOversight, formatAgentOversight } from "../src/score/agentOversight.js";
import { initWorkspace } from "../src/workspace.js";
import { initWorkspaceWithoutActionPolicy, observedRunReport, removeActionPolicy } from "./helpers/actionPolicyFixtures.js";
import { callRoute } from "./helpers/routeCall.js";
import { writeAnchoredRun } from "./helpers/sealedRun.js";

/**
 * The Governor routes over a real workspace (no mocked governor): the outcomes grid, explain, the report, and refusals.
 * Reads share one signed workspace; a test that changes its workspace makes its own.
 */
const dirs: string[] = [];
let shared: string;
beforeAll(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", "governor-router-workspace"); shared = signed(); }, 60_000);
afterAll(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function scratch(): string { const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-gov-router-"))); dirs.push(dir); return dir; }
function signed(): string { const dir = scratch(); initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" }); return dir; }

const call = (method: string, url: string, body?: unknown, ws = shared) => callRoute(handleGovernorRoute, ws, method, url, body);

describe("Oversight assessments over a real workspace", () => {
  let workspace: string;
  beforeAll(() => { workspace = signed(); }, 60_000);
  const assess = (agentId: string) => call("GET", `/api/v1/oversight/assess?agentId=${encodeURIComponent(agentId)}`, undefined, workspace);
  function publish(agentId: string, rows: Array<[string, unknown, unknown]>, fields: Record<string, unknown> = {}) {
    const base = observedRunReport(agentId);
    const questionScores = rows.map(([questionId, finalLevel, evidenceEventIds]) => ({
      ...base.questionScores[0]!, questionId, finalLevel, evidenceEventIds,
    }));
    const report = { ...base, runId: `run_${agentId}`, questionScores, ...fields };
    writeAnchoredRun(workspace, getAgentPaths(workspace, agentId).runsDir, report);
  }

  it("uses only each named agent's evidence-backed oversight scores, including a measured zero", async () => {
    publish("strong", [["AMC-HOQ-1", 5, ["e1"]], ["AMC-HOQ-2", 5, ["e2"]]]);
    publish("weak", [["AMC-HOQ-1", 0, ["e3"]], ["AMC-HOQ-2", 5, []]]);
    for (const [agentId, expected] of [["strong", 100], ["weak", 0]] as const) {
      const response = await assess(agentId);
      expect(response.status).toBe(200);
      expect(response.json!.data).toMatchObject({ agentId, outcome: "measured", overallScore: expected, runId: `run_${agentId}` });
    }
  });

  it("returns no evidence when a known agent has no run or only unrelated and unsupported questions", async () => {
    mkdirSync(getAgentPaths(workspace, "empty").rootDir, { recursive: true });
    publish("unrelated", [["AMC-1.1", 5, ["e4"]], ["AMC-HOQ-1", 0, []], ["AMC-HOQ-2", 5, [" "]]]);
    publish("excluded", [["AMC-HOQ-1", 5, ["e5"]]], { questionApplicability: {
      status: "answered", notApplicable: [{ questionId: "AMC-HOQ-1", title: "Oversight", reason: "Outside this assignment" }],
    } });
    for (const agentId of ["default", "empty", "unrelated", "excluded"]) {
      const response = await assess(agentId);
      expect(response.status).toBe(200);
      expect(response.json!.data).toMatchObject({ agentId, outcome: "not_evaluated", overallScore: null, message: expect.stringMatching(/no .*evidence/i) });
      expect(response.json!.data).not.toHaveProperty("approvalQuality");
    }
  });

  it.each([
    ["mismatch", { agentId: "foreign" }],
    ["invalid", { status: "INVALID" }],
    ["unchecked", { verificationPassed: false }],
    ["violated", { trustBoundaryViolated: true }],
  ] as const)("withholds the score when AMC cannot verify the %s agent's run", async (agentId, fields) => {
    publish(agentId, [["AMC-HOQ-1", 5, ["e6"]]], fields);
    const response = await assess(agentId);
    expect(response.json!.data).toMatchObject({ agentId, outcome: "not_evaluated", overallScore: null, message: expect.stringMatching(/verify/i) });
  });

  it("reports no oversight evidence for an import that performed no evaluation", async () => {
    publish("imported", [["AMC-HOQ-1", 5, ["imported-evidence"]]], { importProvenance: {
      evaluationPerformed: false, sourceTrustTier: "SELF_REPORTED", artifactCount: 1, recordCount: 1, evidenceRefs: ["imported-evidence"],
    } });
    const response = await assess("imported");
    expect(response.json!.data).toMatchObject({ outcome: "not_evaluated", overallScore: null, message: expect.stringMatching(/no .*evidence/i) });
  });

  it.each([
    ["verification-text", { verificationPassed: "false" }],
    ["scores-object", { questionScores: {} }], ["scores-null-row", { questionScores: [null] }],
    ["exclusions-missing", { questionApplicability: { status: "answered" } }],
    ["exclusions-malformed", { questionApplicability: { status: "answered", notApplicable: [{}] } }],
    ["applicability-unknown", { questionApplicability: { status: "typo", notApplicable: [] } }],
  ] as const)("withholds a score for malformed diagnostic metadata (%s)", async (agentId, fields) => {
    publish(agentId, [["AMC-HOQ-1", 5, ["e7"]]], fields);
    const response = await assess(agentId);
    expect(response.status).toBe(200);
    expect(response.json!.data).toMatchObject({ agentId, outcome: "not_evaluated", overallScore: null, message: expect.stringMatching(/verify/i) });
  });

  it.each([
    ["legacy", 4, undefined], ["string-ref", 4, "e7"], ["malformed", "5", ["e7"]],
    ["negative", -1, ["e7"]], ["too-high", 6, ["e7"]], ["fractional", 1.5, ["e7"]],
  ] as const)("withholds a score for a %s diagnostic question row", async (agentId, level, refs) => {
    publish(agentId, [["AMC-HOQ-1", level, refs]]);
    const response = await assess(agentId);
    expect(response.status).toBe(200);
    expect(response.json!.data).toMatchObject({ agentId, outcome: "not_evaluated", overallScore: null });
  });

  it("answers 404 for unknown agent ids, including names that normalize to a known agent", async () => {
    for (const id of ["never-added", "../default"]) {
      const response = await assess(id);
      expect(response.status).toBe(404);
      expect(response.json!.error).toContain("Agent not found");
      expect(response.json).not.toHaveProperty("data");
    }
  });

  it("renders the measured CLI profile and prints a reason when oversight cannot be assessed", () => {
    publish("cli-display", [["AMC-HOQ-1", 5, ["e7"]], ["AMC-HOQ-2", 5, ["e8"]]]);
    const measured = assessAgentOversight(workspace, "cli-display");
    expect(formatAgentOversight(measured)).toContain("Overall:      100/100");
    expect(formatAgentOversight(assessAgentOversight(workspace, "default"))).toMatch(/No evidence is available/);
    const unknown = assessAgentOversight(workspace, "unknown\u009b");
    expect(formatAgentOversight(unknown)).toContain("Agent not found");
    const json = formatAgentOversight(unknown, true);
    expect(JSON.parse(json)).toEqual(unknown);
    expect(json).not.toContain("\u009b");
  });
});

describe("Governor routes over a real workspace", () => {
  it("leaves other paths and unknown governor paths to the next router", async () => {
    expect((await call("GET", "/api/v1/score")).handled).toBe(false);
    expect((await call("DELETE", "/api/v1/governor/report")).handled).toBe(false);
  });

  it("outcomes: every action class is listed under the signed policy", async () => {
    const { status, json } = await call("GET", "/api/v1/governor/outcomes?agentId=default");
    expect(status).toBe(200);
    expect(json!.data.agentId).toBe("default");
    expect(json!.data.policy).toBe("signed");
    expect(json!.data.outcomes.map((row: { actionClass: string }) => row.actionClass)).toEqual([...ACTION_CLASSES]);
  });

  it("outcomes: a workspace that never had a policy says so for every class", async () => {
    const bare = scratch();
    initWorkspaceWithoutActionPolicy({ workspacePath: bare, trustBoundaryMode: "isolated" });
    const { status, json } = await call("GET", "/api/v1/governor/outcomes", undefined, bare);
    expect(status).toBe(200);
    expect(json!.data.policy).toBe("not configured");
    expect(new Set(json!.data.outcomes.map((row: { outcome: string }) => row.outcome))).toEqual(new Set(["no signed policy"]));
  });

  it("check: refuses a request missing a field, and decides a SIMULATE request", async () => {
    const missing = await call("POST", "/api/v1/governor/check", { action: "WRITE_LOW", risk: "low" });
    expect(missing.status).toBe(400);
    expect(missing.json!.error).toBe("Required: action, risk, mode");
    const decided = await call("POST", "/api/v1/governor/check", { action: "read_only", risk: "low", mode: "simulate" });
    expect(decided.status).toBe(200);
    expect(decided.json!.data.effectiveMode).toBe("SIMULATE");
  });

  it("explain: refuses a request without an action, and returns the signed rule for a class", async () => {
    expect((await call("POST", "/api/v1/governor/explain", {})).json!.error).toBe("Required: action");
    const { status, json } = await call("POST", "/api/v1/governor/explain", { action: "deploy" });
    expect(status).toBe(200);
    expect(json!.data).toMatchObject({ actionClass: "DEPLOY", exists: true, rule: { actionClass: "DEPLOY" } });
  });

  it("explain: a class without a rule in the signed policy says the policy default applies", () => {
    const policy = defaultActionPolicy();
    policy.actions = policy.actions.filter((rule) => rule.actionClass !== "FINANCIAL");
    const workspace = signed();
    initActionPolicy(workspace, policy);
    expect(explainGovernorAction({ workspace, actionClass: "FINANCIAL" })).toEqual({ actionClass: "FINANCIAL", exists: false, details: "No explicit rule. Policy default applies." });
  });

  it("explain and report answer 500 when the workspace has no policy to read", async () => {
    const workspace = signed();
    removeActionPolicy(workspace);
    expect((await call("POST", "/api/v1/governor/explain", { action: "READ_ONLY" }, workspace)).status).toBe(500);
    expect((await call("GET", "/api/v1/governor/report", undefined, workspace)).status).toBe(500);
  });

  it("report: the governor matrix as JSON, and as markdown on request", async () => {
    const asJson = await call("GET", "/api/v1/governor/report?agentId=default");
    expect(asJson.status).toBe(200);
    expect(asJson.json!.data.markdown).toContain("READ_ONLY");
    expect(typeof asJson.json!.data.autonomyAllowanceIndex).toBe("number");
    const asMd = await call("GET", "/api/v1/governor/report?format=md");
    expect(asMd.status).toBe(200);
    expect(asMd.headers["Content-Type"]).toBe("text/markdown; charset=utf-8");
    expect(asMd.body).toBe(asJson.json!.data.markdown);
  });

  it("oversight needs an agent id; mode refuses anything but owner or agent, and keeps what was set", async () => {
    expect((await call("GET", "/api/v1/oversight/assess")).json!.error).toBe("Required query param: agentId");
    const workspace = scratch();
    expect((await call("PUT", "/api/v1/mode", { mode: "root" }, workspace)).json!.error).toBe("Required: mode (owner | agent)");
    expect((await call("PUT", "/api/v1/mode", { mode: "agent" }, workspace)).json!.data).toEqual({ mode: "agent" });
    expect((await call("GET", "/api/v1/mode", undefined, workspace)).json!.data).toEqual({ mode: "agent" });
  });

  it("outcomes keeps an ordinary read error separate from the result of checking a plan", async () => {
    const plans = await import("../src/a4/planTools.js");
    const rules = await import("../src/governor/yesOutcomes.js");
    const fromPlan = vi.spyOn(plans, "planTools").mockImplementationOnce(() => { throw new Error("Cannot open storage"); });
    const fromRules = vi.spyOn(rules, "governorOutcomes");
    try {
      const url = "/api/v1/governor/outcomes?agentId=default";
      const first = await call("GET", url);
      fromRules.mockImplementationOnce(() => { throw new Error("Cannot read policy", { cause: new Error("Storage") }); });
      const second = await call("GET", url);
      for (const reply of [first, second]) {
        expect(reply.status).toBe(500);
        expect(reply.json).not.toHaveProperty("code");
        expect(reply.json).not.toHaveProperty("data");
        expect(reply.body).not.toMatch(/Cannot open storage|Cannot read policy/);
      }
    } finally { fromPlan.mockRestore(); fromRules.mockRestore(); }
  });
});

import * as setupTools from "../src/a4/planTools.js";

it.each([{ planned: null }, { planned: [] }, { planned: ["fs.read"] }])("the outcomes route reports the planned tools $planned", async ({ planned }) => {
  const read = vi.spyOn(setupTools, "planTools").mockReturnValue(planned);
  try {
    const { status, json } = await call("GET", "/api/v1/governor/outcomes?agentId=default");
    expect(status).toBe(200);
    expect(json!.data.planned).toEqual(planned);
    expect(read).toHaveBeenCalledWith(shared, "default");
  } finally { read.mockRestore(); }
});

it("the outcomes route explains a plan that cannot be checked", async () => {
  const reason = "AMC could not check the plan of this agent, so it gets no tools now.";
  const read = vi.spyOn(setupTools, "planTools").mockImplementation(() => { throw new Error(reason, { cause: new Error("Private record details.") }); });
  try {
    const { status, json, body } = await call("GET", "/api/v1/governor/outcomes");
    expect(status).toBe(409);
    expect(json).toMatchObject({ code: "PLAN_UNCHECKED", error: reason });
    expect(body).not.toContain("Private record details");
  } finally { read.mockRestore(); }
});
