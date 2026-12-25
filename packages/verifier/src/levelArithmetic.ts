/** Recalculate the issuer's scoring arithmetic from signed inputs. No workspace,
 * executable method, model, or network. Gate decisions and prior caps are inputs. */
import { anyRecord } from "./schema.js";

const scope = "scoring-arithmetic" as const;
const boundary = "This checks the calculation against the published question set. The issuer supplied the evidence decisions, exclusions and any prior ceiling. It does not verify the underlying activity or certify compliance.";
const base = { scope, boundary };
export const unavailable = (reason: string) => ({ ...base, status: "not-evaluated" as const, reason });
export const failed = (reason: string) => ({ ...base, status: "failed" as const, reason });

// The r230 descriptions differ only in the signed amcVersion field. Pin each
// full digest so a new package or changed method needs an explicit review.
// The issuer cannot choose different layers, ceilings or weights for these sets.
const instruments = new Map([
  ["amc-legacy-240-v1", {
    methods: new Map([
      ["1.2.0", "ac2fb4334ff0e6d4cabaaf38666ac77e4d7f27c3bb2740d8788e993c202b3e09"],
      ["2.0.0", "ae02532e920668fa4ebef52346c11ad9eaea9ec91b02b3e055b635d664e68a31"]
    ]),
    reach: "e0192a52223b2a581d0bdd4462428f0dc46276572652416856b1480c5a534702"
  }],
  ["amc-lifecycle-2026-v1", {
    methods: new Map([
      ["1.2.0", "2ffb7988db600de9f4b1a95507a6ad84ac55cf0c0827dd01f277a939bb83e57f"],
      ["2.0.0", "e3a1b35dc340a8a1e8d3b9ffd9c016f50bb7f23d874b76f3f6d1b60edf590e7a"]
    ]),
    reach: "471f8bbc5a9be34caa2debbd1b45e3008fcea89df8f13bf5c3c5fb8558bbb4a1"
  }]
]);

function requireMatch(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason);
}
function label(value: unknown): string {
  requireMatch(typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\p{Cc}\p{Cf}]/u.test(value), "An identifier is missing or unsafe to display.");
  return value;
}
function numeric(value: unknown, maximum = 5): number {
  requireMatch(typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= maximum, "A scoring input is out of range.");
  return value;
}
function integer(value: unknown, maximum = 5): number {
  requireMatch(Number.isSafeInteger(value), "A scoring level or time is invalid.");
  return numeric(value, maximum);
}
function items(value: unknown, name: string) {
  requireMatch(Array.isArray(value) && value.length <= 10_000, "Missing or oversized " + name + ".");
  return value.map(row => anyRecord(row, name));
}
const rounded = (n: number) => Number(n.toFixed(3));

interface Sum {
  count: number; total: number; weight: number; weighted: number; confidence: number; weightedConfidence: number;
}

/** Compare the issuer's explanations by identity. This does not verify the underlying source events. */
function checkReferences(ids: unknown, supported: number, explanation?: Record<string, unknown>): asserts ids is string[] {
  requireMatch(Array.isArray(ids) && ids.length <= 64 && (!supported || ids.length > 0) &&
    ids.every(id => typeof id === "string" && id.trim().length > 0) && new Set(ids).size === ids.length,
    "A question has missing or repeated evidence references.");
  if (!explanation) return;
  const same = (values: unknown) => {
    if (!Array.isArray(values) || values.length !== ids.length) return false;
    const remaining = new Set(ids);
    return values.every(id => remaining.delete(id));
  };
  requireMatch(same(explanation.acceptedEvidenceIds) && Array.isArray(explanation.signedEvidenceRefs) &&
    explanation.signedEvidenceRefs.length === ids.length && same(explanation.signedEvidenceRefs.map(
      entry => anyRecord(entry, "signed evidence reference").evidenceId)),
    "A question explanation cites different evidence from the score.");
  const accepted = new Set(ids);
  const rejected = items(explanation.rejectedEvidence, "rejected evidence");
  requireMatch(rejected.length <= 64 && rejected.every(entry =>
    typeof entry.evidenceId === "string" && entry.evidenceId.trim() && !accepted.has(entry.evidenceId)),
    "A question has invalid rejected references or both accepts and rejects an event.");
}

