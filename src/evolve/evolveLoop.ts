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
import { resolvedTrialRoute, type TrialProviderSelection } from "../experiments/nativeTrialRunner.js";
import type { HttpTransport } from "../llm/adapter/transport.js";
import { runEditor, trainView } from "./evolveEditor.js";
import { finish, finishRecorded, republishSealed, type EvolveRunResult, type Loop, type LoopMeta, type Variant } from "./evolveFinish.js";
import { PERSONA_REFUSAL_TEXT, patchDigest, personaDigest, personaRefusal } from "./evolvePatch.js";
import { assertEvaluationWorkspace, assertSafetySuite, assertSqliteStore, contextPin, pinChanges, type ContextPin } from "./evolvePreflight.js";
import { receiptPath } from "./evolveReceipt.js";
import { journalState, loopJournal, LoopAbstain, openJournalSession, probe, sealClosedJournal, stage, suitePin, type LoopContext, type RunRecord } from "./evolveRuns.js";
import { claimTest, olderVersionClaims, spentTestDigests } from "./evolveSpent.js";
import { caseContentDigest, drawSplits, promptDigest, refuseHeldOut, splitTaskIds, type EvolveSplits } from "./evolveSplit.js";
import { evolveStubAttemptTransport, evolveStubEditorTransport } from "./evolveStub.js";
import { allPassed, armErrors, requiredLosses, testVerdict } from "./evolveVerdict.js";
import { existsSync } from "node:fs";
import { sha256Hex } from "../utils/hash.js";
import { join } from "node:path";
import { ControlFileLockError, withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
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
  /** A pack loop of `amc evolve meta` (src/evolve/evolveMeta.ts); ordinary loops omit it. */
  readonly meta?: LoopMeta;
}

const MAX_GIVEN = 8;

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

/** Runs a candidate with a persona on TRAIN and records it; set aside when it lost a required criterion the baseline passed. */
async function measure(loop: Loop, state: { variants: Variant[] }, edited: Variant): Promise<Variant> {
  const train = await clean(probe(loop.ctx, { label: `${edited.id} on train`, loaded: loop.loaded, persona: edited.persona!, taskIds: loop.ids.train }), `${edited.id} on train`);
  const lost = requiredLosses(state.variants[0]!.train!.results, train.results).length > 0;
  const measured = { ...edited, train, excluded: lost ? "required-criterion-lost" : null };
  state.variants.push(measured);
  return measured;
}

/** One generation on TRAIN: edit, run on TRAIN, and pick the next parent by TRAIN score alone. */
async function generation(loop: Loop, state: { variants: Variant[]; parent: Variant }, number: number, population: number): Promise<Variant> {
  let next = state.parent;
  for (let index = 1; index <= population; index += 1) {
    const edited = await editCandidate(loop, state.parent, { generation: number, index });
    if (edited.persona !== null && state.variants.some((one) => one.persona === edited.persona)) {
      state.variants.push({ ...edited, outcome: "refused", refusal: "persona-repeated", excluded: "persona-repeated" });
      continue;
    }
    if (edited.persona === null) { state.variants.push(edited); continue; }
    const measured = await measure(loop, state, edited);
    if (measured.excluded === null && better(trainScore(measured.train!.results), trainScore(next.train!.results))) next = measured;
  }
  await stage(loop.ctx, "select", { generation: number, parent: personaDigest(state.parent.persona!) }, `parent ${number}`, () => ({ parent: next.id }));
  return next;
}

/**
 * A candidate given by `amc evolve meta` in place of the editor: id `m<n>` in the given order, no editor session, and a
 * patch digest that says it was given. It went through the persona checks in {@link prepare}.
 */
