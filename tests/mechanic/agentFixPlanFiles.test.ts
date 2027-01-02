import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, test } from "vitest";
import { buildAgentFixPlan, verifyAgentFixPlan, writeAgentFixPlan } from "../../src/mechanic/agentFixPlan.js";
import type { UnifiedRunResult } from "../../src/unified/unifiedRun.js";

test("a saved repair plan keeps its fingerprint and writes starter files only for the steps that have them", () => {
  const workspace = mkdtempSync(join(tmpdir(), "repair-"));
  const names = ["Enforce", "Watch", "Vault", "Shield", "Score", "Passport", "Comply", "Fleet", "Other"];
  const result: UnifiedRunResult = { agentId: "worker", ts: 100, overallGrade: "D", overallScore: 30, topFixes: [],
    surfaceCoverage: { evaluated: names.length, total: names.length, pending: [], failed: [] },
    modules: names.map(name => ({ name, grade: "D", icon: "", score: 30, summary: "Needs review", issues: [] })) };
  const input = { result, agentId: result.agentId, now: result.ts };
  try {
    expect(() => buildAgentFixPlan({ ...input, result: { ...result, overallScore: null } })).toThrow(/Complete the assessment/);
    const plan = buildAgentFixPlan(input);
    const files = writeAgentFixPlan({ plan, workspace, stamp: "review" });
    expect(verifyAgentFixPlan(JSON.parse(readFileSync(files.planJsonPath, "utf8")))).toBe(true);
    expect(files.artifactPaths.map(file => basename(file))).toEqual(["enforce-guardrails.yaml", "watch-metrics.yaml"]);
    expect(readFileSync(files.artifactPaths[0]!, "utf8")).toContain("ask_first:");
    expect(readFileSync(files.artifactPaths[1]!, "utf8")).toContain("score_drop:");
    const paper = readFileSync(files.planMarkdownPath, "utf8");
    expect(paper).toContain(plan.receiptHash);
    for (const file of files.artifactPaths) expect(paper).toContain(basename(file));
    expect(paper).toContain("amc monitor start --agent worker");
    expect(paper).toContain("amc vault init");
    expect(paper).toContain("- Before: **D** (30/100)");
    expect(plan.steps.at(-1)).toMatchObject({ surface: "Other", applyCommand: "amc --agent worker improve", autoApplicable: false });
  } finally { rmSync(workspace, { recursive: true, force: true }); }
});
