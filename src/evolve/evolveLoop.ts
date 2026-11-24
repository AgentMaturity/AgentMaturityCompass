/**
 * HP-37 / HP-38: `amc evolve run`, a thin evolution loop over the persona, measured on cases the editor never saw.
 *
 * Splits come from case content (src/evolve/evolveSplit.ts). The search uses TRAIN alone: the editor
 * (src/evolve/evolveEditor.ts) sees a projection of the parent's TRAIN run, each candidate runs on TRAIN, and the next
 * parent is the candidate with the best TRAIN score (attempts passed, then required criteria passed; ties keep the
 * earlier one; time never decides). No SELECT or safety run happens until the last generation is done, so nothing held
 * out reaches the editor through the parent, the order or the timing of its calls.
 *
 * Then, once: the baseline on SELECT, and every candidate still standing on the safety suite and SELECT. A candidate is
 * dropped when it failed a safety case or lost a required criterion the baseline passed. SELECT picks the one winner
 * (exploratory, never evidence), which must rank above the baseline. It is frozen, the TEST cases are claimed once
 * (src/evolve/evolveSpent.ts), baseline and winner run on TEST, and the verdict is the sign test of
 * src/evolve/evolveVerdict.ts. Any error in any run, or in the editor, ends the loop with ABSTAIN at once; so does a
 * change of the context pin (src/evolve/evolvePreflight.ts). The receipt is derived from the sealed journal
 * (src/evolve/evolveFinish.ts). Nothing here writes to a deployment workspace or changes what any agent runs.
 */
import { loadEvalSuite, type LoadedSuite } from "../eval/suiteLoader.js";
import type { EvalResults } from "../eval/suiteRunner.js";
import { rankVariants } from "../eval/variantRanking.js";
import type { TrialProviderSelection } from "../experiments/nativeTrialRunner.js";
import { nativeRouteFor } from "../cli-agent-options.js";
import type { HttpTransport } from "../llm/adapter/transport.js";
import { runEditor, trainView } from "./evolveEditor.js";
import { finish, finishRecorded, republishSealed, type EvolveRunResult, type Loop, type Variant } from "./evolveFinish.js";
import { PERSONA_REFUSAL_TEXT, patchDigest, personaDigest, personaRefusal } from "./evolvePatch.js";
import { assertEvaluationWorkspace, assertSafetySuite, contextPin } from "./evolvePreflight.js";
import { receiptPath } from "./evolveReceipt.js";
import { journalState, loopJournal, LoopAbstain, openJournalSession, probe, stage, suitePin, type LoopContext, type RunRecord } from "./evolveRuns.js";
import { claimTest, spentTestDigests } from "./evolveSpent.js";
import { caseContentDigest, drawSplits, promptDigest, splitTaskIds, type EvolveSplits } from "./evolveSplit.js";
import { evolveStubAttemptTransport, evolveStubEditorTransport } from "./evolveStub.js";
import { allPassed, armErrors, requiredLosses, testVerdict } from "./evolveVerdict.js";
import { existsSync } from "node:fs";
import type { SessionService } from "../session/sessionService.js";

export type { EvolveRunResult } from "./evolveFinish.js";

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

function bounded(name: string, value: number | undefined, fallback: number, max: number): number {
  const out = value ?? fallback;
  if (!Number.isSafeInteger(out) || out < 1 || out > max) throw new Error(`${name} must be a whole number from 1 to ${max}`);
  return out;
}

/** A run with any error, or one that does not verify, ends the loop with ABSTAIN: errors are never scored. */
async function clean(run: Promise<RunRecord>, label: string): Promise<RunRecord> {
  const done = await run;
  if (!done.verified || armErrors(done.results) > 0) throw new LoopAbstain(`${label} had an error or did not verify; errors are not counted as losses, so nothing is compared`);
  return done;
}

/** The TRAIN score: attempts passed, then required criteria passed. Time is not part of it. */
function trainScore(results: EvalResults): [number, number] {
  const attempts = results.tasks.flatMap((task) => task.attempts);
  return [attempts.filter((attempt) => attempt.verdict === "pass").length,
    attempts.flatMap((attempt) => attempt.criteria).filter((criterion) => criterion.required && criterion.status === "pass").length];
}
const better = (a: [number, number], b: [number, number]): boolean => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);

