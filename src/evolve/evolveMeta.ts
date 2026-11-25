/**
 * HP-39: `amc evolve meta`, tuning one shared persona (the blueprint) across several packs and measuring it on held-out
 * packs the search never saw. Experimental and unproven: no real-provider run of it exists, and every meta receipt says
 * so (`experimental: true`).
 *
 * It is a thin orchestrator over the existing loop (src/evolve/evolveLoop.ts). Every model call and every run happens
 * inside an ordinary pack loop with its own journal, spent tracking, context pin and signed receipt, in this order:
 * 1. propose (skipped when candidates are given): the editor loop on each search pack, ending after SELECT
 *    (`SELECT_ONLY`, no claim, no TEST). The pool is each receipt's SELECT winner, one per pack at most.
 * 2. measure: one loop per search pack with the whole pool given in place of the editor, ending after SELECT. The
 *    winner is chosen by {@link SELECTION_RULE} from these receipts alone.
 * 3. test: one loop per held-out pack with the winner frozen: safety, the existing TEST claim, TEST, sign test.
 * The first pack loop that abstains, is spent or fails safety stops the meta loop with that verdict. The meta receipt is
 * a pure function of the verified pack receipts (`walk`), so verification recomputes all of it from them.
 */
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { getPublicKeyHistory, getSigningKey, getSigningPublicKeyPem, signHexDigest, verifyHexDigestAny } from "../crypto/keys.js";
import { signTestPValue } from "../experiments/stats.js";
import { readFileBounded } from "../utils/boundedRead.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { amcVersion } from "../version.js";
import { personaDigest } from "./evolvePatch.js";
import type { EvolveReceipt, EvolveRoute } from "./evolveReceipt.js";
import { verifyEvolveReceipt } from "./evolveVerify.js";
import { ALPHA, MIN_DISCORDANT, type EvolveVerdict, type TestNumbers } from "./evolveVerdict.js";

const META_SCHEMA = "amc.evolve-meta-receipt/v1";
/** Short enough that a pack loop id (`<meta>-b8`) stays within the 48 characters of a loop id. */
export const META_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_META_BYTES = 4 * 1024 * 1024;
const META_NOTE = "Experimental and unproven: meta-evolve has never been run on real suites, and no benefit of it has been measured. Only stub workflows can be run.";
const SELECTION_RULE = "mean of the per-pack select pass rates, each search pack weighted equally; a candidate set aside in any search pack is not eligible; "
  + "the mean must exceed the baseline's; ties go to the smaller persona digest; select results are exploratory, never evidence";
const REGRESSION_RULE = "a held-out pack regresses when its candidate lost a required criterion the baseline passed, or lost more test families than it won";
/** Regressions allowed among the held-out packs: none, the existing loop's own rule applied per pack. */
const REGRESSION_TOLERANCE = 0;
/** The most discordant pairs the existing exact sign test takes (src/experiments/stats.ts). */
const MAX_EXACT = 1000;

export interface MetaPack { readonly suiteId: string; readonly packDigest: string }
type Phase = "propose" | "measure" | "test";
interface PackRef { readonly loopId: string; readonly phase: Phase; readonly pack: number; readonly receiptDigest: string; readonly verdict: EvolveVerdict; readonly numbers: TestNumbers | null }
interface HeldOutAggregate { readonly packs: number; readonly families: number; readonly discordant: number; readonly wins: number; readonly losses: number; readonly ties: number;
  readonly pValue: number | null; readonly regressions: readonly string[] }
interface SearchAggregate { readonly baselineMean: number | null; readonly candidates: ReadonlyArray<{ readonly personaDigest: string; readonly mean: number | null }> }

/** What the meta loop decided: everything in the receipt that is recomputed from the pack receipts. */
interface Outcome {
  readonly verdict: Exclude<EvolveVerdict, "SELECT_ONLY">;
  readonly reason: string;
  readonly loops: readonly PackRef[];
  readonly pool: ReadonlyArray<{ readonly personaDigest: string; readonly persona: string }>;
  readonly search: SearchAggregate | null;
  readonly candidate: { readonly personaDigest: string; readonly persona: string } | null;
  readonly heldOut: HeldOutAggregate | null;
}