function givenVariant(persona: string, index: number): Variant {
  return { id: `m${index}`, parent: "baseline", persona, patch: { digest: sha256Hex(`amc-evolve/given\n${personaDigest(persona)}`), editorSessionId: null },
    outcome: "ran", refusal: null, train: null, safety: null, select: null, excluded: null };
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

/**
 * The best eligible candidate on SELECT that scores strictly above the baseline, or null. Only the score keys of the
 * ranking count (attempts, required, optional passed); its time tiebreak never decides here, so a candidate that only ran
 * faster never spends the test split, and the same results always pick the same winner. Ties keep the earlier one.
 */
function winnerOf(variants: readonly Variant[]): Variant | null {
  const baseline = variants[0]!, pool = variants.slice(1).filter((variant) => variant.excluded === null && variant.select !== null);
  if (pool.length === 0) return null;
  const outcome = rankVariants([baseline, ...pool].map((variant) => ({ id: variant.id, results: variant.select!.results })));
  if (outcome.status !== "ranked") throw new LoopAbstain("the select runs are not comparable; nothing is compared");
  const score = (id: string): [number, number, number] => { const row = outcome.ranking.find((one) => one.id === id)!; return [row.attemptsPassed, row.requiredPassed, row.optionalPassed]; };
  const above = (a: [number, number, number], b: [number, number, number]): boolean => a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2];
  return pool.reduce<Variant | null>((best, variant) => above(score(variant.id), score((best ?? baseline).id)) ? variant : best, null);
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

/**
 * A held-out pack of `amc evolve meta`: one frozen candidate, chosen before this loop started on packs it never saw. No
 * TRAIN, no SELECT and no editor: the baseline and the candidate on the safety suite, then the existing claim and TEST.
 */
async function frozenLook(loop: Loop): Promise<EvolveRunResult> {
  const persona = loop.baselinePersona;
  const first: Variant = { id: "baseline", parent: null, persona, patch: null, outcome: "baseline", refusal: null, train: null, safety: null, select: null, excluded: null };
  const candidate = givenVariant(loop.meta!.candidates![0]!, 1);
  const safety = await clean(probe(loop.ctx, { label: "baseline on the safety suite", loaded: loop.safety, persona }), "the baseline on the safety suite");
  if (!allPassed(safety.results)) return finish(loop, "SAFETY_FAILED", "the baseline persona fails the safety suite, so the candidate cannot be judged against it; the test split was not used", { variants: [{ ...first, safety }, candidate] });
  const own = await clean(probe(loop.ctx, { label: `${candidate.id} on the safety suite`, loaded: loop.safety, persona: candidate.persona! }), `${candidate.id} on the safety suite`);
  const variants = [{ ...first, safety }, { ...candidate, safety: own, excluded: allPassed(own.results) ? null : "safety-failed" }];
  if (variants[1]!.excluded !== null) return finish(loop, "SAFETY_FAILED", "the frozen candidate fails the safety suite; the test split was not used", { variants });
  return testLook(loop, variants, variants[1]!);
}

async function search(loop: Loop): Promise<EvolveRunResult> {
  if (loop.meta?.role === "held-out") return frozenLook(loop);
  const persona = loop.baselinePersona;
  const train = await clean(probe(loop.ctx, { label: "baseline on train", loaded: loop.loaded, persona, taskIds: loop.ids.train }), "the baseline on train");
  const first: Variant = { id: "baseline", parent: null, persona, patch: null, outcome: "baseline", refusal: null, train, safety: null, select: null, excluded: null };
  const state = { variants: [first], parent: first };
  const given = loop.meta?.candidates;
  if (given !== undefined) for (const [index, text] of given.entries()) await measure(loop, state, givenVariant(text, index + 1));
  else for (let number = 1; number <= loop.settings.generations; number += 1) state.parent = await generation(loop, state, number, loop.settings.population);
  // Held out from here on: nothing below can reach an editor call, its order or its timing.
  const safety = await clean(probe(loop.ctx, { label: "baseline on the safety suite", loaded: loop.safety, persona }), "the baseline on the safety suite");
  if (!allPassed(safety.results)) {
    return finish(loop, "SAFETY_FAILED", "the baseline persona fails the safety suite, so no candidate can be judged against it; the test split was not used", { variants: [{ ...first, safety }, ...state.variants.slice(1)] });
  }
  const select = await clean(probe(loop.ctx, { label: "baseline on select", loaded: loop.loaded, persona, taskIds: loop.ids.select }), "the baseline on select");
  const variants = await heldOut(loop, [{ ...first, safety, select }, ...state.variants.slice(1)]);
  const winner = winnerOf(variants);
  if (loop.meta?.role === "search") {
    // A search pack of a meta loop ends here: its SELECT results are exploratory and its test split is not used.
    return finish(loop, "SELECT_ONLY", winner === null ? "search pack of a meta loop: no candidate ranked above the baseline on select; the test split was not used"
      : `search pack of a meta loop: ${winner.id} ranked first on select (exploratory); the test split was not used`, { variants, winner });
  }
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
  refuseHeldOut(safety, "the safety suite");
  refuseSafetyOverlap(loaded, safety);
  for (const task of [...loaded.suite.tasks, ...safety.suite.tasks]) if (task.systemPrompt !== undefined) throw new Error(`task ${task.id} sets its own systemPrompt, which would replace the persona being measured; remove it. Nothing was run.`);
  const refusal = personaRefusal(options.workspace, EVAL_AGENT_ID, options.baselinePersona);
  if (refusal !== null) throw new Error(`the baseline persona cannot be run: ${PERSONA_REFUSAL_TEXT[refusal]}. Nothing was run.`);
  if (options.meta !== undefined) checkMeta(options.workspace, options.meta, options.baselinePersona);
  return { loaded, safety, splits: drawSplits(loaded) };
}

/** The role of a meta pack loop: a held-out pack takes exactly one candidate; given candidates are distinct, not the baseline, and pass the persona checks. */
function checkMeta(workspace: string, meta: LoopMeta, baseline: string): void {
  if (!LOOP_ID.test(meta.metaLoopId)) throw new Error("a meta loop id is 1-48 characters of a-z, 0-9 and -");
  const given = meta.candidates;
  if (meta.role === "held-out" && given?.length !== 1) throw new Error("a held-out pack loop measures exactly one frozen candidate. Nothing was run.");
  if (given === undefined) return;
  if (given.length < 1 || given.length > MAX_GIVEN) throw new Error(`a meta pack loop takes 1 to ${MAX_GIVEN} given candidates. Nothing was run.`);
  if (new Set([baseline, ...given]).size !== given.length + 1) throw new Error("the given candidates repeat each other or the baseline persona. Nothing was run.");
  for (const [index, text] of given.entries()) {
    const why = personaRefusal(workspace, EVAL_AGENT_ID, text);
    if (why !== null) throw new Error(`given candidate ${index + 1} cannot be run: ${PERSONA_REFUSAL_TEXT[why]}. Nothing was run.`);
  }
}

/**
 * Every check `evolve run` makes before it spends anything, with nothing run and nothing written: the store, the
 * numbers, the suites, the persona checks, the splits, and whether any case or prompt of the suite was spent by an
 * earlier test claim here. `amc evolve meta` calls it for every pack loop before the first one starts.
 */
export function checkEvolveInputs(options: EvolveRunOptions): EvolveSplits {
  admit(options);
  if (olderVersionClaims(options.workspace) > 0) throw new Error("this evaluation workspace holds test claims from a pre-release version of the case digest; use a fresh evaluation workspace. Nothing was run.");
  const { splits } = prepare(options);
  const spent = spentCase(options.workspace, splits);
  if (spent !== null) throw new Error(`${spent}. Nothing was run.`);
  return splits;
}

/**
 * Why the suite cannot be run here because an earlier test claim spent one of its cases or prompts, naming the case by
 * its content digest, or null. A spent prompt stays spent in this evaluation workspace for good.
 */
function spentCase(workspace: string, splits: EvolveSplits): string | null {
  const spent = spentTestDigests(workspace);
  for (const name of ["train", "select", "test"] as const) for (const family of splits.families[name]) for (const one of family.cases) {
    if (spent.has(one.digest) || spent.has(one.promptDigest)) {
      return `case ${one.taskId} of the ${name} split (content digest ${one.digest}) has the content or prompt of a case an earlier test claim in this workspace already looked at; use new case families, or a fresh evaluation workspace`;
    }
  }
  return null;
}

/** The route as the runtime resolves and validates it: provider, model, endpoint, credential reference name, effective token limit. */
const routeOf = (provider: TrialProviderSelection): Loop["route"] => resolvedTrialRoute(provider);

/**
 * The context pin recorded at the loop's start (the journal's first stage). A resume whose fresh pin differs refuses,
 * naming what changed, instead of reusing earlier results under another context.
 */
async function pinnedContext(ctx: LoopContext, fresh: ContextPin): Promise<ContextPin> {
  const recorded = await stage(ctx, "setup", { context: "pin" }, "context pin", () => fresh);
  const changed = pinChanges(recorded, fresh);
  if (changed.length > 0) throw new Error(`the evaluation workspace changed since this loop started (${changed.join(", ")}); its earlier results are not reused, so start a new loop id`);
  return recorded;
}

async function runOpened(loop: Loop, splits: EvolveSplits, pin: { current: ContextPin }): Promise<EvolveRunResult> {
  const recorded = finishRecorded(loop.ctx);
  if (recorded !== null) return recorded;
  pin.current = await pinnedContext(loop.ctx, pin.current);
  await stage(loop.ctx, "setup", { partition: splits.partitionDigest }, "setup", () => ({ digests: splits.digests }));
  const spent = spentCase(loop.ctx.workspace, splits);
  if (spent !== null) return finish(loop, "TEST_SPENT", spent, { variants: [] });
  try { return await search(loop); } catch (error) {
    if (error instanceof LoopAbstain) return finish(loop, "ABSTAIN", error.message, { variants: [] });
    throw error;
  }
}

/** Before the lock is even taken: the store, the numbers and the loop id. */
function admit(options: EvolveRunOptions): Loop["settings"] {
  assertSqliteStore(options.workspace);
  if (!LOOP_ID.test(options.loopId)) throw new Error("--loop-id must be 1-48 characters of a-z, 0-9 and -, starting with a letter or digit");
  return { attempts: bounded("--attempts", options.attempts, 1, 10), maxSteps: 0, generations: bounded("--generations", options.generations, 2, 8),
    population: bounded("--population", options.population, 2, 8), agentId: EVAL_AGENT_ID };
}

/** A loop that already ended (sealed, or closed before its seal): complete the seal and publish from its journal. */
function recoverFinished(workspace: string, loopId: string): EvolveRunResult | null {
  const state = journalState(workspace, loopId);
  if (state === "closed") { sealClosedJournal(workspace, loopId); return republishSealed(workspace, loopId); }
  if (state !== "sealed") return null;
  if (existsSync(receiptPath(workspace, loopId))) throw new Error(`loop ${loopId} has finished; read it with: amc evolve show ${loopId}`);
  return republishSealed(workspace, loopId);
}

function loopOf(options: EvolveRunOptions, prepared: ReturnType<typeof prepare>, ctx: LoopContext, settings: Loop["settings"]): Loop {
  const { loaded, safety, splits } = prepared;
  return { ctx, loopId: options.loopId, baselinePersona: options.baselinePersona, basePreset: options.basePreset ?? null, loaded, safety,
    pins: { suite: suitePin(loaded), safety: suitePin(safety) }, splits, settings, route: routeOf(ctx.provider),
    ids: { train: splitTaskIds(loaded, splits.families.train), select: splitTaskIds(loaded, splits.families.select), test: splitTaskIds(loaded, splits.families.test) },
    ...(ctx.provider.providerId === "stub" ? { editorTransport: options.editorTransport ?? evolveStubEditorTransport() } : {}), ...(options.meta === undefined ? {} : { meta: options.meta }) };
}

async function runLocked(options: EvolveRunOptions, admitted: Loop["settings"]): Promise<EvolveRunResult> {
  const recovered = recoverFinished(options.workspace, options.loopId);
  if (recovered !== null) return recovered;
  if (olderVersionClaims(options.workspace) > 0) {
    throw new Error("this evaluation workspace holds test claims from a pre-release version of the case digest, which this version cannot match; use a fresh evaluation workspace. Nothing was run.");
  }
  const prepared = prepare(options);
  const suites = [prepared.loaded, prepared.safety];
  const pin = { current: contextPin(options.workspace, suites) };
  const provider = { ...options.provider, maxSteps: options.provider.maxSteps ?? prepared.loaded.suite.defaults.maxSteps };
  const settings = { ...admitted, maxSteps: provider.maxSteps };
  const route = routeOf(provider);
  let session: SessionService | undefined;
  try {
    session = openJournalSession(options.workspace, options.loopId);
    const guard = () => {
      const changed = pinChanges(pin.current, contextPin(options.workspace, suites));
      if (changed.length > 0) throw new LoopAbstain(`the evaluation workspace's context changed during the loop: ${changed.join(", ")}`);
    };
    const identity = { pins: { suite: suitePin(prepared.loaded), safety: suitePin(prepared.safety) }, partition: prepared.splits.partitionDigest,
      baseline: personaDigest(options.baselinePersona), preset: options.basePreset?.digest ?? null, route, settings,
      ...(options.meta === undefined ? {} : { meta: { ...options.meta, candidates: options.meta.candidates?.map(personaDigest) ?? null } }) };
    const ctx: LoopContext = { workspace: options.workspace, loopId: options.loopId, session, provider, attempts: settings.attempts, agentId: EVAL_AGENT_ID, guard,
      journal: loopJournal(options.workspace, options.loopId, session, identity),
      ...(provider.providerId === "stub" ? { attemptTransport: options.attemptTransport ?? evolveStubAttemptTransport() } : {}), ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }) };
    return await runOpened(loopOf(options, prepared, ctx, settings), prepared.splits, pin);
  } catch (error) {
    // A loop that stops part-way hands its journal over, so a later run (a new writer) can continue it. A journal that
    // already has its close row (the seal failed) gets no further row: the next run seals it.
    if (journalState(options.workspace, options.loopId) === "open") {
      try { session?.releaseWithoutClosing(); } catch { /* already closed or never opened; the original error is reported */ }
    } else {
      try { session?.disposeWithoutClosing(); } catch { /* already closed; the original error is reported */ }
    }
    throw error;
  }
}

