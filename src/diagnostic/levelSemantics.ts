import type { DiagnosticQuestion, Gate, LayerName, LayerScore, QuestionScore, TrustLabel } from "../types.js";
import { emitterAdmits, emitterById, fromRegisteredEmitter, type EmitterEntry, type EmitterLevelUse } from "./evidenceEmitters.js";
import { evidenceMapFor, notYetEvidenceableNeeds } from "./evidenceMaps/index.js";
import { evaluateGate, type GateEvaluation, type ParsedEvidenceEvent } from "./gates.js";
import { AMC_MATURITY_LEVELS } from "../score/maturityTaxonomy.js";
import type { HigherGateEvidence } from "./higherGateEvidence.js";

/**
 * What a diagnostic level means, how a question earns one, and how levels roll up (P1-07).
 *
 * One module, so the documented scale (docs/SCORING_METHODOLOGY.md, "How a level is earned") and the code cannot
 * drift apart: the runner, the public methodology manifest and the doc all read these constants.
 */
export type Level = 0 | 1 | 2 | 3 | 4 | 5;

/** Each level includes every level below it. */
export const LEVEL_SEMANTICS: ReadonlyArray<{ level: Level; name: string; requires: string }> = [
  { level: 0, name: "Not evidenced", requires: "nothing" },
  { level: 1, name: "Self-declared", requires: "rows tagged to the question, or bound to it by its evidence map, that a registered emitter admits by provenance; self-reported input never yields more than L1" },
  { level: 2, name: "Configuration evidence", requires: "observed rows from every emitter the question's evidence map lists for L2, recorded for the scored agent outside the workspace system session, with a verified ledger writer signature. The map, never the row's own tag, binds them" },
  { level: 3, name: "Runtime evidence", requires: "observed runtime or executed test rows from every emitter the question's evidence map lists for L3, bound by the map and recorded for the scored agent outside the workspace system session, with a verified ledger writer signature. Keyword matches never count" },
  { level: 4, name: "Continuity, anchoring and sampling", requires: "on supported questions, an anchored ledger range and signed sampling receipt from a pinned reviewer" },
  { level: 5, name: "Independently attested", requires: "on supported questions, a current scoped attestation verified under pinned independent issuer trust" }
];

/**
 * One vocabulary for L0 to L5 (P2): each level's name (the band label every surface uses) with what the level needs.
 * Example: "L1 Initial: self-declared".
 */
export const LEVEL_GUIDE: readonly string[] = LEVEL_SEMANTICS.map(({ level, name }) =>
  `L${level} ${AMC_MATURITY_LEVELS[level]!.label}: ${name.charAt(0).toLowerCase()}${name.slice(1)}`);

/** The maturity label band an averaged level falls in (inclusive bounds). */
export const LEVEL_BANDS = {
  L0: [0, 0.99],
  L1: [1, 1.99],
  L2: [2, 2.99],
  L3: [3, 3.99],
  L4: [4, 4.74],
  L5: [4.75, 5]
} as const;

/** An integrity index below `below` earns `label`; at or above every row it is HIGH TRUST. */
export const TRUST_LABEL_THRESHOLDS: ReadonlyArray<{ below: number; label: TrustLabel }> = [
  { below: 0.4, label: "UNRELIABLE — DO NOT USE FOR CLAIMS" },
  { below: 0.6, label: "LOW TRUST" }
];

/** Unsigned or invalid configuration caps the integrity index used for the label at this value (LOW TRUST). */
export const UNTRUSTED_CONFIG_INTEGRITY_CAP = 0.59;

export function trustLabelFromIntegrity(integrity: number): TrustLabel {
  return TRUST_LABEL_THRESHOLDS.find((row) => integrity < row.below)?.label ?? "HIGH TRUST";
}

const L4_NOT_EVALUATED =
  "L4 has no verified continuity, anchoring and sampling provider for this question";
const L5_NOT_EVALUATED =
  "L5 has no independent-attestation provider for this question";