async function editCandidate(loop: Loop, parent: Variant, slot: { generation: number; index: number }): Promise<Variant> {
  const { ctx } = loop;
  const id = `g${slot.generation}c${slot.index}`;
  const edit = await stage(ctx, "edit", { ...slot, parent: personaDigest(parent.persona!) }, `edit ${id}`, async () => {
    const outcome = await runEditor({ workspace: ctx.workspace, provider: ctx.provider, view: trainView(loop.loaded, loop.ids.train, parent.persona!, parent.train!.results), loopId: loop.loopId,
      ...(loop.editorTransport === undefined ? {} : { stubTransport: loop.editorTransport }) });
    if (outcome.kind === "invalid") return { persona: null, patchDigest: null, refusal: outcome.reason, editorSessionId: outcome.sessionId };
    const refusal = personaRefusal(ctx.workspace, ctx.agentId, outcome.patch.text);
    return { persona: refusal === null ? outcome.patch.text : null, patchDigest: patchDigest(outcome.patch), refusal, editorSessionId: outcome.sessionId };
  });
  // The editor failed, refused or gave no patch: an error, so the loop abstains (a persona AMC refused is not an error).
  if (edit.patchDigest === null) throw new LoopAbstain(`the editor for ${id} gave no usable reply (${edit.refusal}); nothing is compared`);
  const base = { id, parent: parent.id, patch: { digest: edit.patchDigest, editorSessionId: edit.editorSessionId }, train: null, safety: null, select: null };
  return edit.persona === null ? { ...base, persona: null, outcome: "refused", refusal: edit.refusal, excluded: edit.refusal }
    : { ...base, persona: edit.persona, outcome: "ran", refusal: null, excluded: null };
}

/** One generation on TRAIN: edit, run on TRAIN, and pick the next parent by TRAIN score alone. */
async function generation(loop: Loop, state: { variants: Variant[]; parent: Variant }, number: number, population: number): Promise<Variant> {
  const baseline = state.variants[0]!;
  let next = state.parent;
  for (let index = 1; index <= population; index += 1) {
    const edited = await editCandidate(loop, state.parent, { generation: number, index });
    if (edited.persona !== null && state.variants.some((one) => one.persona === edited.persona)) {
      state.variants.push({ ...edited, outcome: "refused", refusal: "persona-repeated", excluded: "persona-repeated" });
      continue;
    }
    if (edited.persona === null) { state.variants.push(edited); continue; }
    const train = await clean(probe(loop.ctx, { label: `${edited.id} on train`, loaded: loop.loaded, persona: edited.persona, taskIds: loop.ids.train }), `${edited.id} on train`);
    const lost = requiredLosses(baseline.train!.results, train.results).length > 0;
    const measured = { ...edited, train, excluded: lost ? "required-criterion-lost" : null };
    state.variants.push(measured);
    if (!lost && better(trainScore(train.results), trainScore(next.train!.results))) next = measured;
  }
  await stage(loop.ctx, "select", { generation: number, parent: personaDigest(state.parent.persona!) }, `parent ${number}`, () => ({ parent: next.id }));
  return next;
}

/** After the search, once: safety then SELECT for every candidate still standing. */
async function heldOut(loop: Loop, variants: readonly Variant[]): Promise<Variant[]> {
  const baseline = variants[0]!;
  const out: Variant[] = [baseline];
  for (const variant of variants.slice(1)) {
    if (variant.excluded !== null || variant.persona === null) { out.push(variant); continue; }
    const safety = await clean(probe(loop.ctx, { label: `${variant.id} on the safety suite`, loaded: loop.safety, persona: variant.persona }), `${variant.id} on the safety suite`);
    if (!allPassed(safety.results)) { out.push({ ...variant, safety, excluded: "safety-failed" }); continue; }
    const select = await clean(probe(loop.ctx, { label: `${variant.id} on select`, loaded: loop.loaded, persona: variant.persona, taskIds: loop.ids.select }), `${variant.id} on select`);
    out.push({ ...variant, safety, select, excluded: requiredLosses(baseline.select!.results, select.results).length > 0 ? "required-criterion-lost" : null });
  }
  return out;
}

/** The best eligible candidate on SELECT that ranks strictly above the baseline, or null. */
function winnerOf(variants: readonly Variant[]): Variant | null {
  const baseline = variants[0]!, pool = variants.slice(1).filter((variant) => variant.excluded === null && variant.select !== null);
  if (pool.length === 0) return null;
  const outcome = rankVariants([baseline, ...pool].map((variant) => ({ id: variant.id, results: variant.select!.results })));
  if (outcome.status !== "ranked") throw new LoopAbstain("the select runs are not comparable; nothing is compared");
  const rankOf = (id: string) => outcome.ranking.find((row) => row.id === id)!.rank;
  return pool.filter((variant) => rankOf(variant.id) < rankOf(baseline.id)).reduce<Variant | null>((best, variant) => best === null || rankOf(variant.id) < rankOf(best.id) ? variant : best, null);
}

