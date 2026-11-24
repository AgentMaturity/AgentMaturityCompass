/**
 * HP-37: checking an evolve receipt against its evidence, not only its signature. `amc evolve show` uses it, and the
 * landing step of a later release will call it before it trusts a receipt.
 *
 * A receipt passes only when: its signature verifies against this workspace's auditor keys; the candidate persona
 * hashes to the digest it names; the loop's journal session is sealed and its final stage recorded exactly this body;
 * every run it names is a completed stage of that journal with the same results digest, and the results file is there,
 * unchanged, and verifies with the evaluator's signed rows; a test claim it names is a claim row in this ledger for the
 * same test cases and winner; and a verdict that needs the test look has its claim and test runs.
 *
 * Limit: everything here is signed by keys of this workspace, which belong to the operating system user who runs it. A
 * person or process with that user's access to the keys can write a consistent set of rows, files and receipt; this
 * check catches a receipt that does not match its evidence, not a forger who holds the keys.
 */
import { budgetMeta, readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import { canonicalize } from "../utils/json.js";
import { personaDigest } from "./evolvePatch.js";
import { readReceipt, type EvolveReceipt, type RunRef } from "./evolveReceipt.js";
import { loadRun, readJournal } from "./evolveRuns.js";
import { EVOLVE_TEST_CLAIM_AUDIT } from "./evolveSpent.js";

const LOOP_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;

/** Every run a receipt names, with its digest. */
function namedRuns(receipt: EvolveReceipt): RunRef[] {
  return [...receipt.variants.flatMap((variant) => [variant.runs.train, variant.runs.safety, variant.runs.select]),
    receipt.safety.baselineRun, receipt.safety.candidateRun, receipt.testRuns?.baseline ?? null, receipt.testRuns?.candidate ?? null]
    .filter((run): run is RunRef => run !== null);
}

function runProblems(workspace: string, receipt: EvolveReceipt, journalRuns: ReadonlyMap<string, string>): string[] {
  return namedRuns(receipt).flatMap((run) => {
    if (journalRuns.get(run.runId) !== run.resultsSha256) return [`run ${run.runId} is not a completed run of the loop's journal with this results digest`];
    try { return loadRun(workspace, receipt.loopId, run).verified ? [] : [`run ${run.runId} does not verify against the evaluator's signed rows`]; }
    catch (error) { return [`run ${run.runId}: ${error instanceof Error ? error.message : String(error)}`]; }
  });
}

function claimProblems(workspace: string, receipt: EvolveReceipt): string[] {
  const needsTest = receipt.verdict === "IMPROVED" || receipt.verdict === "INCONCLUSIVE" || receipt.numbers !== null;
  if (receipt.testClaim === null) return needsTest || receipt.testRuns !== null ? [`verdict ${receipt.verdict} needs a test claim and test runs, and the receipt has none`] : [];
  if (needsTest && receipt.testRuns === null) return ["the receipt has a test claim but no test runs"];
  const claim = readBudgetEvents(workspace, undefined, { trust: workspaceSelfTrust(workspace) }).filter((row) => row.event_type === "audit").map(budgetMeta)
    .find((meta) => meta.auditType === EVOLVE_TEST_CLAIM_AUDIT && meta.claimDigest === receipt.testClaim!.claimDigest);
  if (claim === undefined) return ["the test claim the receipt names is not in this workspace's ledger"];
  const problems: string[] = [];
  if (canonicalize(claim.testDigests) !== canonicalize(receipt.corpus.digests.test)) problems.push("the test claim names other test cases than the receipt");
  if (claim.winnerPersonaDigest !== receipt.candidate?.personaDigest || claim.loopId !== receipt.loopId) problems.push("the test claim names another winner or loop");
  return problems;
}

/** Problems found when reconciling a receipt with its evidence; empty when it passes. */
export function verifyEvolveReceipt(workspace: string, loopId: string): { receipt: EvolveReceipt; problems: readonly string[] } {
  if (!LOOP_ID.test(loopId)) throw new Error("a loop id is 1-48 characters of a-z, 0-9 and -");
  const { receipt, signatureValid } = readReceipt(workspace, loopId);
  if (!signatureValid) return { receipt, problems: ["the receipt's signature does not verify (edited, or signed by another workspace)"] };
  const problems: string[] = [];
  if (receipt.loopId !== loopId) problems.push("the receipt names another loop");
  if (receipt.candidate !== null && personaDigest(receipt.candidate.persona) !== receipt.candidate.personaDigest) problems.push("the candidate persona does not match its digest");
  const journal = readJournal(workspace, loopId);
  const { signature: _signature, ...body } = receipt;
  if (!journal.sealed) problems.push("the loop's journal is not sealed");
  if (canonicalize(journal.final) !== canonicalize(body)) problems.push("the loop's journal did not record this receipt");
  if (receipt.journal.lastStageEventHash === null || !journal.eventHashes.has(receipt.journal.lastStageEventHash)) problems.push("the journal row the receipt names is not in the journal");
  return { receipt, problems: [...problems, ...runProblems(workspace, receipt, journal.runs), ...claimProblems(workspace, receipt)] };
}