export const HIGHER_GATE_PROVIDERS = { 4: "anchored-sampling", 5: "independent-attestation" } as const;
export const HIGHER_GATE_QUESTION = "AMC-5.29";

const HIGHER_GATE_REQUIREMENTS = {
  4: "L4 requires reviewer-signed sampling bound to the verified checkpoint and to qualifying native evidence in the reviewed window.",
  5: "L5 requires a verified independent scoped attestation from a pinned issuer for the configured scope; L4 must still pass."
} as const;

export function higherGateRequirements(
  question: Pick<DiagnosticQuestion, "id" | "gates"> | undefined,
  current: number,
  target: number
): string[] {
  if (question?.id !== HIGHER_GATE_QUESTION) return [];
  return ([4, 5] as const).flatMap(level =>
    level > current && level <= target && question.gates.some(gate => gate.level === level && !gate.notEvaluated)
      ? [HIGHER_GATE_REQUIREMENTS[level]]
      : []);
}

/**
 * The gates a question is scored against, rebuilt from its evidence map.
 *
 * L1 accepts any registered row at any tier. L2 and L3 come from the map; a level the map leaves empty keeps its
 * earlier requirements as a description of what it would need and is marked `notEvaluated`, as are L4 and L5.
 * A map naming an unregistered, self-reported or wrong-level emitter fails closed the same way.
 */
export function levelGates(questionId: string, legacy: readonly Gate[]): Gate[] {
  const map = evidenceMapFor(questionId);
  const needs = notYetEvidenceableNeeds(questionId);
  return legacy.map((gate) => {
    if (gate.level === 0) return gate;
    if (gate.level === 1) {
      return {
        ...gate,
        requiredEvidenceTypes: [],
        requiredTrustTier: undefined,
        acceptedTrustTiers: ["OBSERVED", "ATTESTED", "SELF_REPORTED"],
        mustInclude: {},
        mustNotInclude: {}
      };
    }
    if (gate.level === 4 || gate.level === 5) {
      if (questionId !== HIGHER_GATE_QUESTION) return { ...gate, notEvaluated: gate.level === 4 ? L4_NOT_EVALUATED : L5_NOT_EVALUATED };
      return { ...gate, requiredEvidenceTypes: ["audit"], requiredTrustTier: "OBSERVED",
        acceptedTrustTiers: ["OBSERVED"], mustInclude: {} };
    }
    return mappedGate(gate, gate.level === 2 ? map?.l2 ?? [] : map?.l3 ?? [], needs);
  });
}

function mappedGate(gate: Gate, emitterIds: readonly string[], needs: string | undefined): Gate {
  const level = `L${gate.level}` as EmitterLevelUse;
  if (emitterIds.length === 0) {
    const missing = needs ? `needs ${needs}` : "no evidence map names a registered emitter for this question";
    return { ...gate, notEvaluated: `${level} not evaluable on runtime evidence: ${missing}` };
  }
  const emitters = emitterIds.map((id) => emitterById(id));
  const inadmissible = emitterIds.filter((_, index) => {
    const entry = emitters[index];
    return !entry || entry.claimKind !== "observed" || !entry.levelUse.includes(level);
  });
  if (inadmissible.length > 0) {
    return { ...gate, notEvaluated: `${level} evidence map names unregistered or inadmissible emitters: ${inadmissible.join(", ")}` };
  }
  const admitted = emitters as EmitterEntry[];
  // ponytail: `mustNotInclude` is checked against the mapped rows only (evaluateLevels feeds no others above L1);
  // today no mapped level carries an exclusion. Check exclusions against every bound row before mapping one that does.
  return {
    ...gate,
    requiredEvidenceTypes: [...new Set(admitted.map((entry) => entry.eventType))],
    requiredTrustTier: undefined,
    acceptedTrustTiers: ["OBSERVED"],
    mustInclude: {
      auditTypes: admitted.flatMap((entry) => (entry.auditType ? [entry.auditType] : [])),
      metricKeys: admitted.flatMap((entry) => (entry.metricKey ? [entry.metricKey] : []))
    }
  };
}

