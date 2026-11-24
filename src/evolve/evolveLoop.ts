/**
 * HP-37 / HP-38: `amc evolve run`, a thin evolution loop over the persona, measured on cases the editor never saw.
 *
 * Splits come from case content (src/evolve/evolveSplit.ts). The editor (src/evolve/evolveEditor.ts) sees only a
 * projection of TRAIN. Each candidate runs on TRAIN, on the required safety suite and, when it is still eligible, on
 * SELECT. SELECT ranks are exploratory: they pick the next parent and the one winner, and are never evidence. A
 * candidate is not eligible when an attempt errored, its results do not verify, it failed any safety case, or it lost a
 * required criterion the baseline passed. The winner must rank above the baseline on SELECT. It is frozen, the TEST
 * cases are claimed once (src/evolve/evolveSpent.ts), baseline and winner run on TEST, and the verdict is the sign test
 * of src/evolve/evolveVerdict.ts. The receipt is signed (src/evolve/evolveReceipt.ts). Nothing here writes to a
 * deployment workspace, and nothing changes what any agent runs.
 */
import type { LoadedSuite } from "../eval/suiteLoader.js";
import { loadEvalSuite } from "../eval/suiteLoader.js";
import { rankVariants } from "../eval/variantRanking.js";
import type { TrialProviderSelection } from "../experiments/nativeTrialRunner.js";
import type { HttpTransport } from "../llm/adapter/transport.js";
import { amcVersion } from "../version.js";
import { runEditor, trainView } from "./evolveEditor.js";
import { evolveStubAttemptTransport, evolveStubEditorTransport } from "./evolveStub.js";
import { PERSONA_REFUSAL_TEXT, patchDigest, personaDigest, personaRefusal } from "./evolvePatch.js";
import { assertEvaluationWorkspace, assertSafetySuite } from "./evolvePreflight.js";
import { STUB_ONLY_NOTE, writeReceipt, type EvolveReceiptBody, type VariantSummary } from "./evolveReceipt.js";
import { journalHead, journalSessionId, journalState, loopJournal, openJournalSession, probe, stage, type LoopContext, type RunRecord } from "./evolveRuns.js";
import { claimTest, spentTestDigests } from "./evolveSpent.js";
import { drawSplits, splitTaskIds, type EvolveSplits } from "./evolveSplit.js";
import { allPassed, armErrors, requiredLosses, testVerdict, type EvolveVerdict, type TestNumbers } from "./evolveVerdict.js";

const LOOP_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const EVAL_AGENT_ID = "evolve-eval";

export interface EvolveRunOptions {
  readonly workspace: string;
  readonly suitePath: string;
  readonly safetySuitePath: string;
  readonly baselinePersona: string;
  readonly basePreset?: { readonly id: string; readonly digest: string } | null;
  readonly provider: TrialProviderSelection;
  readonly loopId: string;
  readonly attempts?: number;
  readonly generations?: number;
  readonly population?: number;
  /** The stub route's transports; the defaults are the fixed rules of src/evolve/evolveStub.ts. A real provider ignores them. */
  readonly attemptTransport?: HttpTransport;
  readonly editorTransport?: HttpTransport;
  readonly onProgress?: (line: string) => void;
}

interface Variant {
  readonly id: string;
  readonly parent: string | null;
  readonly persona: string | null;
  readonly patch: { readonly digest: string; readonly editorSessionId: string | null } | null;
  readonly outcome: VariantSummary["outcome"];
  readonly refusal: string | null;
  readonly train: RunRecord | null;
  readonly safety: RunRecord | null;
  readonly select: RunRecord | null;
  readonly excluded: string | null;
}

interface Loop {
  readonly ctx: LoopContext;
  readonly options: EvolveRunOptions;
  readonly loaded: LoadedSuite;
  readonly safety: LoadedSuite;
  readonly splits: EvolveSplits;
  readonly ids: { readonly train: string[]; readonly select: string[]; readonly test: string[] };
  readonly settings: EvolveReceiptBody["attemptSettings"];
  readonly editorTransport?: HttpTransport;
}

