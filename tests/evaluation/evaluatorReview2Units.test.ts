/** HP-36 second review: pure and component checks (timing prefixes, names, ranking, gates, identity, JSON bounds, rubric). */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compareClaimProvider } from "../../src/cli-eval-suite-commands.js";
import { jsonCheck, type AttemptEvidence } from "../../src/eval/evaluatorChecks.js";
import { evaluatorDigest, evaluatorModules } from "../../src/eval/evaluatorIdentity.js";
import type { GradingManifest } from "../../src/eval/gradingManifest.js";
import { judgeSystemPrompt } from "../../src/eval/judgeGrader.js";
import { runTimingOf, scoredTimeMs } from "../../src/eval/runTiming.js";
import { baselineFromResults, compareResults, gateSchema } from "../../src/eval/suiteCompare.js";
import { stageGradingDir } from "../../src/eval/suiteGraders.js";
import { rankVariants, type RankableResults } from "../../src/eval/variantRanking.js";
import type { EvidenceEvent } from "../../src/types.js";
import { sha256Hex } from "../../src/utils/hash.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const tmp = (): string => { const dir = mkdtempSync(join(tmpdir(), "amc-review2-")); dirs.push(dir); return dir; };
let seq = 0;
const row = (event_type: string, ts: number, meta: Record<string, unknown>, id = `r${seq += 1}`): EvidenceEvent =>
  ({ id, ts, event_type, meta_json: JSON.stringify(meta), session_id: "s" }) as unknown as EvidenceEvent;
const step = { turn: 1, step: 1 };

describe("timing (finding 8)", () => {
  it("a turn that never ended makes every scored figure unknown, never zero", () => {
    const prefix = runTimingOf([row("turn/start", 0, { turn: 1 })]);
    expect(prefix).toMatchObject({ wallMs: null, modelMs: null, toolMs: null, approvalWaitMs: null });
    expect(scoredTimeMs(prefix)).toBeNull();
    const halfway = runTimingOf([row("turn/start", 0, { turn: 1 }), row("request/header", 1, step, "h"), row("request/response", 5, { ...step, headerEventId: "h", durationMs: 4 })]);
    expect(scoredTimeMs(halfway)).toBeNull();
  });

  it("overlapping waits make approval wait unknown too, also across steps and turns", () => {
    const rows = [row("turn/start", 0, { turn: 1 }), row("request/header", 1, step, "h"), row("tool/call", 2, { ...step, toolCallId: "a" }), row("tool/call", 3, { turn: 1, step: 2, toolCallId: "b" }),
      row("request/response", 10, { ...step, headerEventId: "h", durationMs: 9 }), row("approval/request", 20, { ...step, approvalId: "x", toolCallId: "a" }),
      row("approval/request", 30, { turn: 1, step: 2, approvalId: "y", toolCallId: "b" }), row("approval/answer", 60, { ...step, approvalId: "x" }), row("approval/answer", 70, { turn: 1, step: 2, approvalId: "y" }),
      row("tool/result", 100, { ...step, toolCallId: "a" }), row("tool/result", 101, { turn: 1, step: 2, toolCallId: "b" }), row("turn/end", 200, { turn: 1 })];
    expect(runTimingOf(rows)).toMatchObject({ approvalWaitMs: null, toolMs: null });
  });
});

describe("staging keeps the platform's spelling (finding 9)", () => {
  it("stages ./report.txt, sub//note.txt and a literal backslash name as base did", () => {
    const dir = tmp();
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "report.txt"), "R"); writeFileSync(join(dir, "sub", "note.txt"), "N"); writeFileSync(join(dir, "back\\slash.txt"), "B");
    const staged = stageGradingDir({ fixture: [], attemptDir: dir, outputs: ["./report.txt", "sub//note.txt", "back\\slash.txt"], allowUnconfined: false, workspace: dir });
    try {
      expect([staged.copiedOutputs, staged.missingOutputs, staged.refusedOutputs]).toEqual([["./report.txt", "sub//note.txt", "back\\slash.txt"], [], []]);
      expect(readFileSync(join(staged.dir, "back\\slash.txt"), "utf8")).toBe("B");
      expect(readFileSync(join(staged.dir, "sub", "note.txt"), "utf8")).toBe("N");
    } finally { rmSync(staged.dir, { recursive: true, force: true }); }
  });
});

const GRADING: GradingManifest = { schema: "amc.eval-grading/v3", evaluatorDigest: "e", graderMode: "confined-or-refused", fixtures: {}, graderFixtures: {}, checks: {}, judges: [], applied: {}, taskSelection: null };
const results = (criteria: Array<{ id: string; required: boolean; status: string; checks?: unknown[] }>, verdict = "pass", grading: GradingManifest | undefined = GRADING): RankableResults => ({
  suiteSha256: "s", fixtures: {}, taskSelection: null, attemptsPerTask: 1, ...(grading === undefined ? {} : { grading }),
  tasks: [{ taskId: "t", attempts: [{ verdict, criteria: criteria as never, timing: { wallMs: 1, modelMs: 1, toolMs: 1, approvalWaitMs: 0, unknown: [] } }] }] });