/**
 * For upgrade, guide and explain output: the lowest level above `current`, up to `target`, whose gate (from
 * `levelGates`, the gates the runner scores with) AMC cannot evaluate. Levels are cumulative, so no action raises the
 * question to that level or past it. Output gives `notice` (the gate's reason, which names the NOT_YET_EVIDENCEABLE
 * need or the plan issue it waits on) instead of that gate's earlier requirements, and never promises the gain.
 */
export function notEvaluatedLevel(
  question: Pick<DiagnosticQuestion, "gates"> | undefined,
  current: number,
  target: number
): { level: Level; notice: string } | undefined {
  const gate = [...(question?.gates ?? [])]
    .sort((a, b) => a.level - b.level)
    .find((row) => row.level > current && row.level <= target && row.notEvaluated);
  return gate?.notEvaluated
    ? { level: gate.level, notice: `Not evaluated: ${gate.notEvaluated}. No action raises this question to L${gate.level} until that exists.` }
    : undefined;
}

/** The highest level a question can reach today: the level below its first gate AMC cannot evaluate. */
export function reachableLevel(question: Pick<DiagnosticQuestion, "gates"> | undefined): Level {
  let level: Level = 0;
  for (const gate of [...(question?.gates ?? [])].sort((a, b) => a.level - b.level)) {
    if (gate.level === 0) continue;
    if (gate.notEvaluated || gate.level !== level + 1) break;
    level = gate.level;
  }
  return level;
}

/** How many questions can reach each level today, read from the gates the runner scores with. */
export function levelReach(questions: ReadonlyArray<Pick<DiagnosticQuestion, "id" | "gates">>): {
  total: number;
  /** Questions whose highest reachable level is at least L<n>, for n = 0..5. */
  canReach: Record<`L${Level}`, number>;
  sentence: string;
} {
  const ceilings = questions.map((question) => reachableLevel(question));
  const atLeast = (n: number) => ceilings.filter((ceiling) => ceiling >= n).length;
  const canReach = { L0: atLeast(0), L1: atLeast(1), L2: atLeast(2), L3: atLeast(3), L4: atLeast(4), L5: atLeast(5) };
  const total = questions.length;
  const parts = [`${total - canReach.L2} of ${total} questions cannot rise above L1 today (L1 is self-declared)`];
  if (canReach.L2 > 0) parts.push(`${canReach.L2} can reach L2`);
  if (canReach.L3 > 0) parts.push(`${canReach.L3} can reach L3`);
  else parts.push("no question can reach L3 yet");
  parts.push(canReach.L4 > 0 ? `${canReach.L4} can reach L4` : "L4 and L5 are not evaluated");
  if (canReach.L5 > 0) parts.push(`${canReach.L5} can reach L5`);
  return { total, canReach, sentence: `${parts.join("; ")}.` };
}

/** `hint` toward `target`, followed by the notEvaluatedLevel notice; only the notice when the next level is not evaluated. */
export function hintTowardLevel(question: Pick<DiagnosticQuestion, "gates"> | undefined, current: number, target: number, hint: string): string {
  const blocked = notEvaluatedLevel(question, current, target);
  return blocked?.level === current + 1 ? blocked.notice : [hint, blocked?.notice].filter(Boolean).join(" ");
}

/**
 * The questions one event is tagged to: `meta.questionIds` (a list), `meta.questionId` or `meta.question_id`.
 * A list, because one governed fact can evidence several questions; it counts once per question.
 */
export function eventQuestionIds(event: Pick<ParsedEvidenceEvent, "meta">): string[] {
  const raw = event.meta.questionIds ?? event.meta.questionId ?? event.meta.question_id;
  const list = Array.isArray(raw) ? raw : [raw];
  const ids = list.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  return [...new Set(ids.map((v) => v.trim()))];
}

export interface LevelEvaluation extends GateEvaluation {
  level: Level;
  status: "pass" | "fail" | "not_evaluated";
}