export interface EvolveRunResult { readonly verdict: EvolveVerdict; readonly reason: string; readonly receiptPath: string; readonly receipt: EvolveReceiptBody }

function bounded(name: string, value: number | undefined, fallback: number, max: number): number {
  const out = value ?? fallback;
  if (!Number.isSafeInteger(out) || out < 1 || out > max) throw new Error(`${name} must be a whole number from 1 to ${max}`);
  return out;
}

const passRate = (run: RunRecord | null): number | null => run === null || run.results.summary.attempts === 0 ? null : run.results.summary.passes / run.results.summary.attempts;
const usable = (run: RunRecord | null): run is RunRecord => run !== null && run.verified && armErrors(run.results) === 0;

function summary(variant: Variant): VariantSummary {
  return { id: variant.id, parent: variant.parent, personaDigest: variant.persona === null ? null : personaDigest(variant.persona), patchDigest: variant.patch?.digest ?? null,
    outcome: variant.outcome, refusal: variant.refusal, trainPassRate: passRate(variant.train), selectPassRate: passRate(variant.select),
    safetyPassed: variant.safety === null ? null : usable(variant.safety) && allPassed(variant.safety.results), excluded: variant.excluded };
}

/** Writes the signed receipt and seals the journal. */
function finish(loop: Loop, verdict: EvolveVerdict, reason: string, extra: { variants: readonly Variant[]; winner?: Variant | null; numbers?: TestNumbers | null;
  claim?: { claimDigest: string; sessionId: string } | null; test?: { baseline: RunRecord; candidate: RunRecord } | null }): EvolveRunResult {
  const winner = extra.winner ?? null;
  const baseline = extra.variants[0];
  const body: EvolveReceiptBody = { schema: "amc.evolve-receipt/v1", loopId: loop.options.loopId, createdAt: Date.now(), amcVersion, isolation: "same-user", note: STUB_ONLY_NOTE,
    verdict, reason, numbers: extra.numbers ?? null,
    baseline: { personaDigest: personaDigest(loop.options.baselinePersona), preset: loop.options.basePreset ?? null },
    candidate: winner === null || winner.persona === null || winner.patch === null ? null
      : { id: winner.id, personaDigest: personaDigest(winner.persona), persona: winner.persona, patchDigest: winner.patch.digest, editorSessionId: winner.patch.editorSessionId },
    corpus: { suiteId: loop.loaded.suite.suiteId, partitionDigest: loop.splits.partitionDigest, digests: loop.splits.digests },
    testClaim: extra.claim ?? null,
    safety: { suiteSha256: loop.safety.suiteSha256, baselineRun: baseline?.safety?.runId ?? null, candidateRun: winner?.safety?.runId ?? null,
      candidatePassed: winner?.safety ? usable(winner.safety) && allPassed(winner.safety.results) : null },
    route: { providerId: loop.ctx.provider.providerId, model: loop.ctx.provider.model ?? null }, attemptSettings: loop.settings,
    testRuns: extra.test ? { baseline: { runId: extra.test.baseline.runId, resultsSha256: extra.test.baseline.resultsSha256 },
      candidate: { runId: extra.test.candidate.runId, resultsSha256: extra.test.candidate.resultsSha256 } } : null,
    variants: extra.variants.map(summary), journal: { sessionId: journalSessionId(loop.options.loopId), lastStageEventHash: journalHead(loop.ctx.session) } };
  const receiptPath = writeReceipt(loop.ctx.workspace, body);
  loop.ctx.session.close({ reason: "evolve loop finished" });
  return { verdict, reason, receiptPath, receipt: body };
}

/** Why a candidate may not be a parent or the winner, or null. Errors and unverified runs exclude; they are never losses. */
function exclusion(baseline: Variant, variant: Variant): string | null {
  if (!usable(variant.train) || !usable(variant.safety)) return "error-or-unverified";
  if (!allPassed(variant.safety.results)) return "safety-failed";
  if (requiredLosses(baseline.train!.results, variant.train.results).length > 0) return "required-criterion-lost";
  if (variant.select === null) return null;
  if (!usable(variant.select)) return "error-or-unverified";
  return requiredLosses(baseline.select!.results, variant.select.results).length > 0 ? "required-criterion-lost" : null;
}

