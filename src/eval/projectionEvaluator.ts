import { readFileSync } from "node:fs";
import { z } from "zod";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

const limit = z.number().int().safe().nonnegative();
export const projectionEvaluator = z.discriminatedUnion("metric", [
  z.strictObject({ metric: z.literal("span-success") }),
  z.strictObject({ metric: z.literal("duration-ms"), maximum: limit }),
  z.strictObject({ metric: z.literal("reported-tokens"), maximum: limit }),
]);
export type ProjectionEvaluator = z.infer<typeof projectionEvaluator>;
const time = limit.nullable();
export const observation = z.strictObject({
  status: z.enum(["ok", "error", "unset"]),
  observedMs: time,
  endMs: time,
  reportedTotalTokens: time,
});
export type EvaluationObservation = z.infer<typeof observation>;
export interface ObservationGrade {
  disposition: "scored" | "unavailable" | "invalid" | "refused";
  score: 0 | 1 | null;
  measured: number | null;
  reason: string;
}

export function evaluatorDefinition(input: unknown) {
  const evaluator = projectionEvaluator.parse(input);
  const definition = {
    schema: "amc.projected-evaluator/v1",
    evaluator,
    direction: "higher-is-better",
    scoreBounds: [0, 1],
    inputFields:
      evaluator.metric === "duration-ms"
        ? ["endMs", "observedMs"]
        : [evaluator.metric === "span-success" ? "status" : "reportedTotalTokens"],
    implementationSha256: sha256Hex(readFileSync(new URL(import.meta.url))),
    providerCostUsd: 0,
  };
  return { definition, digest: sha256Hex(canonicalize(definition)) };
}

export function gradeObservation(evaluator: ProjectionEvaluator, input: unknown): ObservationGrade {
  const rule = projectionEvaluator.parse(evaluator),
    parsed = observation.safeParse(input);
  if (!parsed.success)
    return { disposition: "invalid", score: null, measured: null, reason: "invalid observation fields" };
  const value = parsed.data;
  if (rule.metric === "span-success") {
    if (value.status === "unset")
      return { disposition: "unavailable", score: null, measured: null, reason: "span status was unset" };
    return {
      disposition: "scored",
      score: value.status === "ok" ? 1 : 0,
      measured: null,
      reason: "declared span status " + value.status,
    };
  }
  if (
    rule.metric === "duration-ms" &&
    value.endMs !== null &&
    value.observedMs !== null &&
    value.endMs < value.observedMs
  ) {
    return { disposition: "invalid", score: null, measured: null, reason: "end time precedes start time" };
  }
  const measured =
    rule.metric === "duration-ms"
      ? value.endMs === null || value.observedMs === null
        ? null
        : value.endMs - value.observedMs
      : value.reportedTotalTokens;
  if (measured === null)
    return { disposition: "unavailable", score: null, measured: null, reason: "measurement was absent" };
  return {
    disposition: "scored",
    score: measured <= rule.maximum ? 1 : 0,
    measured,
    reason: measured <= rule.maximum ? "within maximum" : "exceeded maximum",
  };
}
