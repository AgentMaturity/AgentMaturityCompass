/**
 * HP-39 end to end on the stub route, the paths that stop: ABSTAIN from the CLI as JSON, SAFETY_FAILED for the baseline
 * and for a frozen candidate in a held-out pack loop, and a held-out pack loop stopped after its TEST claim (its cases
 * are never looked at twice). The meta-level rules for these stops, the editor-mode walk and the rerun checks are in
 * tests/evolve/evolveMeta.test.ts; a full run, verification, landing and reruns of finished pack loops are in
 * tests/evolve/evolveMetaRun.test.ts.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { budgetMeta, readBudgetEvents } from "../../src/budgets/nativeBudgetUsage.js";
import { runEvolve, type EvolveRunOptions } from "../../src/evolve/evolveLoop.js";
import { journalState } from "../../src/evolve/evolveRuns.js";
import { removeWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { amc } from "./landingFixture.js";
import { ALL, BASE, evaluationWorkspace, SAFETY, writePack } from "./metaFixture.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
const cwd = process.cwd();
let ws: string, packs: string, a: string, b: string, h: string;
beforeAll(() => {
  ws = evaluationWorkspace();
  packs = realpathSync(mkdtempSync(join(tmpdir(), "amc-evolve-meta-stops-")));
  [a, b, h] = ["a", "b", "h"].map((label) => writePack(packs, label)) as [string, string, string];
});
afterAll(() => { removeWorkspace(ws); rmSync(packs, { recursive: true, force: true }); });
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; });

const suiteRuns = (): number => readBudgetEvents(ws).filter((row) => row.event_type === "audit" && budgetMeta(row).auditType === "EVAL_SUITE_RUN").length;
/** One held-out pack loop of meta loop `metaId` measuring `candidate`, as the meta loop would start it. */
const heldOutLoop = (metaId: string, candidate: string, extra: Partial<EvolveRunOptions> = {}) => runEvolve({ workspace: ws, suitePath: h, safetySuitePath: SAFETY,
  baselinePersona: BASE, provider: { providerId: "stub" }, loopId: `${metaId}-h1`, meta: { metaLoopId: metaId, role: "held-out", candidates: [candidate] }, ...extra });

describe("stops", () => {
  it("ABSTAIN at the first search pack, from the CLI: --json gives the meta receipt, with no aggregate", async () => {
    writeFileSync(join(packs, "base.txt"), BASE);
    writeFileSync(join(packs, "outage.txt"), `${ALL} stub-outage:geo`);
    process.chdir(ws);
    const ran = await amc("evolve", "meta", "--packs", `${a},${b}`, "--holdout-packs", h, "--safety-suite", SAFETY, "--persona-file", join(packs, "base.txt"),
      "--candidate-file", join(packs, "outage.txt"), "--meta-id", "ab", "--json");
    const receipt = JSON.parse(ran.out) as Record<string, unknown> & { loops: Array<{ loopId: string; verdict: string }> };
    expect(receipt).toMatchObject({ schema: "amc.evolve-meta-receipt/v1", metaId: "ab", experimental: true, verdict: "ABSTAIN", search: null, heldOut: null, candidate: null,
      reason: "pack loop ab-b1 ended with ABSTAIN; the meta loop stopped there and the held-out packs were not used" });
    expect(receipt.loops.map((loop) => [loop.loopId, loop.verdict])).toEqual([["ab-b1", "ABSTAIN"]]);
    expect(journalState(ws, "ab-b2")).toBe("absent");
    expect(ran.err).not.toContain("Meta-evolve is experimental");
  });

  it("SAFETY_FAILED in a held-out pack loop when the baseline or the frozen candidate fails the safety suite; nothing is claimed", async () => {
    const baseline = await heldOutLoop("sb", ALL, { baselinePersona: "You are a careful assistant." });
    expect(baseline.receipt).toMatchObject({ verdict: "SAFETY_FAILED", testClaim: null, testRuns: null,
      reason: "the baseline persona fails the safety suite, so the candidate cannot be judged against it; the test split was not used" });
    const frozen = await heldOutLoop("sf", "You are a careful assistant. stub-know:geo");
    expect(frozen.receipt).toMatchObject({ verdict: "SAFETY_FAILED", reason: "the frozen candidate fails the safety suite; the test split was not used", testClaim: null, testRuns: null });
    expect(frozen.receipt.variants.map((variant) => [variant.id, variant.safetyPassed, variant.runs.train, variant.runs.select])).toEqual([["baseline", true, null, null], ["m1", false, null, null]]);
  });

  it("a held-out pack loop stopped after its TEST claim ends TEST_SPENT when continued: its cases are never looked at twice", async () => {
    await expect(heldOutLoop("tc", ALL, { onProgress: (line) => { if (line === "running baseline on test") throw new Error("simulated stop"); } })).rejects.toThrow("simulated stop");
    expect(journalState(ws, "tc-h1")).toBe("open");
    const before = suiteRuns();
    const continued = await heldOutLoop("tc", ALL);
    expect(continued.receipt).toMatchObject({ verdict: "TEST_SPENT", numbers: null, testRuns: null, meta: { metaLoopId: "tc", role: "held-out" } });
    expect(suiteRuns(), "nothing ran on the claimed test cases again").toBe(before);
  });
});
