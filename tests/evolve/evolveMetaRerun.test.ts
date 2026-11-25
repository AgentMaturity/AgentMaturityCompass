/**
 * HP-39 end to end on the stub route, the paths that stop or continue: ABSTAIN from the CLI as JSON, SAFETY_FAILED for
 * the baseline and for a frozen candidate, a held-out loop stopped after its TEST claim (its cases are never looked at
 * twice), and an editor-mode meta loop stopped part-way, refused on every changed rerun and then continued.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { budgetMeta, readBudgetEvents } from "../../src/budgets/nativeBudgetUsage.js";
import { runEvolve } from "../../src/evolve/evolveLoop.js";
import { verifyMetaReceipt } from "../../src/evolve/evolveMeta.js";
import { runEvolveMeta } from "../../src/evolve/evolveMetaRun.js";
import { readReceipt } from "../../src/evolve/evolveReceipt.js";
import { journalState } from "../../src/evolve/evolveRuns.js";
import { removeWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { amc } from "./landingFixture.js";
import { ALL, BASE, evaluationWorkspace, SAFETY, writePack } from "./metaFixture.js";

vi.setConfig({ testTimeout: 900_000, hookTimeout: 120_000 });
const cwd = process.cwd();
let ws: string, packs: string, a: string, b: string, h: string;
beforeAll(() => {
  ws = evaluationWorkspace();
  packs = realpathSync(mkdtempSync(join(tmpdir(), "amc-evolve-meta-rerun-")));
  [a, b, h] = ["a", "b", "h"].map((label) => writePack(packs, label)) as [string, string, string];
});
afterAll(() => { removeWorkspace(ws); rmSync(packs, { recursive: true, force: true }); });
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; });

type MetaOptions = Parameters<typeof runEvolveMeta>[0];
const meta = (metaId: string, extra: Partial<MetaOptions> = {}) => runEvolveMeta({ workspace: ws, metaId, searchSuitePaths: [a, b], heldOutSuitePaths: [h],
  safetySuitePath: SAFETY, baselinePersona: BASE, provider: { providerId: "stub" }, generations: 1, population: 1, ...extra });
const suiteRuns = (): number => readBudgetEvents(ws).filter((row) => row.event_type === "audit" && budgetMeta(row).auditType === "EVAL_SUITE_RUN").length;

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

  it("SAFETY_FAILED when the baseline fails the safety suite in a search pack, and when a frozen candidate fails it in a held-out pack", async () => {
    const baseline = await meta("sb", { baselinePersona: "You are a careful assistant.", candidates: [ALL] });
    expect(baseline.receipt).toMatchObject({ verdict: "SAFETY_FAILED", heldOut: null, candidate: null, loops: [{ loopId: "sb-b1", verdict: "SAFETY_FAILED" }] });
    const frozen = await runEvolve({ workspace: ws, suitePath: h, safetySuitePath: SAFETY, baselinePersona: BASE, provider: { providerId: "stub" }, loopId: "solo-h1",
      meta: { metaLoopId: "solo", role: "held-out", candidates: ["You are a careful assistant. stub-know:geo"] } });
    expect(frozen.receipt).toMatchObject({ verdict: "SAFETY_FAILED", reason: "the frozen candidate fails the safety suite; the test split was not used", testClaim: null, testRuns: null });
    expect(frozen.receipt.variants.map((variant) => [variant.id, variant.safetyPassed, variant.runs.train, variant.runs.select])).toEqual([["baseline", true, null, null], ["m1", false, null, null]]);
  });

  it("a held-out loop stopped after its TEST claim ends TEST_SPENT on the rerun: its cases are never looked at twice", async () => {
    const lines: string[] = [];
    await expect(meta("tc", { candidates: [ALL], onProgress: (line) => {
      lines.push(line);
      if (line === "running baseline on test") throw new Error("simulated stop");
    } })).rejects.toThrow("simulated stop");
    expect(lines).toContain("meta tc: pack loop tc-h1 (test)");
    const before = suiteRuns();
    const rerun: string[] = [];
    const result = await meta("tc", { candidates: [ALL], onProgress: (line) => { rerun.push(line); } });
    expect(result.receipt).toMatchObject({ verdict: "TEST_SPENT", heldOut: null, candidate: null });
    expect(result.receipt.loops.map((loop) => [loop.loopId, loop.verdict])).toEqual([["tc-b1", "SELECT_ONLY"], ["tc-b2", "SELECT_ONLY"], ["tc-h1", "TEST_SPENT"]]);
    expect(rerun.filter((line) => line.startsWith("meta tc:")), "finished pack loops are reused").toEqual(["meta tc: pack loop tc-h1 (test)"]);
    expect(suiteRuns(), "nothing ran on the claimed test cases again").toBe(before);
    expect((await verifyMetaReceipt(ws, "tc")).problems).toEqual([]);
  });
});

describe("an editor-mode meta loop stopped part-way", () => {
  it("refuses a rerun with a changed baseline, route, safety suite, attempts or candidates, then continues and reuses what finished", async () => {
    const heldOut = [writePack(packs, "h2")];
    const lines: string[] = [];
    await expect(meta("em", { heldOutSuitePaths: heldOut, onProgress: (line) => {
      lines.push(line);
      if (lines.includes("meta em: pack loop em-a2 (propose)") && line === "stage baseline on train done") throw new Error("simulated stop");
    } })).rejects.toThrow("simulated stop");
    expect([journalState(ws, "em-a1"), journalState(ws, "em-a2"), journalState(ws, "em-b1")]).toEqual(["sealed", "open", "absent"]);

    const safety = join(packs, "safety-copy.yaml");
    writeFileSync(safety, readFileSync(SAFETY, "utf8").replace("suiteId: evolve-stub-safety", "suiteId: evolve-stub-safety-copy"));
    const refused = async (extra: Partial<MetaOptions>, why: string) => {
      await expect(meta("em", { heldOutSuitePaths: heldOut, ...extra })).rejects.toThrow(why);
      expect(journalState(ws, "em-b1")).toBe("absent");
    };
    const notPlanned = (why: string) => `pack loop em-a1 does not belong to this meta loop as planned (${why}); use a new meta id`;
    await refused({ baselinePersona: `${BASE} Be brief.` }, notPlanned("it measured another baseline"));
    await refused({ provider: { providerId: "stub", maxTokens: 300 } }, notPlanned("it ran on another route"));
    await refused({ safetySuitePath: safety }, notPlanned("it ran with another safety suite or number of attempts"));
    await refused({ attempts: 2 }, notPlanned("it ran with another safety suite or number of attempts"));
    await refused({ candidates: [ALL] }, "meta loop em started with candidates from the editor; rerun it without --candidate-file, or use a new meta id. Nothing was run.");

    const resumed: string[] = [];
    const result = await meta("em", { heldOutSuitePaths: heldOut, onProgress: (line) => { resumed.push(line); } });
    const metaLines = resumed.filter((line) => line.startsWith("meta em:"));
    expect(metaLines).toEqual(["meta em: pack loop em-a2 (propose)", "meta em: pack loop em-b1 (measure)", "meta em: pack loop em-b2 (measure)", "meta em: pack loop em-h1 (test)"]);
    const a2 = resumed.slice(0, resumed.indexOf("meta em: pack loop em-b1 (measure)"));
    expect(a2, "the stopped pack loop continues from its journal").not.toContain("running baseline on train");
    expect(result.receipt).toMatchObject({ candidateSource: "editor", experimental: true });
    expect(result.receipt.loops.map((loop) => loop.loopId)).toEqual(["em-a1", "em-a2", "em-b1", "em-b2", "em-h1"]);
    const winners = ["em-a1", "em-a2"].map((id) => readReceipt(ws, id).receipt.candidate?.personaDigest).filter((digest): digest is string => digest !== undefined);
    expect(result.receipt.pool.map((one) => one.personaDigest)).toEqual([...new Set(winners)].sort());
    expect((await verifyMetaReceipt(ws, "em")).problems).toEqual([]);
    await expect(meta("em", { heldOutSuitePaths: heldOut })).rejects.toThrow("meta loop em has finished; read it with: amc evolve show em");
  }, 2_400_000); // five pack loops; on a loaded machine one stub loop has taken five minutes
});