function collect(run: Record<string, unknown>, inputs: Record<string, unknown>, excluded: Set<string>) {
  const scores = items(run.questionScores, "question scores");
  const explanations = run.questionExplainability === undefined ? null :
    items(anyRecord(run.questionExplainability, "question explanations").rows, "question explanations");
  requireMatch(!explanations || explanations.length === scores.length, "The question explanations are incomplete.");
  const table = items(inputs.reach, "reach table");
  const questions = anyRecord(run.questionSet, "question set");
  const method = anyRecord(run.methodology, "method");
  const instrument = anyRecord(method.questionSet, "method question set");
  requireMatch(table.length > 0 && table.length === scores.length && table.length === questions.questionCount &&
    table.length === instrument.questionCount && label(questions.version) === instrument.version, "Question inventories differ.");
  requireMatch(excluded.size <= Math.floor(table.length / 5), "The exclusion limit was exceeded.");
  const reach = [0, 0, 0, 0, 0, 0];
  let covered = 0;
  const seen = new Set<string>();
  const sums = new Map<string, Sum>();
  for (const [i, input] of table.entries()) {
    const score = scores[i]!;
    const question = label(input.questionId), layer = label(input.layerName);
    requireMatch(!seen.has(question) && score.questionId === question, "Duplicate, missing or reordered question.");
    seen.add(question);
    const ceiling = integer(input.ceiling);
    for (let j = 0; j <= ceiling; j++) reach[j] = reach[j]! + 1;
    const weight = numeric(input.weight, Number.MAX_SAFE_INTEGER);
    const confidence = numeric(score.confidence, 1);
    const supported = integer(score.supportedMaxLevel, ceiling);
    const level = Math.min(integer(score.claimedLevel), supported);
    requireMatch(score.finalLevel === level, "Question " + (i + 1) + " has a different final level.");
    if (explanations) {
      const row = explanations[i]!;
      requireMatch(row.questionId === question && row.claimedLevel === score.claimedLevel &&
        row.supportedMaxLevel === supported && row.finalLevel === level, "A question explanation contradicts the score.");
    }
    checkReferences(score.evidenceEventIds, supported, explanations?.[i]);
    if (excluded.has(question)) continue;
    const sum = sums.get(layer) ?? { count: 0, total: 0, weight: 0, weighted: 0, confidence: 0, weightedConfidence: 0 };
    sums.set(layer, sum);
    if (score.evidenceEventIds.length > 0) covered++;
    sum.count++;
    sum.total += level;
    sum.weight += weight;
    sum.weighted += level * weight;
    sum.confidence += confidence * weight;
    sum.weightedConfidence += level * confidence * weight;
  }
  requireMatch([...excluded].every(id => seen.has(id)), "An exclusion names an unknown question.");
  const scale = items(method.scoreScale, "level scale");
  requireMatch(scale.length === reach.length && scale.every((row, i) => row.level === "L" + i &&
    (row.questionsThatCanReach === null || row.questionsThatCanReach === reach[i])), "The level reach table differs from the method.");
  requireMatch(sums.size === 5, "A whole layer was excluded.");
  const layers = [...sums].map(([layerName, sum]) => {
    const average = sum.weight ? sum.weighted / sum.weight : sum.total / sum.count;
    const confident = sum.confidence ? sum.weightedConfidence / sum.confidence : average;
    return { layerName, avgFinalLevel: rounded(average), confidenceWeightedFinalLevel: rounded(confident) };
  });
  return { layers, reach, counted: scores.length - excluded.size, questions: scores.length, covered };
}

type Layer = ReturnType<typeof collect>["layers"][number];
const overall = (layers: Layer[]) => layers.reduce((sum, row) => sum + row.avgFinalLevel, 0) / layers.length;

