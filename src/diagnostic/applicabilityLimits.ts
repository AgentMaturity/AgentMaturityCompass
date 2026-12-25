import type { DiagnosticQuestion } from "../types.js";

export const MAX_EXCLUDED_PERCENT = 20;
export const MIN_COUNTED_PER_LAYER = 1;

type Scope = ReadonlyArray<Pick<DiagnosticQuestion, "id" | "layerName">>;

/** Evaluate the signed answers against the full assessment even when displaying a small sample. */
export function applicabilityLimit(scope: Scope, answers: Readonly<Record<string, string>>) {
  const remaining = new Map<string, number>();
  let marked = 0;
  for (const { id, layerName } of scope) {
    const excluded = Object.hasOwn(answers, id);
    if (excluded) marked++;
    remaining.set(layerName, (remaining.get(layerName) ?? 0) + (excluded ? 0 : 1));
  }
  const layer = [...remaining].find(([, count]) => count < MIN_COUNTED_PER_LAYER)?.[0];
  if (marked * 100 <= scope.length * MAX_EXCLUDED_PERCENT && !layer) return null;
  const reason = layer
    ? `Keep at least ${MIN_COUNTED_PER_LAYER} question in the layer “${layer}”.`
    : `The limit is ${MAX_EXCLUDED_PERCENT}% (${Math.floor(scope.length * MAX_EXCLUDED_PERCENT / 100)} of ${scope.length}).`;
  return {
    status: "over_limit" as const, notApplicable: [], requestedCount: marked,
    incompleteReason: `Grade incomplete. ${marked} questions marked as not applicable. ${reason} AMC counts every question until you remove enough marks.`
  };
}
