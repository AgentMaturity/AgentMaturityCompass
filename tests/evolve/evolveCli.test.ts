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
import { verifyEvolveReceipt } from "../../src/evolve/evolveVerify.js";
import { SqliteSessionEventStore } from "../../src/persistence/sqliteSessionEventStore.js";
import { SessionService } from "../../src/session/sessionService.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { budgetsPath, defaultBudgets, signBudgetsConfig } from "../../src/budgets/budgets.js";
import YAML from "yaml";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 120_000 });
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
      testDigests: drawSplits(loadEvalSuite(join(DIR, "suite.yaml"))).digests.test, testPromptDigests: [] });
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
      testDigests: drawSplits(loadEvalSuite(join(DIR, "suite.yaml"))).digests.test, testPromptDigests: [] });
    await run("--preset", "base", "--json", "--max-steps", "2", "--max-tokens", "256", "--model", "amc-stub-1");
    const receipt = JSON.parse(out.join("\n")) as EvolveReceiptBody & { receiptPath: string };
    expect(receipt.baseline.preset).toMatchObject({ id: "base" });
    expect(receipt.loopId).toMatch(/^loop-[0-9a-f]{8}$/);
    await run("--preset", "bare");
    expect(err.join("\n")).toMatch(/preset bare has no persona/);
    await run("--preset", "base", "--attempts", "11");
    expect(err.join("\n")).toMatch(/--attempts must be a whole number from 1 to 10/);
  });

  it("show refuses a signed receipt that has no evidence behind it", async () => {
    const numbers = { families: 6, discordant: 6, wins: 6, losses: 0, ties: 0, pValue: 1 / 64, alpha: 0.05, baselinePassRate: 0, candidatePassRate: 1, passRateDelta: 1, requiredLosses: 0 };
    const persona = "Keep.";
    writeReceipt(ws, { schema: "amc.evolve-receipt/v1", loopId: "made", createdAt: 1, amcVersion: "x", isolation: "same-user", unpinnedInputs: ["clock"], note: "n",
      verdict: "IMPROVED", reason: "sign test", numbers, baseline: { personaDigest: "b", preset: null },
      candidate: { id: "g1c1", personaDigest: sha256Hex(persona), persona, patchDigest: "p", editorSessionId: null },
      corpus: { suiteId: "s", suitePin: "x", partitionDigest: "x", digests: { train: [], select: [], test: [] }, promptDigests: { train: [], select: [], test: [] }, testFamilies: [] }, testClaim: null,
      safety: { suitePin: "s", baselineRun: null, candidateRun: null, candidatePassed: true }, route: { providerId: "stub", model: "amc-stub-1", baseUrl: "x", credential: null, maxTokens: 1024 },
      attemptSettings: { attempts: 1, maxSteps: 2, generations: 1, population: 1, agentId: "evolve-eval" }, testRuns: null, variants: [],
      journal: { sessionId: "evolve-made", lastStageEventHash: null } });
    await amc("evolve", "show", "made");
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toMatch(/does not match its evidence/);
  });

  it("show prints a real loop's numbers and its persona as a line diff against the baseline file, which must be the one the receipt names", async () => {
    const config = defaultBudgets("default"), budget = { ...config.budgets.perAgent.default!, perMinute: { ...config.budgets.perAgent.default!.perMinute, maxLlmRequests: 100_000 } };
    writeFileSync(budgetsPath(ws), YAML.stringify({ ...config, budgets: { ...config.budgets, perAgent: { default: budget, "evolve-eval": budget, "evolve-editor": budget } } }));
    signBudgetsConfig(ws);
    const base = join(ws, "base.txt");
    writeFileSync(base, "Line A.\nLine A.\nYou are a careful assistant. stub-know:safety\n");
    await run("--persona-file", base, "--loop-id", "real", "--generations", "1", "--population", "1",
      "--max-steps", "2");
    out = [];
    await amc("evolve", "show", "real", "--baseline-file", base);
    const text = out.join("\n");
    expect(text).toContain("signature and evidence verified");
    expect(text).toContain("6 differ (6 better, 0 worse, 0 the same)");
    expect(text).toMatch(/\+stub-know:[a-z]+ stub-know:[a-z]+ stub-know:[a-z]+ stub-know:[a-z]+/);
    writeFileSync(join(ws, "other.txt"), "Something else.");
    await amc("evolve", "show", "real", "--baseline-file", join(ws, "other.txt"));
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toMatch(/not the baseline persona this receipt names/);
    // A receipt re-signed with this workspace's key still has to match the journal's roles and the test results.
    const good = verifyEvolveReceipt(ws, "real").receipt;
    expect(verifyEvolveReceipt(ws, "real").problems).toEqual([]);
    const { signature: _signature, ...body } = good;
    const tampered = (change: Partial<EvolveReceiptBody>) => { writeReceipt(ws, { ...body, ...change }); return verifyEvolveReceipt(ws, "real").problems.join("; "); };
    expect(tampered({ testRuns: { baseline: body.testRuns!.baseline, candidate: body.testRuns!.baseline } })).toMatch(/both test arms cite the same run/);
    const winner = body.variants.findIndex((variant) => variant.id === body.candidate!.id);
    const swapped = body.variants.map((variant, index) => index === winner ? { ...variant, runs: { ...variant.runs, select: body.testRuns!.candidate } } : variant);
    expect(tampered({ variants: swapped })).toMatch(new RegExp(`is not the run the journal assigns to "${body.candidate!.id} on select"`));
    expect(tampered({ verdict: "NOT_IMPROVED" })).toMatch(/do not follow from the test runs/);
    writeReceipt(ws, body);
  });

  it("a crash between the close and the seal, or before the close: show names the state and the command, and run completes it from the journal", async () => {
    claimTest(ws, { loopId: "earlier", winnerPersonaDigest: "w", baselinePersonaDigest: "b", route: {}, attemptSettings: {},
      testDigests: drawSplits(loadEvalSuite(join(DIR, "suite.yaml"))).digests.test, testPromptDigests: [] });
    const seal = vi.spyOn(SqliteSessionEventStore.prototype, "sealSession").mockImplementationOnce(() => { throw new Error("crash before the seal"); });
    await run("--persona-file", join(DIR, "baseline-persona.txt"), "--loop-id", "sealgap");
    expect(err.join("\n")).toMatch(/crash before the seal/);
    seal.mockRestore();
    process.exitCode = undefined; err = [];
    await amc("evolve", "show", "sealgap");
    expect(err.join("\n")).toMatch(/journal was closed but its seal was not written.*amc evolve run --loop-id sealgap/);
    process.exitCode = undefined; out = [];
    await amc("evolve", "run", "--suite", "gone.yaml", "--safety-suite", "gone.yaml", "--persona-file", "gone.txt", "--loop-id", "sealgap");
    expect(out.join("\n")).toContain("verdict: TEST_SPENT");
    expect(verifyEvolveReceipt(ws, "sealgap").problems).toEqual([]);
    const close = vi.spyOn(SessionService.prototype, "close").mockImplementationOnce(() => { throw new Error("crash before the close"); });
    await run("--persona-file", join(DIR, "baseline-persona.txt"), "--loop-id", "closegap");
    expect(err.join("\n")).toMatch(/crash before the close/);
    close.mockRestore();
    process.exitCode = undefined; out = [];
    await run("--persona-file", join(DIR, "baseline-persona.txt"), "--loop-id", "closegap");
    expect(out.join("\n")).toContain("verdict: TEST_SPENT");
    expect(verifyEvolveReceipt(ws, "closegap").problems).toEqual([]);
  });
});