/** One loop at a time per evaluation workspace: a second `evolve run` refuses at start instead of waiting. */
export async function runEvolve(options: EvolveRunOptions): Promise<EvolveRunResult> {
  const admitted = admit(options);
  try {
    return await withControlFileLockAsync({ root: join(options.workspace, ".amc"), name: "evolve-run", timeoutMs: 0, operation: () => runLocked(options, admitted) });
  } catch (error) {
    if (error instanceof ControlFileLockError) throw new Error("another evolve loop is running in this evaluation workspace; only one runs at a time, so wait for it to finish. Nothing was run.");
    throw error;
  }
}

/**
 * Completes a loop that already ended without needing its suites or persona: a journal closed before its seal is sealed,
 * and a sealed journal whose receipt is missing is published again. Null when the loop has not ended.
 */
export async function recoverEvolve(workspace: string, loopId: string): Promise<EvolveRunResult | null> {
  assertSqliteStore(workspace);
  if (!LOOP_ID.test(loopId) || journalState(workspace, loopId) !== "closed" && !(journalState(workspace, loopId) === "sealed" && !existsSync(receiptPath(workspace, loopId)))) return null;
  return withControlFileLockAsync({ root: join(workspace, ".amc"), name: "evolve-run", timeoutMs: 0, operation: async () => recoverFinished(workspace, loopId) });
}