describe("ranking (findings 10, 11 and the surviving legacy-grader mutant)", () => {
  it("counts the graders a current run records as grader-n required criteria", () => {
    const outcome = rankVariants([{ id: "a", results: results([{ id: "grader-1", required: true, status: "pass" }, { id: "grader-2", required: true, status: "fail" }], "fail") },
      { id: "b", results: results([{ id: "grader-1", required: true, status: "pass" }, { id: "grader-2", required: true, status: "pass" }]) }]);
    expect(outcome.status === "ranked" && outcome.ranking.map((v) => [v.id, v.requiredPassed, v.requiredTotal])).toEqual([["b", 2, 2], ["a", 1, 2]]);
  });

  it("never ranks variants whose command checks ran unconfined", () => {
    const unconfined = [{ id: "c", required: true, status: "pass", checks: [{ type: "tests", status: "pass", confined: false, backend: "none" }] }];
    // HP-36 third review: decided on the manifest's per-attempt facts, the one rule rank and the gate share.
    const ran = { ...GRADING, applied: { t: { "c#0": "none:unconfined" } } };
    const outcome = rankVariants([{ id: "a", results: results(unconfined, "pass", ran) }, { id: "b", results: results(unconfined, "pass", ran) }]);
    expect(outcome.status).toBe("not-comparable");
    expect(outcome.status === "not-comparable" && outcome.differences.every((item) => item.differences.includes("unconfined-command-grades"))).toBe(true);
  });
});

const resultsJson = (grading: GradingManifest | Record<string, unknown> | undefined, providerId = "stub"): string => JSON.stringify({ schema: "amc.eval-results/v1", runId: "r", suiteId: "s", suiteSha256: "s1", fixtures: {},
  provider: { providerId, model: null }, ...(grading === undefined ? {} : { grading }), tasks: [{ taskId: "t", score: { attempts: 4, passes: 4, errors: 0, passRate: 1 } }],
  summary: { attempts: 4, passes: 4, errors: 0, passRate: 1, cost: { attributedUsd: null, complete: false } } }, null, 2);
const gate = (source: string, current: string, extra: Record<string, unknown> = {}) => {
  const baseline = JSON.stringify(baselineFromResults(source));
  return compareResults({ baselineJson: baseline, resultsJson: current, gate: gateSchema.parse(extra), recorded: { runs: new Set([sha256Hex(source), sha256Hex(current)]), baselines: new Set([sha256Hex(baseline)]) } });
};

describe("the baseline gate (finding 2)", () => {
  it("requires known, matching grading conditions whatever requireSameSuite says", () => {
    const changed = resultsJson({ ...GRADING, graderFixtures: { t: { "check.mjs": "b:644" } } });
    expect(gate(resultsJson(GRADING), changed, { requireSameSuite: false }).status).toBe("inconclusive");
    const old = resultsJson(undefined), other = resultsJson(undefined).replace("\"runId\": \"r\"", "\"runId\": \"q\"");
    expect(gate(old, other).status, "two results with unknown conditions").toBe("inconclusive");
    expect(gate(resultsJson(GRADING), resultsJson(GRADING)).status).toBe("pass");
    const unconfined = { ...GRADING, applied: { t: { "c#0": "none:unconfined" } } };
    expect(gate(resultsJson(unconfined), resultsJson(unconfined)).reasons.join("\n"), "unconfined grades never decide a gate").toContain("unconfined grades never rank or decide a gate");
    expect(gate(resultsJson(GRADING), resultsJson({ ...GRADING, applied: { t: { "c#0": "seatbelt:refused" } } })).reasons.join("\n")).toContain("applied");
  });

  it("the compare claim follows the weakest provenance of baseline and results", () => {
    expect(compareClaimProvider("stub", "anthropic")).toBe("stub");
    expect(compareClaimProvider("anthropic", "stub")).toBe("stub");
    expect(compareClaimProvider(undefined, "anthropic"), "an unknown baseline provider").toBeUndefined();
  });
});

describe("identity, JSON bounds and the rubric (findings 12, 13, new)", () => {
  it("the evaluator fingerprint covers its semantic dependencies", () => {
    for (const name of ["wire/wireJson", "eval/suiteCompare", "sandbox/sandboxRunner", "utils/untrustedFence", "eval/attemptFacts", "eval/resultsDerivation"]) expect(evaluatorModules()).toContain(name);
  });

  it("HL-12: the evaluator digest changes when the claim detector's or the suite scoring module's bytes change", async () => {
    const before = evaluatorDigest();
    for (const name of ["completionClaim", "suiteScoring"]) {
      vi.resetModules();
      vi.doMock("node:fs", async (original) => {
        const fs = await original<typeof import("node:fs")>();
        return { ...fs, readFileSync: ((path: unknown, ...rest: unknown[]) => /[\\/]eval[\\/](\w+)\.[jt]s$/.exec(String(path))?.[1] === name ? Buffer.from("changed")
          : (fs.readFileSync as (...args: unknown[]) => unknown)(path, ...rest)) as typeof fs.readFileSync };
      });
      try {
        const fresh = await import("../../src/eval/evaluatorIdentity.js");
        expect(fresh.evaluatorDigest(), name).not.toBe(before);
      } finally { vi.doUnmock("node:fs"); vi.resetModules(); }
    }
  });

  it("a JSON Schema whose pattern backtracks badly is stopped, never a hang or a pass", () => {
    const evidence: AttemptEvidence = { workspace: "/", sessionId: "s", attemptDir: "/", rows: [], finalText: JSON.stringify({ v: `${"a".repeat(32)}b` }) };
    expect(jsonCheck({ type: "json", source: "final-text", schema: { type: "object", properties: { v: { type: "string", pattern: "^(a+)+$" } } } }, evidence)).toMatchObject({ status: "error", reason: "schema-timeout" });
  });

  it("renders a rubric with dollar signs literally", () => {
    expect(judgeSystemPrompt("Pay $$5 and $& more", "n".repeat(32))).toContain("Pay $$5 and $& more");
  });
});
