/** HP-37: `amc evolve run | show` wiring: a spent test split ends before any run; show verifies the signed receipt. */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerEvolveCommands } from "../../src/cli-evolve-commands.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { claimTest } from "../../src/evolve/evolveSpent.js";
import { drawSplits } from "../../src/evolve/evolveSplit.js";
import { receiptPath, writeReceipt, type EvolveReceiptBody } from "../../src/evolve/evolveReceipt.js";
import { savePresets } from "../../src/presets/agentPresets.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

vi.setConfig({ testTimeout: 300_000 });
const DIR = resolve("examples/eval-suites/evolve-stub");
const cwd = process.cwd();
let ws: string;
let out: string[];
let err: string[];
beforeEach(() => {
  ws = stubWorkspace("amc-evolve-cli-");
  out = []; err = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { out.push(args.join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { err.push(args.join(" ")); });
  process.chdir(ws);
});
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; vi.restoreAllMocks(); removeWorkspace(ws); });

async function amc(...args: string[]): Promise<void> {
  const program = new Command().exitOverride();
  registerEvolveCommands(program);
  await program.parseAsync(["node", "amc", ...args]);
}
const run = (...extra: string[]) => amc("evolve", "run", "--suite", join(DIR, "suite.yaml"), "--safety-suite", join(DIR, "safety.yaml"), ...extra);

describe("amc evolve", () => {
  it("run ends with TEST_SPENT before any run when the test cases were claimed; show verifies the receipt and refuses an edited one", async () => {
    claimTest(ws, { loopId: "earlier", winnerPersonaDigest: "w", baselinePersonaDigest: "b", route: { providerId: "stub", model: null }, attemptSettings: {},
      testDigests: drawSplits(loadEvalSuite(join(DIR, "suite.yaml"))).digests.test });
    await run("--persona-file", join(DIR, "baseline-persona.txt"), "--loop-id", "cli");
    expect(process.exitCode).toBeUndefined();
    expect(out.join("\n")).toContain("verdict: TEST_SPENT");
    expect(out.join("\n")).toContain("Only stub workflows are verified; no real improvement has been measured.");
    out = [];
    await amc("evolve", "show", "cli", "--json");
    expect(JSON.parse(out.join("\n"))).toMatchObject({ verdict: "TEST_SPENT", isolation: "same-user", claimKind: "synthetic_example" });
    const path = receiptPath(ws, "cli");
    writeFileSync(path, readFileSync(path, "utf8").replace("TEST_SPENT", "IMPROVED"));
    await amc("evolve", "show", "cli");
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toMatch(/does not verify/);
  });

  it("refuses an effort setting and an ambiguous baseline", async () => {
    await expect(run("--persona-file", "p.txt", "--effort", "high")).rejects.toThrow(/unknown option '--effort'/);
    await run("--persona-file", "p.txt", "--preset", "x");
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toMatch(/exactly one of --persona-file/);
  });

  it("run takes the baseline from a signed preset and names it in the receipt; a preset without a persona is refused", async () => {
    const preset = { description: "d", providerId: "stub", model: "amc-stub-1" };
    savePresets(ws, [{ ...preset, id: "base", persona: readFileSync(join(DIR, "baseline-persona.txt"), "utf8").trim() }, { ...preset, id: "bare" }]);
    claimTest(ws, { loopId: "earlier", winnerPersonaDigest: "w", baselinePersonaDigest: "b", route: { providerId: "stub", model: null }, attemptSettings: {},
      testDigests: drawSplits(loadEvalSuite(join(DIR, "suite.yaml"))).digests.test });
    await run("--preset", "base", "--json", "--max-steps", "2", "--max-tokens", "256", "--model", "amc-stub-1");
    const receipt = JSON.parse(out.join("\n")) as EvolveReceiptBody & { receiptPath: string };
    expect(receipt.baseline.preset).toMatchObject({ id: "base" });
    expect(receipt.loopId).toMatch(/^loop-[0-9a-f]{8}$/);
    await run("--preset", "bare");
    expect(err.join("\n")).toMatch(/preset bare has no persona/);
    await run("--preset", "base", "--attempts", "11");
    expect(err.join("\n")).toMatch(/--attempts must be a whole number from 1 to 10/);
  });

  it("show prints the numbers, every candidate and the persona, plain or as a change against a baseline file, escaped", async () => {
    const numbers = { families: 6, discordant: 6, wins: 6, losses: 0, ties: 0, pValue: 1 / 64, alpha: 0.05, baselinePassRate: 0, candidatePassRate: 1, passRateDelta: 1, requiredLosses: 0 };
    const variant = { id: "g1c1", parent: "baseline", personaDigest: "d", patchDigest: "p", outcome: "ran" as const, refusal: null, trainPassRate: 1, selectPassRate: 1, safetyPassed: true, excluded: null };
    writeReceipt(ws, { schema: "amc.evolve-receipt/v1", loopId: "made", createdAt: 1, amcVersion: "x", isolation: "same-user", note: "Only stub workflows are verified; no real improvement has been measured.",
      verdict: "IMPROVED", reason: "sign test", numbers, baseline: { personaDigest: "b", preset: null },
      candidate: { id: "g1c1", personaDigest: "d", persona: "Keep.\nNew line \u001b[31mred", patchDigest: "p", editorSessionId: null },
      corpus: { suiteId: "s", partitionDigest: "x", digests: { train: [], select: [], test: [] } }, testClaim: null,
      safety: { suiteSha256: "s", baselineRun: null, candidateRun: null, candidatePassed: true }, route: { providerId: "stub", model: null },
      attemptSettings: { attempts: 1, maxSteps: 2, generations: 1, population: 1, agentId: "evolve-eval" }, testRuns: null,
      variants: [{ ...variant, id: "baseline", parent: null, outcome: "baseline", patchDigest: null }, variant, { ...variant, id: "g1c2", safetyPassed: false, excluded: "safety-failed", selectPassRate: null }],
      journal: { sessionId: "evolve-made", lastStageEventHash: null } });
    await amc("evolve", "show", "made");
    const text = out.join("\n");
    expect(text).toContain("verdict: IMPROVED");
    expect(text).toContain("6 differ (6 better, 0 worse, 0 the same)");
    expect(text).toContain("change 100.0 points");
    expect(text).toContain("set aside: safety-failed");
    expect(text).toContain("  | New line \\u001b[31mred");
    out = [];
    writeFileSync(join(ws, "base.txt"), "Keep.\nOld line");
    await amc("evolve", "show", "made", "--baseline-file", join(ws, "base.txt"));
    expect(out.join("\n")).toContain("  - Old line");
    expect(out.join("\n")).toContain("  + New line \\u001b[31mred");
  });
});