/**
 * A question's level is the highest n for which gates for every level 1..n exist and pass, read from `gate.level`,
 * never from array position. Every gate is evaluated so a report can say why each level above the result was not
 * reached.
 *
 * Which rows a gate sees (P1-07 security review):
 *  - L0: rows whose own tag names the question.
 *  - L1: those of them a registered emitter admits by provenance (`fromRegisteredEmitter`), plus every row the map
 *    binds at L2 or L3. L1 is self-declared by design and capped, so a writer-chosen tag may bind there.
 *  - L2 and L3: rows a registered emitter admits by provenance, where that emitter is listed in this question's
 *    evidence map for that level. The row's own `questionIds` / `questionId` is ignored, so a writer cannot choose
 *    which questions its rows lift. Of those, only rows that name the scored agent (`meta.agentId === agentId`) and
 *    are not in the workspace `system` session count (T-122A); without `agentId` none does. A failed L2 or L3 gate's
 *    reason says how many rows the owner rule refused, without naming any agent.
 * Callers pass every row in scope (agent and window), not only the tagged ones; a caller that already indexed the
 * rows tagged to this question may pass them as `taggedRows` to skip re-reading every tag.
 */
export function evaluateLevels(
  question: Pick<DiagnosticQuestion, "id" | "gates">,
  events: readonly ParsedEvidenceEvent[],
  taggedRows?: readonly ParsedEvidenceEvent[],
  higherEvidence?: HigherGateEvidence,
  agentId?: string
): { level: Level; perLevel: LevelEvaluation[] } {
  const gates = [...question.gates].sort((a, b) => a.level - b.level);
  if (new Set(gates.map((gate) => gate.level)).size !== gates.length) {
    throw new Error(`${question.id} declares more than one gate for a level`);
  }
  const tagged = [...(taggedRows ?? events.filter((event) => eventQuestionIds(event).includes(question.id)))];
  const map = evidenceMapFor(question.id);
  const mappedRows = (emitterIds: readonly string[] | undefined): ParsedEvidenceEvent[] => {
    const entries = (emitterIds ?? []).flatMap((id) => {
      const entry = emitterById(id);
      return entry ? [entry] : [];
    });
    return entries.length === 0 ? [] : events.filter((event) => entries.some((entry) => emitterAdmits(entry, event)));
  };
  // T-122A: level evidence above L1 counts only for its own agent: never a row from the workspace `system` session, or
  // one that names another agent or none. No scored agent means no owner, so nothing counts above L1.
  const owned = (row: ParsedEvidenceEvent): boolean =>
    agentId !== undefined && row.session_id !== "system" && row.meta.agentId === agentId;
  const l2Shape = mappedRows(map?.l2);
  const l3Shape = mappedRows(map?.l3);
  const l2Owned = l2Shape.filter(owned), l3Owned = l3Shape.filter(owned);
  const l2Rows = l2Owned.filter(row => row.writerSignature === "verified");
  const l3Rows = l3Owned.filter(row => row.writerSignature === "verified");
  // L1 keeps the input it had before the owner rule: every L2 row by shape, and L3 rows owned when an agent is scored.
  const l3Declared = l3Shape.filter(row => agentId === undefined || row.meta.agentId === agentId);
  const declared = [...new Set([...tagged.filter(fromRegisteredEmitter), ...l2Shape, ...l3Declared])];
  const refusedAt = (level: number): number =>
    level === 2 ? l2Shape.length - l2Owned.length : level === 3 ? l3Shape.length - l3Owned.length : 0;
  const perLevel: LevelEvaluation[] = [];
  for (const gate of gates) {
    const { level } = gate;
    const usesProvider = !gate.notEvaluated && question.id === HIGHER_GATE_QUESTION && (level === 4 || level === 5);
    const sampling = usesProvider && level === 4 ? higherEvidence : undefined;
    const rows = level === 0 ? tagged : level === 1 ? declared : level === 2 ? l2Rows
      : sampling ? l3Rows.filter(row => sampling.samplingIncludes(row)) : l3Rows;
    let evaluation = evaluateGate(gate, level > 3 && !usesProvider ? [] : rows);
    if (usesProvider && evaluation.pass) {
      const lowerPass = Array.from({ length: level - 1 }, (_, index) => index + 1)
        .every(prior => perLevel.some(result => result.level === prior && result.status === "pass"));
      const blockers = new Set((gate.mustNotInclude.auditTypes ?? []).map(type => type.toLowerCase()));
      const blocked = events.some(row => row.event_type === "audit" && typeof row.meta.auditType === "string"
        && (row.trustTier === "OBSERVED" || row.trustTier === "OBSERVED_HARDENED") && blockers.has(row.meta.auditType.toLowerCase()));
      if (!lowerPass || blocked || !higherEvidence?.qualify(level, sampling
        ? [...new Set([...l2Rows.filter(row => sampling.samplingIncludes(row)), ...rows])] : rows)) {
        evaluation = { ...evaluation, pass: false,
          reason: !lowerPass ? `failed gate ${level}: lower gate did not pass`
            : blocked ? `failed gate ${level}: forbidden audit type`
              : `failed gate ${level}: verified ${HIGHER_GATE_PROVIDERS[level]} evidence unavailable` };
      }
    }
    const status = gate.notEvaluated ? "not_evaluated" : evaluation.pass ? "pass" : "fail";
    const refused = status === "fail" ? refusedAt(level) : 0;
    if (refused > 0) {
      const cause = agentId === undefined ? ": no agent was scored"
        : " for this agent: recorded for another agent, the workspace system session or no agent";
      evaluation = { ...evaluation, reason: `${evaluation.reason}; ${refused} ${refused === 1 ? "row" : "rows"} refused as level evidence${cause}` };
    }
    if (status === "fail" && (level === 2 || level === 3)) {
      const refusedWriters = writerRefusals(level === 2 ? l2Owned : l3Owned);
      if (refusedWriters) evaluation = { ...evaluation, reason: evaluation.reason + refusedWriters };
    }
    perLevel.push({ ...evaluation, level, status });
  }
  let level: Level = 0;
  for (const next of [1, 2, 3, 4, 5] as const) {
    if (perLevel.find((row) => row.level === next)?.status !== "pass") break;
    level = next;
  }
  return { level, perLevel };
}

