/**
 * HP-37: checking an evolve receipt against its evidence, not only its signature. `amc evolve show` and `amc evolve
 * export` reconcile it with this workspace's ledger; `amc evolve propose` runs the same reconciliation on the other side
 * against the evidence bundle the export signed (src/evolve/evolveBundle.ts).
 *
 * A receipt passes only when:
 * - its signature verifies against this workspace's auditor keys, and the candidate persona hashes to its digest;
 * - its journal session is this loop's, sealed, and its single final stage recorded exactly this body;
 * - every run it names is the run the journal assigned to that role (variant and split label, persona digest), with
 *   the same results digest and retry count, and the results file is there, unchanged, and verifies;
 * - the two test arms are different runs;
 * - a test claim it names is a claim row in this ledger whose digest recomputes from its fields, and whose loop,
 *   winner, baseline, route, settings and test case and prompt digests equal the receipt's;
 * - the verdict and numbers recompute from the test runs (a receipt with a claim and no test runs must be ABSTAIN).
 *
 * Limit: everything here is signed by keys of this workspace, which belong to the operating system user who runs it. A
 * person or process with that user's access to the keys can write a consistent set of rows, files and receipt; this
 * check catches a receipt that does not match its evidence, not a forger who holds the keys.
 */
import { rankVariants } from "../eval/variantRanking.js";
import { canonicalize } from "../utils/json.js";
import { personaDigest } from "./evolvePatch.js";
import { readReceipt, type EvolveReceipt, type RunRef } from "./evolveReceipt.js";
import { journalSessionId, loadRun, readJournal, type JournalView, type RunDone, type RunRecord } from "./evolveRuns.js";
import { claimDigestOf, claimRow } from "./evolveSpent.js";
import { testVerdict } from "./evolveVerdict.js";

export const LOOP_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;

interface Role { readonly label: string; readonly persona: string | null; readonly run: RunRef }

/** Where the reconciliation reads the journal, the runs and the claim: this workspace's ledger, or an evidence bundle. */
export interface EvolveEvidence {
  readonly journal: JournalView;
  /** The run's results, checked against the digest; throws when the run is missing or changed. */
  readonly run: (ref: RunDone) => RunRecord;
  readonly claim: (claimDigest: string) => { meta: Record<string, unknown>; sessionId: string } | null;
}

/** Every run the receipt names, with the role (journal label and persona digest) it claims for it. */
function roles(receipt: EvolveReceipt): Role[] {
  const out: Role[] = [];
  const add = (label: string, persona: string | null, run: RunRef | null) => { if (run !== null) out.push({ label, persona, run }); };
  for (const variant of receipt.variants) {
    add(`${variant.id} on train`, variant.personaDigest, variant.runs.train);
    add(`${variant.id} on the safety suite`, variant.personaDigest, variant.runs.safety);
    add(`${variant.id} on select`, variant.personaDigest, variant.runs.select);
  }
  add("baseline on the safety suite", receipt.baseline.personaDigest, receipt.safety.baselineRun);
  if (receipt.candidate !== null) add(`${receipt.candidate.id} on the safety suite`, receipt.candidate.personaDigest, receipt.safety.candidateRun);
  add("baseline on test", receipt.baseline.personaDigest, receipt.testRuns?.baseline ?? null);
  add(`${receipt.candidate?.id ?? "?"} on test`, receipt.candidate?.personaDigest ?? null, receipt.testRuns?.candidate ?? null);
  return out;
}

/** The runs a receipt names: what an evidence bundle must carry. */
export const receiptRuns = (receipt: EvolveReceipt): RunRef[] => roles(receipt).map((role) => role.run);

function roleProblems(receipt: EvolveReceipt, evidence: EvolveEvidence): string[] {
  return roles(receipt).flatMap(({ label, persona, run }) => {
    const recorded = evidence.journal.runs.get(run.runId);
    if (recorded === undefined || recorded.label !== label || recorded.persona !== persona) return [`run ${run.runId} is not the run the journal assigns to "${label}"`];
    if (recorded.resultsSha256 !== run.resultsSha256 || recorded.retries !== run.retries) return [`run ${run.runId} differs from the journal's record (results digest or retries)`];
    try { return evidence.run(run).verified ? [] : [`run ${run.runId} does not verify against the evaluator's signed rows`]; }
    catch (error) { return [`run ${run.runId}: ${error instanceof Error ? error.message : String(error)}`]; }
  });
}