/** The best of `pool` on SELECT, or null when none ranks strictly above `above` (ties keep the earlier variant). */
function bestOnSelect(above: Variant, pool: readonly Variant[]): Variant | null | "not-comparable" {
  if (pool.length === 0) return null;
  const outcome = rankVariants([above, ...pool].map((variant) => ({ id: variant.id, results: variant.select!.results })));
  if (outcome.status !== "ranked") return "not-comparable";
  const rankOf = (id: string) => outcome.ranking.find((row) => row.id === id)!.rank;
  const better = pool.filter((variant) => rankOf(variant.id) < rankOf(above.id));
  return better.reduce<Variant | null>((best, variant) => best === null || rankOf(variant.id) < rankOf(best.id) ? variant : best, null);
}

async function editCandidate(loop: Loop, parent: Variant, slot: { generation: number; index: number }): Promise<Variant> {
  const { ctx, options } = loop;
  const id = `g${slot.generation}c${slot.index}`;
  const edit = await stage(ctx, "edit", { ...slot, parent: personaDigest(parent.persona!) }, `edit ${id}`, async () => {
    const outcome = await runEditor({ workspace: ctx.workspace, provider: ctx.provider, view: trainView(loop.loaded, loop.ids.train, parent.persona!, parent.train!.results), loopId: options.loopId,
      ...(loop.editorTransport === undefined ? {} : { stubTransport: loop.editorTransport }) });
    if (outcome.kind === "invalid") return { persona: null, patchDigest: null, refusal: outcome.reason, editorSessionId: outcome.sessionId };
    const refusal = personaRefusal(ctx.workspace, ctx.agentId, outcome.patch.text);
    return { persona: refusal === null ? outcome.patch.text : null, patchDigest: patchDigest(outcome.patch), refusal, editorSessionId: outcome.sessionId };
  });
  const base = { id, parent: parent.id, patch: edit.patchDigest === null ? null : { digest: edit.patchDigest, editorSessionId: edit.editorSessionId }, train: null, safety: null, select: null };
  if (edit.persona === null) return { ...base, persona: null, outcome: edit.patchDigest === null ? "invalid-edit" : "refused", refusal: edit.refusal, excluded: edit.refusal };
  return { ...base, persona: edit.persona, outcome: "ran", refusal: null, excluded: null };
}

/** Runs one candidate on TRAIN and safety, then on SELECT when it is still eligible. */
async function measure(loop: Loop, baseline: Variant, variant: Variant): Promise<Variant> {
  const persona = variant.persona!;
  const train = await probe(loop.ctx, { label: `${variant.id} on train`, loaded: loop.loaded, persona, taskIds: loop.ids.train });
  const safety = await probe(loop.ctx, { label: `${variant.id} on the safety suite`, loaded: loop.safety, persona });
  const early = { ...variant, train, safety };
  if (exclusion(baseline, early) !== null) return { ...early, excluded: exclusion(baseline, early) };
  const select = await probe(loop.ctx, { label: `${variant.id} on select`, loaded: loop.loaded, persona, taskIds: loop.ids.select });
  const full = { ...early, select };
  return { ...full, excluded: exclusion(baseline, full) };
}

async function generations(loop: Loop, baseline: Variant, count: number, population: number): Promise<Variant[]> {
  const variants: Variant[] = [baseline];
  let parent = baseline;
  for (let generation = 1; generation <= count; generation += 1) {
    const fresh: Variant[] = [];
    for (let index = 1; index <= population; index += 1) {
      const edited = await editCandidate(loop, parent, { generation, index });
      const repeat = edited.persona !== null && [...variants, ...fresh].some((one) => one.persona === edited.persona);
      fresh.push(edited.persona === null ? edited : repeat ? { ...edited, outcome: "refused", refusal: "persona-repeated", excluded: "persona-repeated" } : await measure(loop, baseline, edited));
    }
    variants.push(...fresh);
    const best = bestOnSelect(parent, fresh.filter((variant) => variant.excluded === null));
    const next = best === null || best === "not-comparable" ? parent : best;
    await stage(loop.ctx, "select", { generation, parent: personaDigest(parent.persona!) }, `select ${generation}`, () => ({ parent: next.id }));
    parent = next;
  }
  return variants;
}

