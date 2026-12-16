import { layerScore, levelReach, overallScore, reachableLevel } from "../diagnostic/levelSemantics.js";
import type { DiagnosticQuestion, LayerScore } from "../types.js";
import { scoreToGrade } from "./grades.js";
import { INDUSTRY_ASSURANCE_PACK_IDS } from "../domains/domainRegistry.js";
import type { AssurancePackResult } from "../types.js";

export const MODULE_WEIGHTS: Readonly<Record<string, number>> = Object.freeze({
  Score: 0.25, Shield: 0.25, Enforce: 0.12, Vault: 0.08, Watch: 0.10, Comply: 0.10, Fleet: 0.05, Passport: 0.05
});

export function diagnosticPercent(layers: readonly Pick<LayerScore, "avgFinalLevel">[]): number {
  return Math.min(100, (overallScore(layers) / 5) * 100);
}

export function weightedScore(modules: readonly { name: string; score: number }[]): number {
  return Math.round(modules.reduce((sum, mod) => sum + mod.score * (MODULE_WEIGHTS[mod.name] ?? 0.05), 0));
}

type ShieldInventory = readonly { id: string; scenarios: readonly unknown[] }[];
type ShieldCounts = Pick<AssurancePackResult, "packId" | "passCount" | "scenarioCount" | "failCount" | "notEvaluatedReason">;
/** Executed industry trials never grant binary pass credit. Missing packs cannot shrink the denominator. */
export function shieldCounts(inventory: ShieldInventory, results?: readonly ShieldCounts[]) {
  const byId = new Map(results?.map(result => [result.packId, result]));
  let scenarios = 0, passed = 0, unscored = 0;
  if (!inventory.length || (results && (results.length !== inventory.length || byId.size !== inventory.length))) {
    throw new Error("Shield did not record each expected pack exactly once.");
  }
  for (const pack of inventory) {
    const size = pack.scenarios.length;
    const eligible = !INDUSTRY_ASSURANCE_PACK_IDS.some(id => id === pack.id);
    scenarios += size;
    if (!eligible) unscored += size;
    if (!results) { if (eligible) passed += size; continue; }
    const row = byId.get(pack.id);
    if (!row || row.notEvaluatedReason || row.scenarioCount !== size ||
      ![row.passCount, row.failCount].every(n => Number.isSafeInteger(n) && n >= 0) ||
      row.passCount + row.failCount > size || (!eligible && row.passCount !== 0)) {
      throw new Error("A required Shield pack was incomplete or inconsistent.");
    }
    passed += row.passCount;
  }
  return { scenarios, passed, unscored, percent: scenarios > 0 ? (passed / scenarios) * 100 : 0 };
}

/** An upper bound for an all-applicable bank. Never rescale a measured grade or move the gate when a user excludes a question. */
export function referenceCeiling(questions: readonly DiagnosticQuestion[], packs: ShieldInventory) {
  const layers = new Map<string, { finalLevel: number; confidence: number; weight: number }[]>();
  for (const question of questions) {
    const group = layers.get(question.layerName) ?? [];
    group.push({ finalLevel: reachableLevel(question), confidence: 1, weight: Math.max(0, question.scoringWeight ?? 1) });
    layers.set(question.layerName, group);
  }
  const diagnostic = Math.round(diagnosticPercent(Array.from(layers.values(), layerScore)));
  const { scenarios, unscored, percent } = shieldCounts(packs);
  const shield = Math.round(percent);
  const limits: Record<string, number> = { Score: diagnostic, Shield: shield };
  const score = weightedScore(Object.keys(MODULE_WEIGHTS).map(name => ({ name, score: limits[name] ?? 100 })));
  return { score, grade: scoreToGrade(score), canReach: levelReach(questions).canReach, questions: questions.length, diagnostic, shield, unscored, scenarios };
}

export function referenceCeilingLine(ceiling: ReturnType<typeof referenceCeiling>, ci: boolean): string {
  const title = ci ? "::notice title=AMC Reference ceiling::" : "AMC reference ceiling ";
  const reach = Object.entries(ceiling.canReach).map(([level, count]) => `${level} ${count}`).join(", ");
  return title + `${ceiling.score}/100 (${ceiling.grade}) with all ${ceiling.questions} questions applicable and ${ceiling.unscored} of ${ceiling.scenarios} Shield scenarios outside binary scoring. This arithmetic upper bound assumes six perfect modules. A workspace may never reach it. Question counts by reachable level are ${reach}.`;
}