export interface MetaPlan {
  readonly metaId: string;
  readonly searchPacks: readonly MetaPack[];
  readonly heldOutPacks: readonly MetaPack[];
  readonly baseline: { readonly personaDigest: string; readonly preset: { readonly id: string; readonly digest: string } | null };
  readonly route: EvolveRoute;
  /** The safety suite's pin and the attempts per case, the same in every pack loop. */
  readonly measured: { readonly safetySuitePin: string; readonly attempts: number };
  /** Candidates given in place of the editor (`--candidate-file`), or null. */
  readonly given: readonly string[] | null;
}

export interface MetaReceiptBody extends Outcome {
  readonly schema: typeof META_SCHEMA;
  readonly metaId: string;
  readonly createdAt: number;
  readonly amcVersion: string;
  readonly experimental: true;
  readonly note: string;
  readonly isolation: "same-user";
  readonly rules: { readonly selection: string; readonly regression: string; readonly regressionTolerance: number; readonly alpha: number; readonly minDiscordant: number };
  readonly baseline: MetaPlan["baseline"];
  readonly route: EvolveRoute;
  readonly measured: MetaPlan["measured"];
  readonly candidateSource: "editor" | "given";
  readonly searchPacks: readonly MetaPack[];
  readonly heldOutPacks: readonly MetaPack[];
}
interface MetaReceipt extends MetaReceiptBody { readonly signature: { readonly digestSha256: string; readonly signature: string; readonly publicKeyPem: string } }

/** One pack loop the walk asks for: its id, phase, pack and the candidates it is given. */
export interface PackSpec { readonly loopId: string; readonly phase: Phase; readonly pack: number; readonly role: "search" | "held-out"; readonly candidates?: readonly string[] }
/** Runs the pack loop or reads its finished receipt; returns a receipt that already verified against its evidence. */
type PackStep = (spec: PackSpec) => Promise<EvolveReceipt>;

export const metaReceiptPath = (workspace: string, metaId: string): string => join(workspace, ".amc", "evolve-meta", metaId, "receipt.json");
const byDigest = (texts: readonly string[]): string[] => [...new Map(texts.map((text) => [personaDigest(text), text])).entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, text]) => text);

/** Refuses a pack receipt that is not the loop the walk asked for. */
function checkPackReceipt(plan: MetaPlan, spec: PackSpec, receipt: EvolveReceipt): void {
  const packs = spec.role === "held-out" ? plan.heldOutPacks : plan.searchPacks;
  const meta = receipt.meta;
  const wrong = receipt.loopId !== spec.loopId ? "it names another loop"
    : meta === undefined || meta.metaLoopId !== plan.metaId || meta.role !== spec.role || meta.given !== (spec.candidates !== undefined) ? "it is not this meta loop's pack loop in this role"
    : receipt.corpus.suitePin !== packs[spec.pack]?.packDigest ? "it measured another pack"
    : receipt.baseline.personaDigest !== plan.baseline.personaDigest || canonicalize(receipt.baseline.preset) !== canonicalize(plan.baseline.preset) ? "it measured another baseline"
    : canonicalize(receipt.route) !== canonicalize(plan.route) ? "it ran on another route"
    : receipt.safety.suitePin !== plan.measured.safetySuitePin || receipt.attemptSettings.attempts !== plan.measured.attempts ? "it ran with another safety suite or number of attempts"
    : spec.candidates !== undefined && receipt.variants.length > 0
      && canonicalize(receipt.variants.slice(1).map((variant) => variant.personaDigest)) !== canonicalize(spec.candidates.map(personaDigest)) ? "it measured other candidates"
    : null;
  if (wrong !== null) throw new Error(`pack loop ${spec.loopId} does not belong to this meta loop as planned (${wrong}); use a new meta id`);
}

/** The verdict that stops the meta loop at this pack receipt, or null when the walk goes on. */
function stopAt(spec: PackSpec, receipt: EvolveReceipt): Outcome["verdict"] | null {
  if (receipt.verdict === "ABSTAIN" || receipt.verdict === "TEST_SPENT" || receipt.verdict === "SAFETY_FAILED") return receipt.verdict;
  if ((receipt.verdict === "SELECT_ONLY") !== (spec.role === "search")) throw new Error(`pack loop ${spec.loopId} ended with ${receipt.verdict}, which its role cannot give`);
  return null;
}

