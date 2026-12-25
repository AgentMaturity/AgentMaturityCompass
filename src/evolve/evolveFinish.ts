/**
 * HP-37: how an evolution loop ends. The receipt body is recorded as the journal's final stage, the journal is sealed,
 * and only then is the signed receipt written from that recorded body. A retry after a crash between the steps rebuilds
 * the same receipt from the journal (Ed25519 signatures are deterministic), so a finished verdict is never replaced.
 */
import type { LoadedSuite } from "../eval/suiteLoader.js";
import type { HttpTransport } from "../llm/adapter/transport.js";
import { amcVersion } from "../version.js";
import { personaDigest } from "./evolvePatch.js";
import { evolutionScopeNote, writeReceipt, type EvolveReceiptBody, type EvolveRoute, type RunRef, type VariantSummary } from "./evolveReceipt.js";
import { FINAL_STAGE, journalHead, journalSessionId, readJournal, stage, type LoopContext, type RunRecord } from "./evolveRuns.js";
import type { EvolveSplits } from "./evolveSplit.js";
import { allPassed, type EvolveVerdict, type TestNumbers } from "./evolveVerdict.js";

export interface Variant {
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

export interface Loop {
  readonly ctx: LoopContext;
  readonly loopId: string;
  readonly baselinePersona: string;
  readonly basePreset: { readonly id: string; readonly digest: string } | null;
  readonly loaded: LoadedSuite;
  readonly safety: LoadedSuite;
  readonly pins: { readonly suite: string; readonly safety: string };
  readonly splits: EvolveSplits;
  readonly ids: { readonly train: string[]; readonly select: string[]; readonly test: string[] };
  readonly settings: EvolveReceiptBody["attemptSettings"];
  readonly route: EvolveRoute;
  readonly editorTransport?: HttpTransport;
  /** A pack loop of `amc evolve meta`: its role, and the candidates given in place of the editor (src/evolve/evolveMeta.ts). */
  readonly meta?: LoopMeta;
}

export interface LoopMeta { readonly metaLoopId: string; readonly role: "search" | "held-out"; readonly candidates?: readonly string[] }

export interface EvolveRunResult { readonly verdict: EvolveVerdict; readonly reason: string; readonly receiptPath: string; readonly receipt: EvolveReceiptBody }

export interface Ending {
  readonly variants: readonly Variant[];
  readonly winner?: Variant | null;
  readonly numbers?: TestNumbers | null;
  readonly claim?: { readonly claimDigest: string; readonly sessionId: string } | null;
  readonly test?: { readonly baseline: RunRecord; readonly candidate: RunRecord } | null;
}

const ref = (run: RunRecord | null | undefined): RunRef | null => run ? { runId: run.runId, resultsSha256: run.resultsSha256, retries: run.retries } : null;
const passRate = (run: RunRecord | null): number | null => run === null || run.results.summary.attempts === 0 ? null : run.results.summary.passes / run.results.summary.attempts;
const safetyPassed = (run: RunRecord | null): boolean | null => run === null ? null : run.verified && allPassed(run.results);

/** One line per variant; an ABSTAIN receipt carries no pass rates for any split (nothing is compared). */
function summary(variant: Variant, abstain: boolean): VariantSummary {
  return { id: variant.id, parent: variant.parent, personaDigest: variant.persona === null ? null : personaDigest(variant.persona), patchDigest: variant.patch?.digest ?? null,
    outcome: variant.outcome, refusal: variant.refusal, trainPassRate: abstain ? null : passRate(variant.train), selectPassRate: abstain ? null : passRate(variant.select),
    safetyPassed: safetyPassed(variant.safety), excluded: variant.excluded, runs: { train: ref(variant.train), safety: ref(variant.safety), select: ref(variant.select) } };
}

function receiptBody(loop: Loop, verdict: EvolveVerdict, reason: string, end: Ending, head: string | null): EvolveReceiptBody {
  const winner = end.winner ?? null;
  return { schema: "amc.evolve-receipt/v1", loopId: loop.loopId, createdAt: Date.now(), amcVersion, isolation: "same-user", unpinnedInputs: ["clock"], note: evolutionScopeNote(loop.route.providerId),
    verdict, reason, numbers: verdict === "ABSTAIN" ? null : end.numbers ?? null,
    baseline: { personaDigest: personaDigest(loop.baselinePersona), preset: loop.basePreset },
    candidate: winner === null || winner.persona === null || winner.patch === null ? null
      : { id: winner.id, personaDigest: personaDigest(winner.persona), persona: winner.persona, patchDigest: winner.patch.digest, editorSessionId: winner.patch.editorSessionId },
    corpus: { suiteId: loop.loaded.suite.suiteId, suitePin: loop.pins.suite, partitionDigest: loop.splits.partitionDigest, digests: loop.splits.digests, promptDigests: loop.splits.promptDigests,
      testFamilies: loop.splits.families.test.map((family) => [...family.taskIds]) },
    testClaim: end.claim ?? null,
    safety: { suitePin: loop.pins.safety, baselineRun: ref(end.variants[0]?.safety), candidateRun: ref(winner?.safety), candidatePassed: winner ? safetyPassed(winner.safety) : null },
    route: loop.route, attemptSettings: loop.settings,
    testRuns: end.test ? { baseline: ref(end.test.baseline)!, candidate: ref(end.test.candidate)! } : null,
    variants: end.variants.map((variant) => summary(variant, verdict === "ABSTAIN")), journal: { sessionId: journalSessionId(loop.loopId), lastStageEventHash: head },
    ...(loop.meta === undefined ? {} : { meta: { metaLoopId: loop.meta.metaLoopId, role: loop.meta.role, given: loop.meta.candidates !== undefined } }) };
}

function published(workspace: string, body: EvolveReceiptBody): EvolveRunResult {
  return { verdict: body.verdict, reason: body.reason, receiptPath: writeReceipt(workspace, body), receipt: body };
}

/** Records the receipt body as the final stage, seals the journal, then writes the signed receipt from the recorded body. */
export async function finish(loop: Loop, verdict: EvolveVerdict, reason: string, end: Ending): Promise<EvolveRunResult> {
  const head = journalHead(loop.ctx.session);
  const body = await stage(loop.ctx, "plan", FINAL_STAGE, "receipt", () => receiptBody(loop, verdict, reason, end, head));
  loop.ctx.session.close({ reason: "evolve loop finished" });
  return published(loop.ctx.workspace, body);
}

/** A loop whose final stage is already recorded (a crash before sealing): seal and publish what was recorded. */
export function finishRecorded(ctx: LoopContext): EvolveRunResult | null {
  const body = ctx.journal.completed(ctx.journal.stageKey("plan", FINAL_STAGE)) as EvolveReceiptBody | undefined;
  if (body === undefined) return null;
  ctx.session.close({ reason: "evolve loop finished" });
  return published(ctx.workspace, body);
}

/** A sealed loop whose receipt was never written (a crash after sealing): rebuild it from the sealed journal. */
export function republishSealed(workspace: string, loopId: string): EvolveRunResult {
  const body = readJournal(workspace, loopId).final as EvolveReceiptBody | null;
  if (body === null) throw new Error(`loop ${loopId} is sealed but recorded no receipt; start a new loop id`);
  return published(workspace, body);
}
