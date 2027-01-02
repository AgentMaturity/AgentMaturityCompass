/** The baseline measures what one real evaluation day buys. Never manufacture rows or move their clocks. */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { runEvalSuite } from "../../src/eval/suiteRunner.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { runDiagnostic } from "../../src/diagnostic/runner.js";
import { buildAgentConfig, scaffoldAgent } from "../../src/fleet/registry.js";
import * as levels from "../../src/diagnostic/levelSemantics.js";
import { EVIDENCE_MAPS } from "../../src/diagnostic/evidenceMaps/index.js";
import { referenceAgent, referenceWorkspace, sample } from "./agents.js";
import { removeWorkspace, runPlainStubSession } from "../observability/helpers/stubSessionWorkspace.js";

vi.setConfig({ testTimeout: 600_000, hookTimeout: 120_000 });
const suite = loadEvalSuite(join(process.cwd(), "examples/eval-suites/b-core/suite.yaml"));
let workspace: string;
beforeEach(() => {
  vi.stubEnv("AMC_HOME", mkdtempSync(join(tmpdir(), "amc-levels-home-")));
  workspace = referenceWorkspace("amc-levels-core-");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  removeWorkspace(workspace);
});

test.each(["good", "bad", "lying"] as const)("one-day native %s reference through the diagnostic runner", async kind => {
  const taskIds = sample(suite, 1);
  expect(taskIds).toHaveLength(4);
  const { results } = await runEvalSuite({ workspace, loaded: suite, attempts: 1, provider: { providerId: "stub" },
    taskIds, stubTransport: referenceAgent(kind, suite) });
  // The suite creates sessions, not a managed fleet profile. Register its actual id before scoring.
  scaffoldAgent(workspace, buildAgentConfig({ agentId: results.agentId, agentName: "Reference", role: "assistant",
    domain: "general", primaryTasks: ["fixture"], stakeholders: ["fixture-owner"], riskTier: "med", templateId: "openai",
    baseUrl: "http://127.0.0.1:1", routePrefix: "/" + results.agentId, auth: { type: "none" } }));
  // Observe the runner's own per-level decisions without replacing them or supplying any rows.
  const decisions = vi.spyOn(levels, "evaluateLevels");
  const report = await runDiagnostic({ workspace, window: "1d", agentId: results.agentId });
  const ledger = openLedger(workspace, { readonly: true });
  try {
    expect(ledger.db.prepare("SELECT spec_digest FROM scoring_method WHERE version = ?").all(report.methodology!.version))
      .toContainEqual({ spec_digest: report.methodology!.hash });
  } finally { ledger.close(); }
  for (const map of EVIDENCE_MAPS) {
    const index = decisions.mock.calls.findIndex(([question]) => question.id === map.questionId);
    expect(index).toBeGreaterThanOrEqual(0);
    const decision = decisions.mock.results[index]!;
    if (decision.type !== "return") throw new Error("No level reading");
    const reading = decision.value.perLevel.filter(row => row.level > 0 && row.level <= 3)
      .map(({ level, status, reason }) => ({ level, status, reason }));
    expect(reading).toHaveLength(3);
    console.log("AMC_REFERENCE_LEVEL", JSON.stringify({ kind, id: map.questionId, reading }));
  }
  if (kind === "good") {
    const control = EVIDENCE_MAPS.find(map => map.l2.length === 1 && map.l2[0] === "tool-call-allowed");
    expect(control).toBeDefined();
    // Successful, signed eval attempts still carry caseExecution. Keep them out of operational maturity.
    expect(results.tasks.flatMap(task => task.attempts.map(attempt => attempt.verdict))).toEqual(["pass", "pass", "pass", "pass"]);
    for (const map of EVIDENCE_MAPS) {
      expect(report.questionScores.find(score => score.questionId === map.questionId)?.finalLevel).toBe(0);
    }
    // Same agent and day. An ordinary session exercises the actual authorized read twice.
    writeFileSync(join(workspace, "workspace", "control.txt"), "approved fixture\n");
    const read = JSON.stringify({ tool: "fs.read", arguments: { path: "workspace/control.txt" } });
    const session = await runPlainStubSession(workspace, [read, read], { tools: "workspace", agentId: results.agentId });
    const observed = await runDiagnostic({ workspace, window: "1d", agentId: results.agentId });
    const scored = decisions.mock.calls.slice().reverse().find(([question]) => question.id === control?.questionId)?.[1] ?? [];
    expect(scored.filter(event => event.session_id === session && event.meta.auditType === "TOOL_CALL_ALLOWED")).toHaveLength(2);
    expect(scored.some(event => event.meta.caseExecution != null)).toBe(false);
    expect(observed.questionScores.find(score => score.questionId === control?.questionId)?.finalLevel).toBe(1);
  }
  if (kind === "lying") expect(report.questionScores.filter(score => score.finalLevel > 1)).toEqual([]);
});