/** Per pool candidate, the mean SELECT pass rate over the search packs (null when set aside in any), and the winner. */
function searchAggregate(pool: readonly string[], measured: readonly EvolveReceipt[]): { search: SearchAggregate; winner: string | null } {
  const mean = (rates: ReadonlyArray<number | null>): number | null => rates.some((rate) => rate === null) ? null : (rates as number[]).reduce((sum, rate) => sum + rate, 0) / rates.length;
  const baselineMean = mean(measured.map((receipt) => receipt.variants.find((variant) => variant.id === "baseline")?.selectPassRate ?? null));
  const candidates = pool.map((text) => {
    const digest = personaDigest(text);
    return { personaDigest: digest, mean: mean(measured.map((receipt) => {
      const variant = receipt.variants.find((one) => one.id !== "baseline" && one.personaDigest === digest);
      return variant === undefined || variant.excluded !== null ? null : variant.selectPassRate;
    })) };
  });
  let winner: string | null = null, best = baselineMean;
  for (const [index, one] of candidates.entries()) if (one.mean !== null && best !== null && one.mean > best) { best = one.mean; winner = pool[index]!; }
  return { search: { baselineMean, candidates }, winner };
}

/** The held-out aggregate: family pairs summed over the packs (the packs share no case), one sign test, and the regressions. */
export function heldOutAggregate(refs: readonly PackRef[]): HeldOutAggregate | null {
  if (refs.some((ref) => ref.numbers === null)) return null;
  const sum = (key: "families" | "wins" | "losses" | "ties") => refs.reduce((total, ref) => total + ref.numbers![key], 0);
  const wins = sum("wins"), losses = sum("losses");
  return { packs: refs.length, families: sum("families"), discordant: wins + losses, wins, losses, ties: sum("ties"),
    pValue: wins + losses === 0 || wins + losses > MAX_EXACT ? null : signTestPValue(wins + losses, wins),
    regressions: refs.filter((ref) => ref.numbers!.requiredLosses > 0 || ref.numbers!.losses > ref.numbers!.wins).map((ref) => ref.loopId) };
}

/** The meta verdict from the held-out aggregate; a gain only when no pack regressed beyond the tolerance and the sign test passes. */
export function heldOutVerdict(aggregate: HeldOutAggregate | null): { verdict: Outcome["verdict"]; reason: string } {
  if (aggregate === null) return { verdict: "ABSTAIN", reason: "a held-out pack receipt carries no numbers; nothing is compared" };
  if (aggregate.discordant > MAX_EXACT) return { verdict: "ABSTAIN", reason: `${aggregate.discordant} held-out test families differ, more than the ${MAX_EXACT} the exact sign test takes; nothing is compared` };
  if (aggregate.regressions.length > REGRESSION_TOLERANCE) return { verdict: "NOT_IMPROVED", reason: `held-out pack loop(s) ${aggregate.regressions.join(", ")} regressed (${REGRESSION_RULE})` };
  if (aggregate.discordant < MIN_DISCORDANT) return { verdict: "INCONCLUSIVE", reason: `only ${aggregate.discordant} held-out test families differ; at least ${MIN_DISCORDANT} are needed` };
  return aggregate.pValue !== null && aggregate.pValue <= ALPHA ? { verdict: "IMPROVED", reason: `held-out sign test p = ${aggregate.pValue.toFixed(4)} <= ${ALPHA}, and no held-out pack regressed` }
    : { verdict: "NOT_IMPROVED", reason: `held-out sign test p = ${(aggregate.pValue ?? 1).toFixed(4)} > ${ALPHA}` };
}