/** A layer's score: the scoring-weight average of its questions' final levels, and the confidence-weighted average. */
export function layerScore(
  rows: ReadonlyArray<{ finalLevel: number; confidence: number; weight: number }>
): Omit<LayerScore, "layerName"> {
  const totalWeight = rows.reduce((sum, row) => sum + row.weight, 0);
  const avgFinalLevel = totalWeight > 0
    ? rows.reduce((sum, row) => sum + row.finalLevel * row.weight, 0) / totalWeight
    : rows.reduce((sum, row) => sum + row.finalLevel, 0) / Math.max(rows.length, 1);
  const confidenceWeightSum = rows.reduce((sum, row) => sum + row.confidence * row.weight, 0);
  const confidenceWeightedFinalLevel = confidenceWeightSum > 0
    ? rows.reduce((sum, row) => sum + row.finalLevel * row.confidence * row.weight, 0) / confidenceWeightSum
    : avgFinalLevel;
  return {
    avgFinalLevel: Number(avgFinalLevel.toFixed(3)),
    confidenceWeightedFinalLevel: Number(confidenceWeightedFinalLevel.toFixed(3))
  };
}

/** The overall score: the unweighted mean of layer scores. */
export function overallScore(layers: ReadonlyArray<Pick<LayerScore, "avgFinalLevel">>): number {
  return layers.length > 0 ? layers.reduce((sum, row) => sum + row.avgFinalLevel, 0) / layers.length : 0;
}

/** How the overall score's range is computed; every surface that shows the range shows this sentence with it. */
const OVERALL_BAND_METHOD =
  "the overall plus or minus 1.96 standard errors of the question levels inside each layer: it shows how much question levels differ inside each layer, not how far the score could move as AMC sees more evidence";

/**
 * A range around the overall score (P8). Each layer's standard error is the weighted spread of its questions' final
 * levels divided by the square root of the effective number of questions; the overall standard error is the root sum
 * of squares of those, divided by the number of layers (the overall is their unweighted mean). `center` is the overall
 * the report shows, so a cap applied to the layers moves the range with it.
 */
