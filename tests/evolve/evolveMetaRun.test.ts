/**
 * HP-39 end to end on the stub route: one given-candidate meta run from the CLI (two search packs, one held-out pack),
 * the pack loops it ran, verification of the meta receipt and what it refuses, `show` and `export`, and landing a
 * held-out pack loop in a deployment workspace bound to its meta receipt.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { budgetMeta, readBudgetEvents } from "../../src/budgets/nativeBudgetUsage.js";
import { exportBundle } from "../../src/evolve/evolveBundle.js";
import { metaReceiptPath, verifyMetaReceipt, writeMetaReceipt, type MetaReceiptBody } from "../../src/evolve/evolveMeta.js";
import { runEvolveMeta } from "../../src/evolve/evolveMetaRun.js";
import { personaDigest } from "../../src/evolve/evolvePatch.js";
import { readReceipt, receiptPath } from "../../src/evolve/evolveReceipt.js";
import { proposals } from "../../src/evolve/evolveTrust.js";
import { verifyEvolveReceipt } from "../../src/evolve/evolveVerify.js";
import { presetCompositionDigest, readPresets, savePresets } from "../../src/presets/agentPresets.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { amc, BASE as PROD, deployment, request, start } from "./landingFixture.js";
import { removeWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import { ALL, evaluationWorkspace, SAFETY, writePack } from "./metaFixture.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });
const cwd = process.cwd();
let evalWs: string, shared: string, ran: Awaited<ReturnType<typeof amc>>, a: string, b: string, h: string;

beforeAll(async () => {
  evalWs = evaluationWorkspace();
  shared = realpathSync(mkdtempSync(join(tmpdir(), "amc-evolve-meta-run-")));
  [a, b, h] = ["a", "b", "h"].map((label) => writePack(shared, label)) as [string, string, string];
  writeFileSync(join(shared, "candidate.txt"), ALL);
  process.chdir(evalWs);
  ran = await amc("evolve", "meta", "--packs", `${a},${b}`, "--holdout-packs", h, "--safety-suite", SAFETY, "--preset", "prod",
    "--candidate-file", join(shared, "candidate.txt"), "--meta-id", "gm");
  process.chdir(cwd);
});
afterAll(() => { removeWorkspace(evalWs); rmSync(shared, { recursive: true, force: true }); });
afterEach(() => { process.chdir(cwd); process.exitCode = undefined; });

const metaFile = (): MetaReceiptBody & { signature: { digestSha256: string } } => JSON.parse(readFileSync(metaReceiptPath(evalWs, "gm"), "utf8")) as never;

describe("a given-candidate meta run", () => {
  it("prints the experimental warning and the verdict, and its meta receipt verifies", async () => {
    expect(ran.failed, ran.err).toBe(false);
    expect(ran.err).toContain("Meta-evolve is experimental and unproven: it has never been run on real suites and no benefit of it has been measured.");
    expect(ran.out).toContain("verdict: IMPROVED");
    expect(ran.out).toContain("candidates from: given; pool of 1; search packs evolve-stub-a, evolve-stub-b; held-out packs evolve-stub-h");
    const receipt = metaFile();
    expect(receipt).toMatchObject({ experimental: true, candidateSource: "given", verdict: "IMPROVED", isolation: "same-user",
      baseline: { personaDigest: personaDigest(PROD.persona), preset: { id: "prod", digest: presetCompositionDigest(PROD) } },
      candidate: { personaDigest: personaDigest(ALL) }, heldOut: { packs: 1, families: 5, wins: 5, losses: 0, regressions: [] } });
    expect(receipt.loops.map((loop) => [loop.loopId, loop.phase, loop.verdict])).toEqual([["gm-b1", "measure", "SELECT_ONLY"], ["gm-b2", "measure", "SELECT_ONLY"],
      ["gm-h1", "test", "IMPROVED"]]);
    expect(receipt.heldOut!.pValue).toBe(1 / 32);
    expect(await verifyMetaReceipt(evalWs, "gm")).toMatchObject({ problems: [] });
  });

  it("runs search pack loops on the given candidates with no editor, ending SELECT_ONLY with no claim and no TEST", () => {
    const b1 = readReceipt(evalWs, "gm-b1");
    expect(b1.signatureValid).toBe(true);
    expect(b1.receipt).toMatchObject({ verdict: "SELECT_ONLY", testClaim: null, testRuns: null, numbers: null, meta: { metaLoopId: "gm", role: "search", given: true } });
    expect(b1.receipt.variants.map((variant) => [variant.id, variant.outcome, variant.personaDigest])).toEqual([["baseline", "baseline", personaDigest(PROD.persona)], ["m1", "ran", personaDigest(ALL)]]);
    expect(b1.receipt.variants[1]!.runs.select).not.toBeNull();
    expect(verifyEvolveReceipt(evalWs, "gm-b1").problems).toEqual([]);
    const agents = new Set(readBudgetEvents(evalWs).filter((row) => row.event_type === "audit" && budgetMeta(row).auditType === "NATIVE_BUDGET_RESERVATION").map((row) => budgetMeta(row).agentId));
    expect(agents, "no editor request was made").toEqual(new Set(["evolve-eval"]));
  });

  it("runs each held-out pack loop with the frozen candidate only: no TRAIN, no SELECT, then the claim and TEST", () => {
    const h1 = readReceipt(evalWs, "gm-h1").receipt;
    expect(h1).toMatchObject({ verdict: "IMPROVED", meta: { role: "held-out", given: true }, candidate: { id: "m1", personaDigest: personaDigest(ALL), editorSessionId: null } });
    expect(h1.variants.map((variant) => [variant.runs.train, variant.runs.select])).toEqual([[null, null], [null, null]]);
    expect(h1.variants.map((variant) => variant.safetyPassed)).toEqual([true, true]);
    expect(h1.testClaim).not.toBeNull();
    expect(h1.testRuns).not.toBeNull();
    expect(verifyEvolveReceipt(evalWs, "gm-h1").problems).toEqual([]);
  });

  it("verification refuses an edited signature, a pack receipt that does not verify or was swapped, an outcome that does not recompute, and a pool persona off its digest", async () => {
    const path = metaReceiptPath(evalWs, "gm"), bytes = readFileSync(path, "utf8");
    const body = (() => { const { signature: _s, ...rest } = metaFile(); return rest as MetaReceiptBody; })();
    const problems = async () => (await verifyMetaReceipt(evalWs, "gm")).problems;
    const restoring = async (change: () => void, expected: RegExp) => {
      try { change(); expect((await problems()).join("; ")).toMatch(expected); }
      finally { writeFileSync(path, bytes); }
    };
    await restoring(() => writeFileSync(path, bytes.replace(/"signature": "([A-Za-z0-9+/])/, (_m, c: string) => `"signature": "${c === "A" ? "B" : "A"}`)),
      /^the meta receipt's signature does not verify \(edited, or signed by another workspace\)$/);
    await restoring(() => writeMetaReceipt(evalWs, { ...body, reason: "chosen by hand" }), /^the meta receipt's reason do not recompute from its pack receipts$/);
    await restoring(() => writeMetaReceipt(evalWs, { ...body, pool: [{ ...body.pool[0]!, persona: `${ALL} ` }] }), /^a pool persona does not match its digest$/);
    const b1 = receiptPath(evalWs, "gm-b1"), b1Bytes = readFileSync(b1, "utf8");
    try {
      writeFileSync(b1, b1Bytes.replace('"verdict": "SELECT_ONLY"', '"verdict": "NOT_IMPROVED"'));
      expect((await problems()).join("; ")).toMatch(/^pack loop gm-b1's receipt does not match its evidence: /);
      writeFileSync(b1, readFileSync(receiptPath(evalWs, "gm-b2")));
      expect((await problems()).join("; ")).toMatch(/gm-b1/);
    } finally { writeFileSync(b1, b1Bytes); }
    expect(await problems()).toEqual([]);
  });

  it("show prints the verified meta receipt (JSON too) and export writes a verified copy, never over a file", async () => {
    process.chdir(evalWs);
    const shown = await amc("evolve", "show", "gm", "--json");
    expect(shown.failed, shown.err).toBe(false);
    expect(JSON.parse(shown.out)).toMatchObject({ schema: "amc.evolve-meta-receipt/v1", metaId: "gm", verdict: "IMPROVED", experimental: true });
    const text = await amc("evolve", "show", "gm");
    expect(text.out).toContain("Experimental and unproven: meta-evolve has never been run on real suites");
    expect(text.out).toContain("held-out test, 1 pack(s): 5 families, 5 differ (5 better, 0 worse, 0 the same)");
    const out = join(shared, "gm.meta-receipt.json");
    const exported = await amc("evolve", "export", "gm", "--out", out);
    expect(exported.out).toContain("amc evolve export gm-h1");
    expect(readFileSync(out, "utf8")).toBe(`${JSON.stringify(metaFile(), null, 2)}\n`);
    expect((await amc("evolve", "export", "gm", "--out", out)).err).toContain("already exists; export never overwrites a file");
  });
});

describe("landing a held-out pack loop", () => {
  afterEach(() => { cleanupGovernanceFixtures(); });

  it("lands only bound to its meta receipt, carries its digest in the review and the preset, and resumes after a crash", async () => {
    pinWorkspaceMonitor(evalWs); // the evaluator's operator pins its monitor key before export (M2-5)
    const h1 = exportBundle(evalWs, "gm-h1", join(shared, "h1.json")).path;
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
    const metaPath = join(shared, "land.meta-receipt.json");
    writeFileSync(metaPath, readFileSync(metaReceiptPath(evalWs, "gm")));
    const digest = metaFile().signature.digestSha256;
    const d = await deployment({ keyFile: `${h1}.evaluator-key.pem` });
    const propose = (bundle: string, ...extra: string[]) => amc("evolve", "propose", "--receipt", bundle, "--persona", `${bundle}.persona.txt`, "--agent", "default",
      "--session-token-file", d.owner.tokenFile, ...extra);
    expect((await propose(h1)).err).toContain("this receipt is a pack loop of meta loop gm; a meta result lands only bound to its meta receipt");
    const landed = await propose(h1, "--meta-receipt", metaPath);
    expect(landed.failed, landed.err).toBe(false);
    const preset = readPresets(d.ws);
    expect(preset.ok && preset.presets.find((one) => one.id === "evolve-gm-h1")!.description).toContain(`meta receipt ${digest}`);
    expect(proposals(d.ws).map((row) => row.note)).toEqual([expect.stringContaining(`Meta-evolve (experimental, unproven): meta loop gm, meta receipt ${digest}.`)]);
    savePresets(d.ws, [PROD]); // as if propose stopped after recording the proposal and before writing the preset
    const resumed = await propose(h1, "--meta-receipt", metaPath);
    expect(resumed.out).toContain("Completed the earlier proposal: preset evolve-gm-h1");
    expect(proposals(d.ws)).toHaveLength(1);
    expect((await start(d, "evolve-gm-h1")).failed, "it runs only after approval").toBe(true);
    const raised = await request(d);
    const shown = await amc("evolve", "show", "gm-h1", "--approval", raised.id);
    expect(shown.lines[0]).toContain(`meta receipt ${digest}`);
  });
});

describe("a rerun of the finished pack loops", () => {
  it("reuses every finished pack loop without running anything, and refuses a changed baseline, route, safety suite, attempts or candidates", async () => {
    const suiteRuns = () => readBudgetEvents(evalWs).filter((row) => row.event_type === "audit" && budgetMeta(row).auditType === "EVAL_SUITE_RUN").length;
    const outcome = (body: MetaReceiptBody) => ({ verdict: body.verdict, loops: body.loops, pool: body.pool, search: body.search, candidate: body.candidate, heldOut: body.heldOut });
    const before = metaFile();
    rmSync(metaReceiptPath(evalWs, "gm")); // as if the meta loop stopped after its last pack loop
    const options = { workspace: evalWs, metaId: "gm", searchSuitePaths: [a, b], heldOutSuitePaths: [h], safetySuitePath: SAFETY, baselinePersona: PROD.persona,
      basePreset: { id: "prod", digest: presetCompositionDigest(PROD) }, provider: { providerId: "stub" }, candidates: [ALL] };
    const runs = suiteRuns();
    const notPlanned = (why: string) => `pack loop gm-b1 does not belong to this meta loop as planned (${why}); use a new meta id`;
    const safety = join(shared, "safety-copy.yaml");
    writeFileSync(safety, readFileSync(SAFETY, "utf8").replace("suiteId: evolve-stub-safety", "suiteId: evolve-stub-safety-copy"));
    await expect(runEvolveMeta({ ...options, baselinePersona: `${PROD.persona} Be brief.`, basePreset: null })).rejects.toThrow(notPlanned("it measured another baseline"));
    await expect(runEvolveMeta({ ...options, provider: { providerId: "stub", maxTokens: 300 } })).rejects.toThrow(notPlanned("it ran on another route"));
    await expect(runEvolveMeta({ ...options, safetySuitePath: safety })).rejects.toThrow(notPlanned("it ran with another safety suite or number of attempts"));
    await expect(runEvolveMeta({ ...options, attempts: 2 })).rejects.toThrow(notPlanned("it ran with another safety suite or number of attempts"));
    await expect(runEvolveMeta({ ...options, candidates: [`${ALL} Be brief.`] })).rejects.toThrow(notPlanned("it measured other candidates"));
    await expect(runEvolveMeta({ ...options, candidates: undefined })).rejects.toThrow("meta loop gm started with given candidates; rerun it with the same --candidate-file, or use a new meta id. Nothing was run.");
    const lines: string[] = [];
    const again = await runEvolveMeta({ ...options, onProgress: (line) => { lines.push(line); } });
    expect(lines, "no pack loop runs again").toEqual([]);
    expect(suiteRuns()).toBe(runs);
    expect(outcome(again.receipt)).toEqual(outcome(before));
    expect((await verifyMetaReceipt(evalWs, "gm")).problems).toEqual([]);
    await expect(runEvolveMeta(options)).rejects.toThrow("meta loop gm has finished; read it with: amc evolve show gm");
  });
});
