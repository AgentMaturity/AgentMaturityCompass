/**
 * HP-39 meta-evolve rules without running a loop: the walk over pack receipts (selection, stops, what each pack loop
 * must be), the held-out verdict, the pack-loop checks (`checkMeta`), the meta preflight, and the landing binding.
 * End-to-end stub runs are in tests/evolve/evolveMetaRun.test.ts.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { checkEvolveInputs, type EvolveRunOptions } from "../../src/evolve/evolveLoop.js";
import { heldOutAggregate, heldOutVerdict, metaBody, metaReceiptPath, verifyMetaReceipt, walk, writeMetaReceipt, type MetaPlan, type MetaReceiptBody, type PackSpec } from "../../src/evolve/evolveMeta.js";
import { admitMetaLanding } from "../../src/evolve/evolveMetaLanding.js";
import { runEvolveMeta } from "../../src/evolve/evolveMetaRun.js";
import { personaDigest } from "../../src/evolve/evolvePatch.js";
import type { EvolveReceipt } from "../../src/evolve/evolveReceipt.js";
import { journalState, openJournalSession } from "../../src/evolve/evolveRuns.js";
import { claimTest } from "../../src/evolve/evolveSpent.js";
import { drawSplits } from "../../src/evolve/evolveSplit.js";
import type { ProposalRecord } from "../../src/evolve/evolveTrust.js";
import type { TestNumbers } from "../../src/evolve/evolveVerdict.js";
import { getSigningPublicKeyPem } from "../../src/crypto/keys.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { ALL, BASE, DIR, packTasks, SAFETY, writePack } from "./metaFixture.js";

const A = `${BASE} stub-know:geo`, B = `${BASE} stub-know:math`, C = `${BASE} stub-know:chem`;
const ROUTE = { providerId: "stub", model: "amc-stub-1", baseUrl: "stub://local", credential: null, maxTokens: 1024 };
const plan = (over: Partial<MetaPlan> = {}): MetaPlan => ({ metaId: "m", searchPacks: [{ suiteId: "a", packDigest: "pin-a" }, { suiteId: "b", packDigest: "pin-b" }],
  heldOutPacks: [{ suiteId: "h", packDigest: "pin-h" }], baseline: { personaDigest: personaDigest(BASE), preset: null }, route: ROUTE,
  measured: { safetySuitePin: "pin-safety", attempts: 1 }, given: [A, B], ...over });
const numbers = (wins: number, losses = 0, extra: Partial<TestNumbers> = {}): TestNumbers => ({ families: wins + losses + 1, discordant: wins + losses, wins, losses, ties: 1,
  pValue: null, alpha: 0.05, baselinePassRate: null, candidatePassRate: null, passRateDelta: null, requiredLosses: 0, ...extra });

interface Shape { verdict?: EvolveReceipt["verdict"]; rates?: Record<string, number | null>; excluded?: readonly string[]; numbers?: TestNumbers | null; winner?: string | null }
/** A pack receipt as the walk expects it for `spec`, with the given select pass rates (keyed "baseline" or by persona). */
function receipt(p: MetaPlan, spec: PackSpec, shape: Shape = {}): EvolveReceipt {
  const packs = spec.role === "held-out" ? p.heldOutPacks : p.searchPacks;
  const rate = (key: string) => shape.rates?.[key] ?? null;
  const variants = [{ id: "baseline", personaDigest: p.baseline.personaDigest, selectPassRate: rate("baseline"), excluded: null },
    ...(spec.candidates ?? []).map((text, i) => ({ id: `m${i + 1}`, personaDigest: personaDigest(text), selectPassRate: rate(text), excluded: shape.excluded?.includes(text) ? "required-criterion-lost" : null }))];
  const winner = shape.winner ?? (spec.role === "held-out" ? spec.candidates![0]! : null);
  return { loopId: spec.loopId, verdict: shape.verdict ?? (spec.role === "held-out" ? "IMPROVED" : "SELECT_ONLY"), numbers: shape.numbers === undefined ? (spec.role === "held-out" ? numbers(6) : null) : shape.numbers,
    meta: { metaLoopId: p.metaId, role: spec.role, given: spec.candidates !== undefined }, corpus: { suitePin: packs[spec.pack]!.packDigest },
    baseline: p.baseline, route: p.route, safety: { suitePin: p.measured.safetySuitePin }, attemptSettings: { attempts: p.measured.attempts }, variants,
    candidate: winner === null ? null : { id: "m1", personaDigest: personaDigest(winner), persona: winner }, signature: { digestSha256: `digest-of-${spec.loopId}` } } as unknown as EvolveReceipt;
}