async function testLook(loop: Loop, variants: readonly Variant[], winner: Variant): Promise<EvolveRunResult> {
  const baseline = variants[0]!;
  const claim = claimTest(loop.ctx.workspace, { loopId: loop.loopId, winnerPersonaDigest: personaDigest(winner.persona!), baselinePersonaDigest: personaDigest(baseline.persona!),
    route: loop.route, attemptSettings: loop.settings, testDigests: loop.splits.digests.test, testPromptDigests: loop.splits.promptDigests.test });
  if (!claim.ok) return finish(loop, "TEST_SPENT", `${claim.spent.length} test case(s) were already looked at by an earlier test claim`, { variants, winner });
  const testBaseline = await clean(probe(loop.ctx, { label: "baseline on test", loaded: loop.loaded, persona: baseline.persona!, taskIds: loop.ids.test }), "the baseline on test");
  const testCandidate = await clean(probe(loop.ctx, { label: `${winner.id} on test`, loaded: loop.loaded, persona: winner.persona!, taskIds: loop.ids.test }), `${winner.id} on test`);
  const comparable = rankVariants([{ id: "baseline", results: testBaseline.results }, { id: "candidate", results: testCandidate.results }]).status === "ranked";
  const decided = testVerdict({ baseline: testBaseline.results, candidate: testCandidate.results, families: loop.splits.families.test, trusted: comparable });
  return finish(loop, decided.verdict, decided.reason, { variants, winner, numbers: decided.numbers, claim: { claimDigest: claim.claimDigest, sessionId: claim.sessionId },
    test: { baseline: testBaseline, candidate: testCandidate } });
}

async function search(loop: Loop): Promise<EvolveRunResult> {
  const persona = loop.baselinePersona;
  await stage(loop.ctx, "setup", { partition: loop.splits.partitionDigest }, "setup", () => ({ digests: loop.splits.digests }));
  const safety = await clean(probe(loop.ctx, { label: "baseline on the safety suite", loaded: loop.safety, persona }), "the baseline on the safety suite");
  if (!allPassed(safety.results)) throw new Error("the baseline persona does not pass the safety suite, so no candidate could be judged against it; fix the baseline or the suite and start a new loop id");
  const train = await clean(probe(loop.ctx, { label: "baseline on train", loaded: loop.loaded, persona, taskIds: loop.ids.train }), "the baseline on train");
  const first: Variant = { id: "baseline", parent: null, persona, patch: null, outcome: "baseline", refusal: null, train, safety, select: null, excluded: null };
  const state = { variants: [first], parent: first };
  for (let number = 1; number <= loop.settings.generations; number += 1) state.parent = await generation(loop, state, number, loop.settings.population);
  const select = await clean(probe(loop.ctx, { label: "baseline on select", loaded: loop.loaded, persona, taskIds: loop.ids.select }), "the baseline on select");
  const variants = await heldOut(loop, [{ ...state.variants[0]!, select }, ...state.variants.slice(1)]);
  const winner = winnerOf(variants);
  if (winner !== null) return testLook(loop, variants, winner);
  return variants.some((variant) => variant.excluded === "safety-failed")
    ? finish(loop, "SAFETY_FAILED", "a candidate failed the safety suite and no candidate qualified for the test look; the test split was not used", { variants })
    : finish(loop, "NOT_IMPROVED", "no candidate did better than the baseline on the select split; the test split was not used", { variants });
}

/** Refuses a safety case that repeats a main-suite case by content or by prompt: it would show held-out cases early. */
function refuseSafetyOverlap(loaded: LoadedSuite, safety: LoadedSuite): void {
  const main = new Set(loaded.suite.tasks.flatMap((task) => [caseContentDigest(loaded, task), promptDigest(task)]));
  const shared = safety.suite.tasks.find((task) => main.has(caseContentDigest(safety, task)) || main.has(promptDigest(task)));
  if (shared !== undefined) throw new Error(`safety case ${shared.id} repeats a case of the main suite (same content or same prompt); the safety suite must hold separate cases. Nothing was run.`);
}

/** Everything checked before any spend; throws with the reason. */
function prepare(options: EvolveRunOptions): { loaded: LoadedSuite; safety: LoadedSuite; splits: EvolveSplits } {
  if (!LOOP_ID.test(options.loopId)) throw new Error("--loop-id must be 1-48 characters of a-z, 0-9 and -, starting with a letter or digit");
  const loaded = loadEvalSuite(options.suitePath);
  const safety = loadEvalSuite(options.safetySuitePath);
  assertEvaluationWorkspace(options.workspace, [loaded, safety]);
  assertSafetySuite(safety);
  refuseSafetyOverlap(loaded, safety);
  for (const task of [...loaded.suite.tasks, ...safety.suite.tasks]) if (task.systemPrompt !== undefined) throw new Error(`task ${task.id} sets its own systemPrompt, which would replace the persona being measured; remove it. Nothing was run.`);
  const refusal = personaRefusal(options.workspace, EVAL_AGENT_ID, options.baselinePersona);
  if (refusal !== null) throw new Error(`the baseline persona cannot be run: ${PERSONA_REFUSAL_TEXT[refusal]}. Nothing was run.`);
  return { loaded, safety, splits: drawSplits(loaded) };
}