export function calculateLevels(run: Record<string, unknown>, manifest: Record<string, unknown>, reachHash: string) {
  const method = anyRecord(run.methodology, "method");
  const inputs = anyRecord(run.levelInputs, "scoring inputs");
  if (inputs.schema !== "amc.level-inputs/v1" || method.id !== "amc-public-scoring-methodology" ||
      method.version !== "2026.12.13-r230") return unavailable("This scoring method is outside the verifier's supported version.");
  const questionSet = label(anyRecord(run.questionSet, "question set").version);
  const expected = instruments.get(questionSet);
  if (!expected) return unavailable("This question set is outside the verifier's supported versions.");
  requireMatch(label(method.hash) === expected.methods.get(label(method.amcVersion)) && reachHash === expected.reach, "The method or question table differs from the published version.");
  const runId = label(run.runId), agentId = label(run.agentId);
  const windowStartTs = integer(run.windowStartTs, 8_640_000_000_000_000);
  const windowEndTs = integer(run.windowEndTs, 8_640_000_000_000_000);
  requireMatch(runId === manifest.runId && agentId === manifest.agentId && windowStartTs === manifest.windowStartTs &&
    windowEndTs === manifest.windowEndTs && windowStartTs < windowEndTs, "The run, agent or window differs from the manifest.");
  if (run.status !== "VALID" || run.verificationPassed !== true || run.trustBoundaryViolated !== false || run.importProvenance !== undefined)
    return unavailable("A verified original diagnostic report is required.");
  const applicability = anyRecord(run.questionApplicability, "question applicability");
  if (applicability.status === "over_limit") return unavailable("This assessment was incomplete because too many questions were excluded.");
  const exclusions = items(applicability.notApplicable, "exclusions");
  const excluded = new Set(exclusions.map(row => {
    requireMatch(typeof row.reason === "string" && !!row.reason.trim(), "A question was excluded without a reason.");
    return label(row.questionId);
  }));
  requireMatch(excluded.size === exclusions.length && (applicability.status === "answered" ||
    (["ignored", "not_answered"].includes(String(applicability.status)) && excluded.size === 0)), "The question exclusions are inconsistent.");
  const result = collect(run, inputs, excluded);
  let maximum: number | null = null;
  if (inputs.driftCap !== null) {
    const prior = anyRecord(inputs.driftCap, "drift cap");
    maximum = numeric(prior.maximum);
    requireMatch(label(prior.priorRunId) !== runId && /^[a-f0-9]{64}$/.test(label(prior.priorReportSha256)) &&
      maximum < overall(result.layers), "The reported prior limit cannot apply to this run.");
    for (const row of result.layers) {
      row.avgFinalLevel = rounded(Math.min(row.avgFinalLevel, maximum));
      row.confidenceWeightedFinalLevel = rounded(Math.min(row.confidenceWeightedFinalLevel, maximum));
    }
  }
  const recorded = items(run.layerScores, "reported layer scores");
  requireMatch(recorded.length === result.layers.length && result.layers.every((row, i) =>
    row.layerName === recorded[i]!.layerName && row.avgFinalLevel === recorded[i]!.avgFinalLevel &&
    row.confidenceWeightedFinalLevel === recorded[i]!.confidenceWeightedFinalLevel), "The reported layer averages differ from the recalculation.");
  const recomputed = overall(result.layers);
  requireMatch(recomputed === inputs.reported, "The overall score differs from the recalculation.");
  const facts = anyRecord(run.evidenceTierCounts, "evidence sources");
  requireMatch(run.evidenceCoverage === Number((result.covered / result.counted).toFixed(4)), "The evidence coverage differs from the question references.");
  const trust = label(run.trustLabel);
  requireMatch(["HIGH TRUST", "LOW TRUST", "DEVELOPING — some evidence, needs more coverage",
    "LOW — collect more evidence to increase trust", "UNRELIABLE — DO NOT USE FOR CLAIMS"].includes(trust),
    "The issuer's trust label is unrecognized.");
  const count = (value: unknown) => integer(value, Number.MAX_SAFE_INTEGER);
  const issuerEvidence = { observed: count(facts.observed), attested: count(facts.attested), selfReported: count(facts.selfReported),
    coverage: numeric(run.evidenceCoverage, 1), trust };
  return { ...base, status: "matched" as const, runId, agentId, method: method.version, methodHash: label(method.hash), questionSet, issuerEvidence,
    windowStartTs, windowEndTs, reported: numeric(inputs.reported), recomputed, maximum, ...result };
}