function claimProblems(receipt: EvolveReceipt, evidence: EvolveEvidence): string[] {
  if (receipt.testClaim === null) return receipt.testRuns !== null || receipt.verdict === "IMPROVED" || receipt.verdict === "INCONCLUSIVE" || receipt.numbers !== null
    ? [`verdict ${receipt.verdict} needs a test claim, and the receipt has none`] : [];
  const found = evidence.claim(receipt.testClaim.claimDigest);
  if (found === null || found.sessionId !== receipt.testClaim.sessionId) return ["the test claim the receipt names is not in the evaluator's ledger"];
  const { meta } = found;
  const claim = { loopId: receipt.loopId, winnerPersonaDigest: receipt.candidate?.personaDigest ?? "", baselinePersonaDigest: receipt.baseline.personaDigest, route: receipt.route,
    attemptSettings: receipt.attemptSettings, testDigests: receipt.corpus.digests.test, testPromptDigests: receipt.corpus.promptDigests.test };
  const fields = Object.keys(claim) as Array<keyof typeof claim>;
  if (fields.some((field) => canonicalize(meta[field]) !== canonicalize(claim[field]))) return ["the test claim's fields (loop, winner, baseline, route, settings or test cases) differ from the receipt"];
  return claimDigestOf(claim) === meta.claimDigest ? [] : ["the test claim's digest does not recompute from its fields"];
}

/** The verdict and numbers recomputed from the test runs, compared with the receipt. */
function verdictProblems(receipt: EvolveReceipt, evidence: EvolveEvidence): string[] {
  if (receipt.testRuns === null) return receipt.testClaim !== null && receipt.verdict !== "ABSTAIN" ? ["a receipt with a test claim and no test runs must be ABSTAIN"] : [];
  if (receipt.testRuns.baseline.runId === receipt.testRuns.candidate.runId) return ["both test arms cite the same run"];
  let arms: [RunRecord, RunRecord];
  try { arms = [evidence.run(receipt.testRuns.baseline), evidence.run(receipt.testRuns.candidate)]; }
  catch { return []; } // reported by the role check
  const families = receipt.corpus.testFamilies.map((taskIds, index) => ({ key: String(index), taskIds, digests: [], cases: [] }));
  const comparable = rankVariants([{ id: "baseline", results: arms[0].results }, { id: "candidate", results: arms[1].results }]).status === "ranked";
  const decided = testVerdict({ baseline: arms[0].results, candidate: arms[1].results, families, trusted: comparable && arms[0].verified && arms[1].verified });
  return decided.verdict === receipt.verdict && canonicalize(decided.numbers) === canonicalize(receipt.numbers) ? [] : ["the verdict or numbers do not follow from the test runs"];
}

/** Problems found when reconciling a receipt whose signature was already checked with its evidence; empty when it passes. */
export function reconcileReceipt(receipt: EvolveReceipt, loopId: string, evidence: EvolveEvidence): string[] {
  const problems: string[] = [];
  if (receipt.loopId !== loopId || receipt.journal.sessionId !== journalSessionId(loopId)) problems.push("the receipt names another loop or journal");
  if (receipt.candidate !== null && personaDigest(receipt.candidate.persona) !== receipt.candidate.personaDigest) problems.push("the candidate persona does not match its digest");
  const { signature: _signature, ...body } = receipt;
  if (!evidence.journal.sealed) problems.push("the loop's journal is not sealed");
  if (canonicalize(evidence.journal.final) !== canonicalize(body)) problems.push("the loop's journal did not record this receipt");
  if (receipt.journal.lastStageEventHash === null || !evidence.journal.eventHashes.has(receipt.journal.lastStageEventHash)) problems.push("the journal row the receipt names is not in the journal");
  return [...problems, ...roleProblems(receipt, evidence), ...claimProblems(receipt, evidence), ...verdictProblems(receipt, evidence)];
}

/** Problems found when reconciling a receipt with its evidence in this workspace; empty when it passes. */
export function verifyEvolveReceipt(workspace: string, loopId: string): { receipt: EvolveReceipt; problems: readonly string[] } {
  if (!LOOP_ID.test(loopId)) throw new Error("a loop id is 1-48 characters of a-z, 0-9 and -");
  const { receipt, signatureValid } = readReceipt(workspace, loopId);
  if (!signatureValid) return { receipt, problems: ["the receipt's signature does not verify (edited, or signed by another workspace)"] };
  const evidence: EvolveEvidence = { journal: readJournal(workspace, loopId), run: (ref) => loadRun(workspace, loopId, ref), claim: (digest) => claimRow(workspace, digest) };
  return { receipt, problems: reconcileReceipt(receipt, loopId, evidence) };
}