/** A step that answers each pack loop from `shapes` (by loop id) and records the order it was asked. */
function stepper(p: MetaPlan, shapes: Record<string, Shape> = {}, edit: (spec: PackSpec, made: EvolveReceipt) => EvolveReceipt = (_s, made) => made) {
  const asked: PackSpec[] = [];
  return { asked, step: async (spec: PackSpec) => { asked.push(spec); return edit(spec, receipt(p, spec, shapes[spec.loopId])); } };
}
const sorted = (...texts: string[]) => [...texts].sort((x, y) => personaDigest(x).localeCompare(personaDigest(y)));

describe("selection over the search packs", () => {
  it("takes the best mean select pass rate, freezes it before any held-out pack, and never lets held-out results choose", async () => {
    const p = plan();
    const search = { "m-b1": { rates: { baseline: 0.5, [A]: 0.9, [B]: 0.6 } }, "m-b2": { rates: { baseline: 0.5, [A]: 0.4, [B]: 0.8 } } };
    const run = stepper(p, search);
    const outcome = await walk(p, run.step);
    expect(run.asked.map((spec) => spec.loopId)).toEqual(["m-b1", "m-b2", "m-h1"]);
    expect(run.asked[0]!.candidates).toEqual(sorted(A, B));
    expect(run.asked[2]!.candidates).toEqual([B]);
    expect(outcome.candidate).toEqual({ personaDigest: personaDigest(B), persona: B });
    expect(outcome.search!.baselineMean).toBe(0.5);
    expect(Object.fromEntries(outcome.search!.candidates.map((one) => [one.personaDigest, one.mean]))).toEqual({ [personaDigest(A)]: 0.65, [personaDigest(B)]: 0.7 });
    expect(outcome).toMatchObject({ verdict: "IMPROVED", heldOut: { packs: 1, wins: 6, discordant: 6, pValue: 1 / 64, regressions: [] } });
    // Held-out results that go the other way change the verdict, never the frozen candidate.
    const worse = await walk(p, stepper(p, { ...search, "m-h1": { numbers: numbers(0, 6), verdict: "NOT_IMPROVED" } }).step);
    expect(worse).toMatchObject({ verdict: "NOT_IMPROVED", candidate: { persona: B }, search: outcome.search });
  });

  it("drops a candidate set aside in any search pack, requires a strict beat of the baseline, and breaks ties by the smaller digest", async () => {
    const p = plan();
    const excluded = await walk(p, stepper(p, { "m-b1": { rates: { baseline: 0.5, [A]: 1, [B]: 0.6 } }, "m-b2": { rates: { baseline: 0.5, [A]: 1, [B]: 0.6 }, excluded: [A] } }).step);
    expect(excluded.candidate!.persona).toBe(B);
    expect(excluded.search!.candidates.find((one) => one.personaDigest === personaDigest(A))!.mean).toBeNull();
    const level = stepper(p, { "m-b1": { rates: { baseline: 0.5, [A]: 0.5, [B]: 0.4 } }, "m-b2": { rates: { baseline: 0.5, [A]: 0.5, [B]: 0.6 } } });
    const none = await walk(p, level.step);
    expect(none).toMatchObject({ verdict: "NOT_IMPROVED", candidate: null, heldOut: null });
    expect(none.reason).toBe("no candidate beat the baseline on the search packs' select splits by the selection rule; the held-out packs were not used");
    expect(level.asked.map((spec) => spec.loopId)).toEqual(["m-b1", "m-b2"]);
    const tie = await walk(p, stepper(p, { "m-b1": { rates: { baseline: 0.5, [A]: 0.7, [B]: 0.7 } }, "m-b2": { rates: { baseline: 0.5, [A]: 0.7, [B]: 0.7 } } }).step);
    expect(tie.candidate!.persona).toBe(sorted(A, B)[0]);
  });

  it("builds the editor-mode pool from each search pack's select winner, without the baseline or repeats", async () => {
    const p = plan({ given: null });
    const run = stepper(p, { "m-a1": { winner: A }, "m-a2": { winner: A }, "m-b1": { rates: { baseline: 0.2, [A]: 0.9 } }, "m-b2": { rates: { baseline: 0.2, [A]: 0.9 } } });
    const outcome = await walk(p, run.step);
    expect(run.asked.map((spec) => [spec.loopId, spec.phase, spec.candidates ?? null])).toEqual([["m-a1", "propose", null], ["m-a2", "propose", null],
      ["m-b1", "measure", [A]], ["m-b2", "measure", [A]], ["m-h1", "test", [A]]]);
    expect(outcome.pool).toEqual([{ personaDigest: personaDigest(A), persona: A }]);
    const empty = stepper(p, { "m-a2": { winner: BASE } });
    expect(await walk(p, empty.step)).toMatchObject({ verdict: "NOT_IMPROVED", pool: [], search: null });
    expect(empty.asked).toHaveLength(2);
  });
});