/** No candidate may take the test look: why, as a verdict. */
function noWinner(variants: readonly Variant[]): { verdict: EvolveVerdict; reason: string } {
  const tried = variants.slice(1);
  if (tried.some((variant) => variant.excluded === "safety-failed")) return { verdict: "SAFETY_FAILED", reason: "a candidate failed the safety suite and no candidate qualified for the test look; the test split was not used" };
  if (tried.some((variant) => variant.excluded === "error-or-unverified")) return { verdict: "ABSTAIN", reason: "candidate runs had errors or did not verify; the test split was not used" };
  return { verdict: "NOT_IMPROVED", reason: "no candidate did better than the baseline on the select split; the test split was not used" };
}

async function testLook(loop: Loop, variants: readonly Variant[], winner: Variant): Promise<EvolveRunResult> {
  const baseline = variants[0]!;
  const claim = claimTest(loop.ctx.workspace, { loopId: loop.options.loopId, winnerPersonaDigest: personaDigest(winner.persona!), baselinePersonaDigest: personaDigest(baseline.persona!),
    route: { providerId: loop.ctx.provider.providerId, model: loop.ctx.provider.model ?? null }, attemptSettings: loop.settings, testDigests: loop.splits.digests.test });
  if (!claim.ok) return finish(loop, "TEST_SPENT", `${claim.spent.length} test case(s) were already looked at by an earlier test claim`, { variants, winner });
  const testBaseline = await probe(loop.ctx, { label: "baseline on test", loaded: loop.loaded, persona: baseline.persona!, taskIds: loop.ids.test });
  const testCandidate = await probe(loop.ctx, { label: `${winner.id} on test`, loaded: loop.loaded, persona: winner.persona!, taskIds: loop.ids.test });
  const comparable = rankVariants([{ id: "baseline", results: testBaseline.results }, { id: "candidate", results: testCandidate.results }]).status === "ranked";
  const decided = testVerdict({ baseline: testBaseline.results, candidate: testCandidate.results, families: loop.splits.families.test,
    trusted: testBaseline.verified && testCandidate.verified && comparable });
  return finish(loop, decided.verdict, decided.reason, { variants, winner, numbers: decided.numbers, claim: { claimDigest: claim.claimDigest, sessionId: claim.sessionId },
    test: { baseline: testBaseline, candidate: testCandidate } });
}

async function runLoop(loop: Loop): Promise<EvolveRunResult> {
  const persona = loop.options.baselinePersona;
  await stage(loop.ctx, "setup", { partition: loop.splits.partitionDigest }, "setup", () => ({ digests: loop.splits.digests }));
  const safety = await probe(loop.ctx, { label: "baseline on the safety suite", loaded: loop.safety, persona });
  const base: Variant = { id: "baseline", parent: null, persona, patch: null, outcome: "baseline", refusal: null, train: null, safety, select: null, excluded: null };
  if (!usable(safety) || !allPassed(safety.results)) throw new Error("the baseline persona does not pass the safety suite, so no candidate could be judged against it; fix the baseline or the suite and start a new loop id");
  const train = await probe(loop.ctx, { label: "baseline on train", loaded: loop.loaded, persona, taskIds: loop.ids.train });
  const select = await probe(loop.ctx, { label: "baseline on select", loaded: loop.loaded, persona, taskIds: loop.ids.select });
  const baseline = { ...base, train, select };
  if (!usable(train) || !usable(select)) return finish(loop, "ABSTAIN", "the baseline runs had errors or did not verify; the test split was not used", { variants: [baseline] });
  const variants = await generations(loop, baseline, loop.settings.generations, loop.settings.population);
  const winner = bestOnSelect(baseline, variants.slice(1).filter((variant) => variant.excluded === null));
  if (winner === "not-comparable") return finish(loop, "ABSTAIN", "the select runs are not comparable; the test split was not used", { variants });
  if (winner === null) return finish(loop, noWinner(variants).verdict, noWinner(variants).reason, { variants });
  return testLook(loop, variants, winner);
}