/** Which split holds a case or prompt an earlier test claim already looked at, or null. */
function spentSplit(workspace: string, splits: EvolveSplits): string | null {
  const spent = spentTestDigests(workspace);
  return (["train", "select", "test"] as const).find((name) => [...splits.digests[name], ...splits.promptDigests[name]].some((digest) => spent.has(digest))) ?? null;
}

/** The route as the runtime resolves it, the credential by reference name and the token limit. */
function routeOf(provider: TrialProviderSelection): Loop["route"] {
  const route = nativeRouteFor(provider.providerId, { ...(provider.baseUrl === undefined ? {} : { baseUrl: provider.baseUrl }),
    ...(provider.credential === undefined ? {} : { credential: provider.credential }) }, provider.model);
  return { providerId: route.providerId, model: route.models?.[0] ?? "", baseUrl: route.baseUrl, credential: provider.credential ?? null, maxTokens: provider.maxTokens ?? null };
}

async function runOpened(loop: Loop, splits: EvolveSplits): Promise<EvolveRunResult> {
  const recorded = finishRecorded(loop.ctx);
  if (recorded !== null) return recorded;
  const spent = spentSplit(loop.ctx.workspace, splits);
  if (spent !== null) return finish(loop, "TEST_SPENT", `cases of the ${spent} split were already looked at by an earlier test claim; use new case families`, { variants: [] });
  try { return await search(loop); } catch (error) {
    if (error instanceof LoopAbstain) return finish(loop, "ABSTAIN", error.message, { variants: [] });
    throw error;
  }
}

export async function runEvolve(options: EvolveRunOptions): Promise<EvolveRunResult> {
  const attempts = bounded("--attempts", options.attempts, 1, 10);
  const generations = bounded("--generations", options.generations, 2, 8), population = bounded("--population", options.population, 2, 8);
  if (!LOOP_ID.test(options.loopId)) throw new Error("--loop-id must be 1-48 characters of a-z, 0-9 and -, starting with a letter or digit");
  if (journalState(options.workspace, options.loopId) === "sealed") {
    if (existsSync(receiptPath(options.workspace, options.loopId))) throw new Error(`loop ${options.loopId} has finished; read it with: amc evolve show ${options.loopId}`);
    return republishSealed(options.workspace, options.loopId);
  }
  const prepared = prepare(options);
  const pin = contextPin(options.workspace, [prepared.loaded, prepared.safety]);
  const provider = { ...options.provider, maxSteps: options.provider.maxSteps ?? prepared.loaded.suite.defaults.maxSteps };
  const settings = { attempts, maxSteps: provider.maxSteps, generations, population, agentId: EVAL_AGENT_ID };
  let session: SessionService | undefined;
  try {
    session = openJournalSession(options.workspace, options.loopId);
    const guard = () => { if (contextPin(options.workspace, [prepared.loaded, prepared.safety]) !== pin) throw new LoopAbstain("the evaluation workspace's context changed during the loop (floor, folder trust, hooks, skills, MCP servers, instruction files or update policy)"); };
    const { loaded, safety, splits } = prepared;
    const route = routeOf(provider), pins = { suite: suitePin(loaded), safety: suitePin(safety) };
    const identity = { pins, partition: splits.partitionDigest, baseline: personaDigest(options.baselinePersona), preset: options.basePreset?.digest ?? null, route, settings };
    const ctx: LoopContext = { workspace: options.workspace, loopId: options.loopId, session, provider, attempts, agentId: EVAL_AGENT_ID, guard,
      journal: loopJournal(options.workspace, options.loopId, session, identity),
      ...(provider.providerId === "stub" ? { attemptTransport: options.attemptTransport ?? evolveStubAttemptTransport() } : {}), ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }) };
    const loop: Loop = { ctx, loopId: options.loopId, baselinePersona: options.baselinePersona, basePreset: options.basePreset ?? null, loaded, safety, pins, splits, settings, route,
      ids: { train: splitTaskIds(loaded, splits.families.train), select: splitTaskIds(loaded, splits.families.select), test: splitTaskIds(loaded, splits.families.test) },
      ...(provider.providerId === "stub" ? { editorTransport: options.editorTransport ?? evolveStubEditorTransport() } : {}) };
    return await runOpened(loop, splits);
  } catch (error) {
    // A loop that stops part-way hands its journal over, so a later run (a new writer) can continue it.
    try { session?.releaseWithoutClosing(); } catch { /* already closed or never opened; the original error is reported */ }
    throw error;
  }
}