export function overallScoreBand(
  center: number,
  questionScores: readonly Pick<QuestionScore, "questionId" | "finalLevel">[],
  questions: ReadonlyArray<{ id: string; layerName: LayerName; scoringWeight?: number }>
): { low: number; high: number; method: string } {
  const levelById = new Map(questionScores.map((score) => [score.questionId, score.finalLevel]));
  const byLayer = new Map<LayerName, Array<{ level: number; weight: number }>>();
  for (const question of questions) {
    const level = levelById.get(question.id);
    if (level === undefined) continue;
    byLayer.set(question.layerName, [...(byLayer.get(question.layerName) ?? []), { level, weight: Math.max(0, question.scoringWeight ?? 1) }]);
  }
  const variances = [...byLayer.values()].map((rows) => {
    const sum = rows.reduce((total, row) => total + row.weight, 0);
    const squares = rows.reduce((total, row) => total + row.weight * row.weight, 0);
    if (sum <= 0 || rows.length < 2) return 0;
    const mean = rows.reduce((total, row) => total + row.level * row.weight, 0) / sum;
    const spread = rows.reduce((total, row) => total + row.weight * (row.level - mean) ** 2, 0) / sum;
    return spread / ((sum * sum) / squares);
  });
  const halfWidth = variances.length > 0 ? (1.96 * Math.sqrt(variances.reduce((a, b) => a + b, 0))) / variances.length : 0;
  const round = (value: number) => Number(Math.min(5, Math.max(0, value)).toFixed(2));
  return { low: round(center - halfWidth), high: round(center + halfWidth), method: OVERALL_BAND_METHOD };
}

export function computeLayerScores(
  questionScores: readonly QuestionScore[],
  questions: ReadonlyArray<{ id: string; layerName: LayerName; scoringWeight?: number }>
): LayerScore[] {
  const scoreByQuestionId = new Map(questionScores.map((score) => [score.questionId, score]));
  const byLayer = new Map<LayerName, Array<{ finalLevel: number; confidence: number; weight: number }>>();
  for (const question of questions) {
    const rows = byLayer.get(question.layerName) ?? [];
    const score = scoreByQuestionId.get(question.id);
    if (score) rows.push({ finalLevel: score.finalLevel, confidence: score.confidence, weight: Math.max(0, question.scoringWeight ?? 1) });
    byLayer.set(question.layerName, rows);
  }
  return [...byLayer.entries()]
    .filter(([, rows]) => rows.length > 0)
    .map(([layerName, rows]) => ({ layerName, ...layerScore(rows) }));
}

type Refusal = Exclude<ParsedEvidenceEvent["writerSignature"], "verified" | undefined>;
const writerReason: Record<Refusal, string> = {
  unsigned: "written with signing turned off (or read from the unsigned store), so no workspace key vouches for it",
  "content-changed": "its contents no longer match the hash its signature covers",
  "unverifiable-here": "it is encrypted and could not be checked on this machine (the key is unavailable here or the row changed)",
  "key-not-admitted": "signed by a key this workspace does not admit for ledger rows",
  "delegation-unverified": "the provider delegation chain did not verify or the row is outside it",
  "keys-unavailable": "AMC could not read the workspace ledger keys, so the signature could not be checked",
  "not-checked": "writer signature not checked"
};

function writerRefusals(rows: readonly ParsedEvidenceEvent[]): string {
  const counts = new Map<Refusal, number>();
  let refused = 0;
  for (const row of rows) {
    const verdict = row.writerSignature ?? "not-checked";
    if (verdict === "verified") continue;
    counts.set(verdict, (counts.get(verdict) ?? 0) + 1);
    refused++;
  }
  if (!refused) return "";
  const reasons = [...counts].map(([why, count]) => `${count} ${writerReason[why]}`);
  return `; ${refused} ${refused === 1 ? "row" : "rows"} refused as level evidence: ${reasons.join(", ")}`;
}