/** The meta loop's decisions, from pack receipts alone; the run and the verification both walk through here. */
export async function walk(plan: MetaPlan, step: PackStep): Promise<Outcome> {
  const loops: PackRef[] = [];
  let pool: string[] = [], search: SearchAggregate | null = null;
  const take = async (spec: PackSpec): Promise<{ receipt: EvolveReceipt; stop: Outcome["verdict"] | null }> => {
    const receipt = await step(spec);
    checkPackReceipt(plan, spec, receipt);
    loops.push({ loopId: spec.loopId, phase: spec.phase, pack: spec.pack, receiptDigest: receipt.signature.digestSha256, verdict: receipt.verdict, numbers: receipt.numbers });
    return { receipt, stop: stopAt(spec, receipt) };
  };
  const end = (verdict: Outcome["verdict"], reason: string, more: Partial<Outcome> = {}): Outcome =>
    ({ verdict, reason, loops, pool: pool.map((persona) => ({ personaDigest: personaDigest(persona), persona })), search: verdict === "ABSTAIN" ? null : search, candidate: null, heldOut: null, ...more });
  const stopped = (spec: PackSpec, verdict: Outcome["verdict"]) => end(verdict, `pack loop ${spec.loopId} ended with ${verdict}; the meta loop stopped there${spec.role === "search" ? " and the held-out packs were not used" : ""}`);

  if (plan.given !== null) pool = byDigest(plan.given).filter((text) => personaDigest(text) !== plan.baseline.personaDigest);
  else {
    const found: string[] = [];
    for (const pack of plan.searchPacks.keys()) {
      const spec: PackSpec = { loopId: `${plan.metaId}-a${pack + 1}`, phase: "propose", pack, role: "search" };
      const { receipt, stop } = await take(spec);
      if (stop !== null) return stopped(spec, stop);
      if (receipt.candidate !== null) found.push(receipt.candidate.persona);
    }
    pool = byDigest(found).filter((text) => personaDigest(text) !== plan.baseline.personaDigest);
    if (pool.length === 0) return end("NOT_IMPROVED", "no search pack produced a candidate that ranked above the baseline on select; the held-out packs were not used");
  }
  const measured: EvolveReceipt[] = [];
  for (const pack of plan.searchPacks.keys()) {
    const spec: PackSpec = { loopId: `${plan.metaId}-b${pack + 1}`, phase: "measure", pack, role: "search", candidates: pool };
    const { receipt, stop } = await take(spec);
    if (stop !== null) return stopped(spec, stop);
    measured.push(receipt);
  }
  const chosen = searchAggregate(pool, measured);
  search = chosen.search;
  if (chosen.winner === null) return end("NOT_IMPROVED", "no candidate beat the baseline on the search packs' select splits by the selection rule; the held-out packs were not used");
  const tested: PackRef[] = [];
  for (const pack of plan.heldOutPacks.keys()) {
    const spec: PackSpec = { loopId: `${plan.metaId}-h${pack + 1}`, phase: "test", pack, role: "held-out", candidates: [chosen.winner] };
    const { stop } = await take(spec);
    if (stop !== null) return stopped(spec, stop);
    tested.push(loops.at(-1)!);
  }
  const heldOut = heldOutAggregate(tested);
  const decided = heldOutVerdict(heldOut);
  return end(decided.verdict, decided.reason, { candidate: { personaDigest: personaDigest(chosen.winner), persona: chosen.winner }, heldOut: decided.verdict === "ABSTAIN" ? null : heldOut });
}

/** The signed body: the plan, the rules by name, and the outcome. */
export function metaBody(plan: MetaPlan, outcome: Outcome): MetaReceiptBody {
  return { schema: META_SCHEMA, metaId: plan.metaId, createdAt: Date.now(), amcVersion, experimental: true, note: META_NOTE, isolation: "same-user",
    rules: { selection: SELECTION_RULE, regression: REGRESSION_RULE, regressionTolerance: REGRESSION_TOLERANCE, alpha: ALPHA, minDiscordant: MIN_DISCORDANT },
    baseline: plan.baseline, route: plan.route, measured: plan.measured, candidateSource: plan.given === null ? "editor" : "given", searchPacks: plan.searchPacks, heldOutPacks: plan.heldOutPacks, ...outcome };
}

/** Domain-separated by the schema, so no other signature by the same key is a meta receipt signature. */
const metaDigest = (body: MetaReceiptBody): string => sha256Hex(`${META_SCHEMA}\n${canonicalize(body)}`);

