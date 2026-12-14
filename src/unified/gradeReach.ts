import { layerScore, overallScore, reachableLevel } from "../diagnostic/levelSemantics.js";
import type { DiagnosticQuestion, LayerScore } from "../types.js";
import { scoreToGrade } from "./grades.js";

export const MODULE_WEIGHTS: Readonly<Record<string, number>> = Object.freeze({
  Score: 0.25, Shield: 0.25, Enforce: 0.12, Vault: 0.08, Watch: 0.10, Comply: 0.10, Fleet: 0.05, Passport: 0.05
});

export function diagnosticPercent(layers: readonly Pick<LayerScore, "avgFinalLevel">[]): number {
  return Math.min(100, (overallScore(layers) / 5) * 100);
}

export function weightedScore(modules: readonly { name: string; score: number }[]): number {
  return Math.round(modules.reduce((sum, mod) => sum + mod.score * (MODULE_WEIGHTS[mod.name] ?? 0.05), 0));
}

/** An upper bound for an all-applicable bank. Never rescale a measured grade or move the gate when a user excludes a question. */
export function referenceCeiling(questions: readonly DiagnosticQuestion[]) {
  const layers = new Map<string, { finalLevel: number; confidence: number; weight: number }[]>();
  for (const question of questions) {
    const group = layers.get(question.layerName) ?? [];
    group.push({ finalLevel: reachableLevel(question), confidence: 1, weight: Math.max(0, question.scoringWeight ?? 1) });
    layers.set(question.layerName, group);
  }
  const diagnostic = Math.round(diagnosticPercent(Array.from(layers.values(), layerScore)));
  const score = weightedScore(Object.keys(MODULE_WEIGHTS).map(name => ({ name, score: name === "Score" ? diagnostic : 100 })));
  return { score, grade: scoreToGrade(score), questions: questions.length, diagnostic };
}