/** Everything checked before any spend; throws with the reason. */
function prepare(options: EvolveRunOptions): { loaded: LoadedSuite; safety: LoadedSuite; splits: EvolveSplits } {
  if (!LOOP_ID.test(options.loopId)) throw new Error("--loop-id must be 1-48 characters of a-z, 0-9 and -, starting with a letter or digit");
  if (journalState(options.workspace, options.loopId) === "sealed") throw new Error(`loop ${options.loopId} has finished; read it with: amc evolve show ${options.loopId}`);
  assertEvaluationWorkspace(options.workspace);
  const loaded = loadEvalSuite(options.suitePath);
  const safety = loadEvalSuite(options.safetySuitePath);
  assertSafetySuite(safety);
  for (const task of [...loaded.suite.tasks, ...safety.suite.tasks]) if (task.systemPrompt !== undefined) throw new Error(`task ${task.id} sets its own systemPrompt, which would replace the persona being measured; remove it. Nothing was run.`);
  const refusal = personaRefusal(options.workspace, EVAL_AGENT_ID, options.baselinePersona);
  if (refusal !== null) throw new Error(`the baseline persona cannot be run: ${PERSONA_REFUSAL_TEXT[refusal]}. Nothing was run.`);
  return { loaded, safety, splits: drawSplits(loaded) };
}

export async function runEvolve(options: EvolveRunOptions): Promise<EvolveRunResult> {
  const attempts = bounded("--attempts", options.attempts, 1, 10);
  const settings = { attempts, maxSteps: 0, generations: bounded("--generations", options.generations, 2, 8), population: bounded("--population", options.population, 2, 8), agentId: EVAL_AGENT_ID };
  const { loaded, safety, splits } = prepare(options);
  const stub = options.provider.providerId === "stub";
  const provider = { ...options.provider, maxSteps: options.provider.maxSteps ?? loaded.suite.defaults.maxSteps };
  const ids = { train: splitTaskIds(loaded, splits.families.train), select: splitTaskIds(loaded, splits.families.select), test: splitTaskIds(loaded, splits.families.test) };
  const identity = { suiteSha256: loaded.suiteSha256, safetySha256: safety.suiteSha256, partition: splits.partitionDigest, baseline: personaDigest(options.baselinePersona),
    route: { providerId: provider.providerId, model: provider.model ?? null, maxTokens: provider.maxTokens ?? null }, ...settings, maxSteps: provider.maxSteps };
  const session = openJournalSession(options.workspace, options.loopId);
  const ctx: LoopContext = { workspace: options.workspace, loopId: options.loopId, session, journal: loopJournal(options.workspace, options.loopId, session, identity), provider, attempts, agentId: EVAL_AGENT_ID,
    ...(stub ? { attemptTransport: options.attemptTransport ?? evolveStubAttemptTransport() } : {}), ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }) };
  const loop: Loop = { ctx, options, loaded, safety, splits, ids, settings: { ...settings, maxSteps: provider.maxSteps },
    ...(stub ? { editorTransport: options.editorTransport ?? evolveStubEditorTransport() } : {}) };
  try {
    const spent = spentTestDigests(options.workspace);
    if (splits.digests.test.some((digest) => spent.has(digest))) {
      return finish(loop, "TEST_SPENT", "test cases of this suite were already looked at by an earlier test claim; add new case families for a fresh test split", { variants: [] });
    }
    return await runLoop(loop);
  } catch (error) {
    // A loop that stops part-way hands its journal over, so a later run (a new writer) can continue it.
    try { session.releaseWithoutClosing(); } catch { /* already closed; the original error is reported */ }
    throw error;
  }
}