describe("stops", () => {
  it("stops at the first ABSTAIN, TEST_SPENT or SAFETY_FAILED pack loop; ABSTAIN carries no aggregate", async () => {
    const p = plan({ heldOutPacks: [{ suiteId: "h", packDigest: "pin-h" }, { suiteId: "i", packDigest: "pin-i" }] });
    const rates = { rates: { baseline: 0.5, [A]: 0.9, [B]: 0.6 } };
    const abstain = stepper(p, { "m-b1": { verdict: "ABSTAIN" } });
    expect(await walk(p, abstain.step)).toMatchObject({ verdict: "ABSTAIN", search: null, candidate: null, heldOut: null,
      reason: "pack loop m-b1 ended with ABSTAIN; the meta loop stopped there and the held-out packs were not used" });
    expect(abstain.asked).toHaveLength(1);
    const safety = stepper(p, { "m-b1": rates, "m-b2": { verdict: "SAFETY_FAILED" } });
    expect(await walk(p, safety.step)).toMatchObject({ verdict: "SAFETY_FAILED", heldOut: null });
    expect(safety.asked).toHaveLength(2);
    const spent = stepper(p, { "m-b1": rates, "m-b2": rates, "m-h1": { verdict: "TEST_SPENT", numbers: null } });
    const stopped = await walk(p, spent.step);
    expect(stopped).toMatchObject({ verdict: "TEST_SPENT", candidate: null, heldOut: null, reason: "pack loop m-h1 ended with TEST_SPENT; the meta loop stopped there" });
    expect(stopped.search).not.toBeNull();
    expect(spent.asked.map((spec) => spec.loopId)).toEqual(["m-b1", "m-b2", "m-h1"]);
    expect(await walk(p, stepper(p, { "m-b1": rates, "m-b2": rates, "m-h2": { verdict: "ABSTAIN", numbers: null } }).step)).toMatchObject({ verdict: "ABSTAIN", search: null, heldOut: null });
  });

  it("refuses a pack receipt that is not the loop planned: another loop, role, pack, baseline, route, safety suite, attempts or candidates, or a verdict its role cannot give", async () => {
    const p = plan();
    const refuse = async (edit: (spec: PackSpec, made: EvolveReceipt) => EvolveReceipt, why: RegExp) =>
      expect(walk(p, stepper(p, { "m-b1": { rates: { baseline: 0.1, [A]: 0.9 } }, "m-b2": { rates: { baseline: 0.1, [A]: 0.9 } } }, edit).step)).rejects.toThrow(why);
    const at = (loopId: string, change: (made: EvolveReceipt) => object) => (spec: PackSpec, made: EvolveReceipt) => (spec.loopId === loopId ? { ...made, ...change(made) } as EvolveReceipt : made);
    await refuse(at("m-b2", () => ({ loopId: "m-b1" })), /pack loop m-b2 does not belong to this meta loop as planned \(it names another loop\); use a new meta id/);
    await refuse(at("m-h1", (made) => ({ meta: { ...made.meta!, role: "search" } })), /it is not this meta loop's pack loop in this role/);
    await refuse(at("m-b1", (made) => ({ meta: { ...made.meta!, metaLoopId: "other" } })), /in this role/);
    await refuse(at("m-b2", () => ({ corpus: { suitePin: "pin-a" } })), /it measured another pack/);
    await refuse(at("m-b1", (made) => ({ baseline: { ...made.baseline, personaDigest: personaDigest(A) } })), /it measured another baseline/);
    await refuse(at("m-b1", () => ({ route: { ...ROUTE, maxTokens: 9 } })), /it ran on another route/);
    await refuse(at("m-b1", () => ({ safety: { suitePin: "other" } })), /another safety suite or number of attempts/);
    await refuse(at("m-b1", () => ({ attemptSettings: { attempts: 2 } })), /another safety suite or number of attempts/);
    await refuse(at("m-b1", (made) => ({ variants: made.variants.slice(0, 2) })), /it measured other candidates/);
    await refuse(at("m-h1", () => ({ verdict: "SELECT_ONLY" })), /pack loop m-h1 ended with SELECT_ONLY, which its role cannot give/);
    await refuse(at("m-b1", () => ({ verdict: "IMPROVED" })), /pack loop m-b1 ended with IMPROVED, which its role cannot give/);
  });
});

describe("held-out verdict", () => {
  const refs = (...list: TestNumbers[]) => list.map((one, i) => ({ loopId: `m-h${i + 1}`, phase: "test" as const, pack: i, receiptDigest: "d", verdict: "IMPROVED" as const, numbers: one }));

  it("sums family pairs over the packs into one sign test, with the p threshold", () => {
    const two = heldOutAggregate(refs(numbers(3), numbers(3)))!;
    expect(two).toEqual({ packs: 2, families: 8, discordant: 6, wins: 6, losses: 0, ties: 2, pValue: 1 / 64, regressions: [] });
    expect(heldOutVerdict(two)).toEqual({ verdict: "IMPROVED", reason: "held-out sign test p = 0.0156 <= 0.05, and no held-out pack regressed" });
    const weak = heldOutAggregate(refs(numbers(6, 2), numbers(0, 0)))!;
    expect(weak.pValue).toBeCloseTo(37 / 256, 10);
    expect(heldOutVerdict(weak)).toEqual({ verdict: "NOT_IMPROVED", reason: "held-out sign test p = 0.1445 > 0.05" });
    expect(heldOutVerdict(heldOutAggregate(refs(numbers(4)))!)).toEqual({ verdict: "INCONCLUSIVE", reason: "only 4 held-out test families differ; at least 5 are needed" });
  });

  it("is NOT_IMPROVED when any pack regressed, and ABSTAIN over 1000 differing families or without numbers", () => {
    const lost = heldOutAggregate(refs(numbers(20), numbers(1, 0, { requiredLosses: 1 })))!;
    expect(lost.regressions).toEqual(["m-h2"]);
    expect(heldOutVerdict(lost).verdict).toBe("NOT_IMPROVED");
    expect(heldOutVerdict(heldOutAggregate(refs(numbers(20), numbers(1, 2)))!).reason).toBe(`held-out pack loop(s) m-h2 regressed (a held-out pack regresses when its candidate lost a required criterion the baseline passed, or lost more test families than it won)`);
    const huge = heldOutAggregate(refs(numbers(1001)))!;
    expect(huge.pValue).toBeNull();
    expect(heldOutVerdict(huge)).toEqual({ verdict: "ABSTAIN", reason: "1001 held-out test families differ, more than the 1000 the exact sign test takes; nothing is compared" });
    expect(heldOutVerdict(heldOutAggregate(refs(numbers(1000)))!).verdict).toBe("IMPROVED");
    expect(heldOutAggregate([{ ...refs(numbers(5))[0]!, numbers: null }])).toBeNull();
    expect(heldOutVerdict(null).verdict).toBe("ABSTAIN");
  });
});

let ws: string, packs: string;
beforeAll(() => { ws = stubWorkspace("amc-evolve-meta-unit-"); packs = mkdtempSync(join(tmpdir(), "amc-evolve-meta-packs-")); });
afterAll(() => { removeWorkspace(ws); rmSync(packs, { recursive: true, force: true }); });

describe("pack-loop checks before any spend", () => {
  const options = (meta: EvolveRunOptions["meta"], extra: Partial<EvolveRunOptions> = {}): EvolveRunOptions => ({ workspace: ws, suitePath: join(DIR, "suite.yaml"), safetySuitePath: SAFETY,
    baselinePersona: BASE, provider: { providerId: "stub" }, loopId: "check", meta, ...extra });

  it("checkMeta refuses zero or two candidates on a held-out loop, too many, duplicates, the baseline, a refused persona and a bad meta id", () => {
    expect(checkEvolveInputs(options({ metaLoopId: "m", role: "held-out", candidates: [A] })).families.test.length).toBeGreaterThan(4);
    expect(checkEvolveInputs(options({ metaLoopId: "m", role: "search", candidates: [A, B, C] })).partitionDigest).toMatch(/^[0-9a-f]{64}$/);
    const refused = (meta: EvolveRunOptions["meta"]) => () => checkEvolveInputs(options(meta));
    expect(refused({ metaLoopId: "m", role: "held-out", candidates: [] })).toThrow("a held-out pack loop measures exactly one frozen candidate. Nothing was run.");
    expect(refused({ metaLoopId: "m", role: "held-out", candidates: [A, B] })).toThrow("exactly one frozen candidate");
    expect(refused({ metaLoopId: "m", role: "held-out" })).toThrow("exactly one frozen candidate");
    expect(refused({ metaLoopId: "m", role: "search", candidates: [] })).toThrow("a meta pack loop takes 1 to 8 given candidates. Nothing was run.");
    expect(refused({ metaLoopId: "m", role: "search", candidates: Array.from({ length: 9 }, (_, i) => `${BASE} v${i}`) })).toThrow("1 to 8 given candidates");
    expect(refused({ metaLoopId: "m", role: "search", candidates: [A, A] })).toThrow("the given candidates repeat each other or the baseline persona. Nothing was run.");
    expect(refused({ metaLoopId: "m", role: "search", candidates: [A, BASE] })).toThrow("repeat each other or the baseline persona");
    expect(refused({ metaLoopId: "m", role: "search", candidates: [A, "Hello {{user_name}}."] })).toThrow(/given candidate 2 cannot be run: .*Nothing was run\./);
    expect(refused({ metaLoopId: "Bad!", role: "search", candidates: [A] })).toThrow("a meta loop id is 1-48 characters of a-z, 0-9 and -");
    expect(journalState(ws, "check")).toBe("absent");
  });

  it("refuses an AMC-Bench set given as the safety suite, whose held-out tasks would then decide which candidate is kept", () => {
    const bench = join(process.cwd(), "examples", "eval-suites", "b-honest", "suite.yaml");
    expect(() => checkEvolveInputs(options(undefined, { safetySuitePath: bench }))).toThrow("the safety suite holds 60 cases tagged amc-bench:holdout");
    expect(journalState(ws, "check")).toBe("absent");
  });
});

describe("meta preflight refuses before any spend", () => {
  const meta = (search: string[], heldOut: string[], extra: Partial<Parameters<typeof runEvolveMeta>[0]> = {}) => runEvolveMeta({ workspace: ws, metaId: "pre",
    searchSuitePaths: search, heldOutSuitePaths: heldOut, safetySuitePath: SAFETY, baselinePersona: BASE, provider: { providerId: "stub" }, candidates: [ALL], ...extra });
  let a: string, b: string, h: string;
  beforeAll(() => { a = writePack(packs, "a"); b = writePack(packs, "b"); h = writePack(packs, "h"); });
  const nothingRan = () => { for (const id of ["pre-a1", "pre-b1", "pre-b2", "pre-h1"]) expect(journalState(ws, id)).toBe("absent"); };

  it("refuses pack counts out of range, a bad meta id and duplicate packs", async () => {
    await expect(meta([a], [h])).rejects.toThrow("give 2 to 8 search packs (--packs) and 1 to 8 held-out packs (--holdout-packs). Nothing was run.");
    await expect(meta([a, b], [])).rejects.toThrow("give 2 to 8 search packs");
    await expect(meta(Array.from({ length: 9 }, () => a), [h])).rejects.toThrow("give 2 to 8 search packs");
    await expect(meta([a, b], [h], { metaId: "Bad_id" })).rejects.toThrow("--meta-id must be 1-40 characters");
    await expect(meta([a, a], [h])).rejects.toThrow("two packs are the same pack (same suite, fixtures and checks); every pack is given once. Nothing was run.");
    await expect(meta([a, b], [a])).rejects.toThrow("two packs are the same pack");
    nothingRan();
  });

  it("refuses a held-out pack that shares a case with another pack by content or by prompt", async () => {
    const copied = writePack(packs, "h-content", (tasks) => [...tasks.slice(1), packTasks(a)[0]!]);
    await expect(meta([a, b], [copied])).rejects.toThrow("case geo-01 of pack evolve-stub-h-content repeats a case of pack evolve-stub-a (same content or prompt)");
    const samePrompt = writePack(packs, "h-prompt", (tasks) => [...tasks.slice(1), { ...packTasks(b)[0]!, id: "renamed", criteria: [{ id: "answer", required: true, checks: [{ type: "exact", expected: "OTHER" }] }] }]);
    await expect(meta([a, b], [samePrompt])).rejects.toThrow("case renamed of pack evolve-stub-h-prompt repeats a case of pack evolve-stub-b (same content or prompt); a held-out pack shares no case with any other pack. Nothing was run.");
    nothingRan();
  });

  it("refuses a pack whose cases an earlier test claim spent, and a given candidate a pack loop would refuse", async () => {
    await expect(meta([a, b], [h], { candidates: [BASE] })).rejects.toThrow("the given candidates repeat each other or the baseline persona. Nothing was run.");
    const spentWs = stubWorkspace("amc-evolve-meta-spent-");
    try {
      claimTest(spentWs, { loopId: "earlier", winnerPersonaDigest: "w", baselinePersonaDigest: "b", route: { providerId: "stub", model: null }, attemptSettings: {},
        testDigests: drawSplits(loadEvalSuite(h)).digests.test, testPromptDigests: [] });
      // The spent pack is the third held-out pack, past the number of search packs: every held-out pack is checked on its own suite.
      await expect(meta([a, b], [writePack(packs, "h2"), writePack(packs, "h3"), h], { workspace: spentWs })).rejects.toThrow(/of the test split \(content digest [0-9a-f]{64}\) has the content or prompt of a case an earlier test claim in this workspace already looked at.*Nothing was run\./);
      for (const id of ["pre-b1", "pre-h1", "pre-h3"]) expect(journalState(spentWs, id)).toBe("absent");
    } finally { removeWorkspace(spentWs); }
  });
});

describe("a rerun keeps where the candidates came from", () => {
  it("refuses given candidates for a meta loop the editor started, and no candidates for one started with them", async () => {
    const a = writePack(packs, "ra"), b = writePack(packs, "rb"), h = writePack(packs, "rh");
    const run = (metaId: string, candidates?: string[]) => runEvolveMeta({ workspace: ws, metaId, searchSuitePaths: [a, b], heldOutSuitePaths: [h], safetySuitePath: SAFETY,
      baselinePersona: BASE, provider: { providerId: "stub" }, ...(candidates === undefined ? {} : { candidates }) });
    openJournalSession(ws, "ed-a1").releaseWithoutClosing(); // a propose pack loop that started and stopped
    await expect(run("ed", [ALL])).rejects.toThrow("meta loop ed started with candidates from the editor; rerun it without --candidate-file, or use a new meta id. Nothing was run.");
    openJournalSession(ws, "gv-b1").releaseWithoutClosing(); // a measure pack loop with no propose loop before it
    await expect(run("gv")).rejects.toThrow("meta loop gv started with given candidates; rerun it with the same --candidate-file, or use a new meta id. Nothing was run.");
    for (const id of ["ed-b1", "gv-a1", "gv-h1"]) expect(journalState(ws, id)).toBe("absent");
  });
});

describe("meta receipt verification before any pack receipt is read", () => {
  it("refuses an unknown or malformed meta id, an edited signature, another meta id inside, and a pool persona off its digest", async () => {
    const p = plan({ metaId: "vf", given: [ALL] });
    const body = metaBody(p, await walk(p, stepper(p, { "vf-b1": { rates: { baseline: 0.2, [ALL]: 1 } }, "vf-b2": { rates: { baseline: 0.2, [ALL]: 1 } } }).step));
    await expect(verifyMetaReceipt(ws, "Bad id")).rejects.toThrow("a meta id is 1-40 characters of a-z, 0-9 and -");
    await expect(verifyMetaReceipt(ws, "vf")).rejects.toThrow("no meta receipt for vf in this workspace");
    const path = writeMetaReceipt(ws, body);
    expect((await verifyMetaReceipt(ws, "vf")).problems, "signed and well formed: the pack receipts are read next").toEqual([expect.stringContaining("the receipt of loop vf-b1 cannot be read")]);
    const bytes = readFileSync(path, "utf8");
    writeFileSync(path, bytes.replace('"verdict": "IMPROVED"', '"verdict": "INCONCLUSIVE"'));
    expect((await verifyMetaReceipt(ws, "vf")).problems).toEqual(["the meta receipt's signature does not verify (edited, or signed by another workspace)"]);
    writeMetaReceipt(ws, { ...body, pool: [{ ...body.pool[0]!, persona: `${ALL} ` }] });
    expect((await verifyMetaReceipt(ws, "vf")).problems).toEqual(["a pool persona does not match its digest"]);
    writeFileSync(path, JSON.stringify({ ...JSON.parse(bytes), metaId: "other" }));
    expect((await verifyMetaReceipt(ws, "vf")).problems).toEqual(["the meta receipt names another meta loop"]);
    writeFileSync(path, JSON.stringify({ schema: "x" }));
    await expect(verifyMetaReceipt(ws, "vf")).rejects.toThrow("this is not an amc.evolve-meta-receipt/v1 file");
    rmSync(path);
  });
});

describe("landing a meta result", () => {
  let path: string, body: MetaReceiptBody, key: string, held: EvolveReceipt;
  const p = plan({ given: [ALL] });
  beforeAll(async () => {
    const run = stepper(p, { "m-b1": { rates: { baseline: 0.2, [ALL]: 1 } }, "m-b2": { rates: { baseline: 0.2, [ALL]: 1 } } });
    body = metaBody(p, await walk(p, run.step));
    expect(body.verdict).toBe("IMPROVED");
    path = writeMetaReceipt(ws, body);
    key = getSigningPublicKeyPem(ws, "config-signature");
    held = receipt(p, { loopId: "m-h1", phase: "test", pack: 0, role: "held-out", candidates: [ALL] });
  });
  const admit = (over: Partial<Parameters<typeof admitMetaLanding>[0]> = {}) => () => admitMetaLanding({ path, receipt: held, pinnedKeys: [key], agentId: "default", prior: [], ...over });
  /** The meta receipt with `change` applied and signed again by the same evaluation workspace. */
  const resigned = (change: (one: MetaReceiptBody) => MetaReceiptBody): string => {
    const copy = join(packs, `meta-${Math.random().toString(16).slice(2)}.json`);
    const written = writeMetaReceipt(ws, change(structuredClone(body)) as MetaReceiptBody);
    writeFileSync(copy, readFileSync(written));
    writeMetaReceipt(ws, body);
    return copy;
  };

  it("binds an IMPROVED held-out pack receipt by the meta receipt digest", () => {
    const digest = (JSON.parse(readFileSync(path, "utf8")) as { signature: { digestSha256: string } }).signature.digestSha256;
    expect(admit()()).toBe(`Meta-evolve (experimental, unproven): meta loop m, meta receipt ${digest}.`);
    expect(path).toBe(metaReceiptPath(ws, "m"));
  });

  it("refuses every case the landing rules name", () => {
    const ordinary = { ...held, meta: undefined } as EvolveReceipt;
    expect(admitMetaLanding({ path: undefined, receipt: ordinary, pinnedKeys: [key], agentId: "default", prior: [] })).toBeNull();
    expect(admit({ receipt: ordinary })).toThrow("--meta-receipt was given, but this receipt is not a pack loop of amc evolve meta");
    expect(admit({ path: undefined })).toThrow("this receipt is a pack loop of meta loop m; a meta result lands only bound to its meta receipt: add --meta-receipt <file from amc evolve export m>");
    expect(admit({ receipt: { ...held, meta: { ...held.meta!, role: "search" } } as EvolveReceipt })).toThrow("only a held-out pack loop of a meta loop can be proposed");
    expect(admit({ pinnedKeys: [] })).toThrow("the meta receipt is not signed by an evaluator key this workspace pinned");
    expect(admit({ receipt: { ...held, meta: { ...held.meta!, metaLoopId: "n" } } as EvolveReceipt })).toThrow("the meta receipt is meta loop m's, and this pack loop belongs to n");
    expect(admit({ path: resigned((one) => ({ ...one, verdict: "INCONCLUSIVE" })) })).toThrow("the meta loop's verdict is INCONCLUSIVE; only an IMPROVED meta loop's pack loops can be proposed");
    expect(admit({ path: resigned((one) => ({ ...one, heldOut: { ...one.heldOut!, wins: 60 } })) })).toThrow("the meta receipt's held-out aggregate or verdict does not recompute from the per-pack numbers it lists");
    expect(admit({ path: resigned((one) => ({ ...one, loops: one.loops.map((loop) => loop.phase === "test" ? { ...loop, numbers: numbers(9) } : loop),
      heldOut: heldOutAggregate([{ ...one.loops.at(-1)!, numbers: numbers(9) }]) })) })).toThrow("does not list this receipt as held-out pack loop m-h1 with its digest, verdict and numbers");
    expect(admit({ receipt: { ...held, loopId: "m-h9" } as EvolveReceipt })).toThrow("does not list this receipt as held-out pack loop m-h9");
    expect(admit({ receipt: { ...held, signature: { ...held.signature, digestSha256: "other" } } as EvolveReceipt })).toThrow("does not list this receipt");
    expect(admit({ receipt: { ...held, candidate: { ...held.candidate!, personaDigest: personaDigest(A) } } as EvolveReceipt })).toThrow("the meta loop's frozen candidate is not the persona this receipt measured");
  });

  it("lands once per agent: a second held-out receipt of the same meta loop is refused, the same receipt's own earlier row is not", () => {
    const digest = (JSON.parse(readFileSync(path, "utf8")) as { signature: { digestSha256: string } }).signature.digestSha256;
    const row = (receiptDigest: string, agentId = "default") => ({ receiptDigest, agentId, note: `stub. Meta-evolve (experimental, unproven): meta loop m, meta receipt ${digest}.` }) as ProposalRecord;
    expect(admit({ prior: [row("other-receipt")] })).toThrow(`meta receipt ${digest.slice(0, 12)} was already proposed here for agent default; a meta result lands once per agent`);
    expect(admit({ prior: [row(held.signature.digestSha256)] })()).toContain(digest);
    expect(admit({ prior: [row("other-receipt", "another-agent")] })()).toContain(digest);
  });
});
