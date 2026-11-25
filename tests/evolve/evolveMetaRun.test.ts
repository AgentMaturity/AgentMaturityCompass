/**
 * HP-39 end to end on the stub route: one given-candidate meta run from the CLI (two search packs, two held-out packs),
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
import { personaDigest } from "../../src/evolve/evolvePatch.js";
import { readReceipt, receiptPath } from "../../src/evolve/evolveReceipt.js";
import { proposals } from "../../src/evolve/evolveTrust.js";
import { verifyEvolveReceipt } from "../../src/evolve/evolveVerify.js";
import { presetCompositionDigest, readPresets, savePresets } from "../../src/presets/agentPresets.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { amc, BASE as PROD, deployment, request, start } from "./landingFixture.js";
import { removeWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { ALL, evaluationWorkspace, SAFETY, writePack } from "./metaFixture.js";

vi.setConfig({ testTimeout: 600_000, hookTimeout: 900_000 });
const cwd = process.cwd();
let evalWs: string, shared: string, ran: Awaited<ReturnType<typeof amc>>;

beforeAll(async () => {
  evalWs = evaluationWorkspace();
  shared = realpathSync(mkdtempSync(join(tmpdir(), "amc-evolve-meta-run-")));
  const [a, b, h, i] = ["a", "b", "h", "i"].map((label) => writePack(shared, label));
  writeFileSync(join(shared, "candidate.txt"), ALL);
  process.chdir(evalWs);
  ran = await amc("evolve", "meta", "--packs", `${a},${b}`, "--holdout-packs", `${h},${i}`, "--safety-suite", SAFETY, "--preset", "prod",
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
    expect(ran.out).toContain("candidates from: given; pool of 1; search packs evolve-stub-a, evolve-stub-b; held-out packs evolve-stub-h, evolve-stub-i");
    const receipt = metaFile();
    expect(receipt).toMatchObject({ experimental: true, candidateSource: "given", verdict: "IMPROVED", isolation: "same-user",
      baseline: { personaDigest: personaDigest(PROD.persona), preset: { id: "prod", digest: presetCompositionDigest(PROD) } },
      candidate: { personaDigest: personaDigest(ALL) }, heldOut: { packs: 2, losses: 0, regressions: [] } });
    expect(receipt.loops.map((loop) => [loop.loopId, loop.phase, loop.verdict])).toEqual([["gm-b1", "measure", "SELECT_ONLY"], ["gm-b2", "measure", "SELECT_ONLY"],
      ["gm-h1", "test", "IMPROVED"], ["gm-h2", "test", "IMPROVED"]]);
    expect(receipt.heldOut!.pValue).toBeLessThanOrEqual(0.05);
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
    expect(text.out).toMatch(/held-out test, 2 pack\(s\): \d+ families, \d+ differ/);
    const out = join(shared, "gm.meta-receipt.json");
    const exported = await amc("evolve", "export", "gm", "--out", out);
    expect(exported.out).toContain("amc evolve export gm-h1");
    expect(readFileSync(out, "utf8")).toBe(`${JSON.stringify(metaFile(), null, 2)}\n`);
    expect((await amc("evolve", "export", "gm", "--out", out)).err).toContain("already exists; export never overwrites a file");
  });
});

describe("landing a held-out pack loop", () => {
  afterEach(() => { cleanupGovernanceFixtures(); });

  it("lands only bound to its meta receipt, carries its digest in the review and the preset, resumes after a crash, and lands once per agent", async () => {
    const h1 = exportBundle(evalWs, "gm-h1", join(shared, "h1.json")).path;
    const h2 = exportBundle(evalWs, "gm-h2", join(shared, "h2.json")).path;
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
    expect((await propose(h2, "--meta-receipt", metaPath)).err).toContain(`meta receipt ${digest.slice(0, 12)} was already proposed here for agent default; a meta result lands once per agent`);
    expect((await start(d, "evolve-gm-h1")).failed, "it runs only after approval").toBe(true);
    const raised = await request(d);
    const shown = await amc("evolve", "show", "gm-h1", "--approval", raised.id);
    expect(shown.lines[0]).toContain(`meta receipt ${digest}`);
  });
});