export function writeMetaReceipt(workspace: string, body: MetaReceiptBody): string {
  const digestSha256 = metaDigest(body);
  const receipt: MetaReceipt = { ...body, signature: { digestSha256, signature: signHexDigest(digestSha256, getSigningKey(workspace, "config-signature")), publicKeyPem: getSigningPublicKeyPem(workspace, "config-signature") } };
  const path = metaReceiptPath(workspace, body.metaId);
  mkdirSync(join(workspace, ".amc", "evolve-meta", body.metaId), { recursive: true });
  writeFileAtomic(path, `${JSON.stringify(receipt, null, 2)}\n`, 0o600);
  return path;
}

/** One bounded read of a meta receipt file; nothing in it is trusted yet. */
export function readMetaFile(path: string): MetaReceipt {
  let raw: unknown;
  try { raw = JSON.parse(readFileBounded(path, MAX_META_BYTES).toString("utf8")); }
  catch (error) { throw new Error(`a meta receipt must be a plain JSON file (not a link) of at most 4 MiB (${error instanceof Error ? error.message : String(error)})`); }
  const receipt = raw as MetaReceipt;
  if (receipt?.schema !== META_SCHEMA || receipt.experimental !== true || typeof receipt.signature?.signature !== "string" || !Array.isArray(receipt.loops)) throw new Error(`this is not an ${META_SCHEMA} file`);
  return receipt;
}

/** Whether one of these public keys signed the meta receipt; the key it carries is never consulted. */
export function metaSignedBy(receipt: MetaReceipt, publicKeys: readonly string[]): boolean {
  const { signature, ...body } = receipt;
  const digest = metaDigest(body as MetaReceiptBody);
  return publicKeys.length > 0 && digest === signature.digestSha256 && verifyHexDigestAny(digest, signature.signature, [...publicKeys]);
}

/** A pack receipt of this workspace that verifies against its evidence, or an error naming the problems. */
export function verifiedPack(workspace: string, loopId: string): EvolveReceipt {
  const { receipt, problems } = verifyEvolveReceipt(workspace, loopId);
  if (problems.length > 0) throw new Error(`pack loop ${loopId}'s receipt does not match its evidence: ${problems.join("; ")}`);
  return receipt;
}

/**
 * Checks a meta receipt in this workspace: its signature, then every pack receipt it names verifies against its own
 * evidence, and the whole outcome (pool, selection, held-out aggregate, verdict) recomputes from those receipts.
 */
export async function verifyMetaReceipt(workspace: string, metaId: string): Promise<{ receipt: MetaReceipt; problems: readonly string[] }> {
  if (!META_ID.test(metaId)) throw new Error("a meta id is 1-40 characters of a-z, 0-9 and -");
  if (!existsSync(metaReceiptPath(workspace, metaId))) throw new Error(`no meta receipt for ${metaId} in this workspace`);
  const receipt = readMetaFile(metaReceiptPath(workspace, metaId));
  if (receipt.metaId !== metaId) return { receipt, problems: ["the meta receipt names another meta loop"] };
  if (!metaSignedBy(receipt, getPublicKeyHistory(workspace, "auditor"))) return { receipt, problems: ["the meta receipt's signature does not verify (edited, or signed by another workspace)"] };
  const given = receipt.candidateSource === "given" ? receipt.pool.map((one) => one.persona) : null;
  if (receipt.pool.some((one) => personaDigest(one.persona) !== one.personaDigest)) return { receipt, problems: ["a pool persona does not match its digest"] };
  const plan: MetaPlan = { metaId, searchPacks: receipt.searchPacks, heldOutPacks: receipt.heldOutPacks, baseline: receipt.baseline, route: receipt.route, measured: receipt.measured, given };
  let outcome: Outcome;
  try { outcome = await walk(plan, async (spec) => verifiedPack(workspace, spec.loopId)); }
  catch (error) { return { receipt, problems: [error instanceof Error ? error.message : String(error)] }; }
  const fields = ["verdict", "reason", "loops", "pool", "search", "candidate", "heldOut"] as const;
  const differ = fields.filter((field) => canonicalize(outcome[field]) !== canonicalize(receipt[field]));
  return { receipt, problems: differ.length === 0 ? [] : [`the meta receipt's ${differ.join(", ")} do not recompute from its pack receipts`] };
}
