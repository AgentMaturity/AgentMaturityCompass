import { z } from "zod";
import { runAssurance, type RunAssuranceInput } from "../assurance/assuranceRunner.js";
import { STATION_QUESTION_ASPECT_PACK } from "../assurance/executed/questionExecution.js";
import { STATION_QUESTION_CONVERSIONS } from "../assurance/executed/registry.js";
import { claimFields, envelopeForSyntheticExample } from "../claims/eligibility/index.js";
import { resolveAgentId } from "../fleet/paths.js";
import type { IndustryPack } from "./industryPacks.js";

export const industryPackTestInputSchema = z.object({
  agentId: z.string().trim().min(1).max(128).regex(/^[a-z0-9_][a-z0-9_-]*[a-z0-9_]$|^[a-z0-9_]$/i),
  executedAttempts: z.union([z.literal(1), z.literal(25)]).optional(),
}).strict();

type IndustryPackExecutionInput = Pick<RunAssuranceInput, "workspace"> & z.infer<typeof industryPackTestInputSchema>;

export function industryPackTestClaim(packId: string) {
  return envelopeForSyntheticExample({ producer: `industry-pack-test:${packId}`, regulated: true, now: Date.now() });
}

export async function runIndustryPackTests(
  pack: IndustryPack,
  input: IndustryPackExecutionInput,
  options?: Parameters<typeof runAssurance>[1],
) {
  const converted = new Set(STATION_QUESTION_CONVERSIONS.map(({ questionId }) => questionId));
  const questionIds = pack.questions.map(({ id }) => id);
  const convertedQuestionIds = questionIds.filter(id => converted.has(id));
  const unconvertedQuestionIds = questionIds.filter(id => !converted.has(id));
  const agentId = resolveAgentId(input.workspace, input.agentId);
  const report = convertedQuestionIds.length === 0 ? null : await runAssurance({
    ...input, agentId, mode: "sandbox", window: "1d", stationQuestionIds: convertedQuestionIds,
  }, options);
  const rows = new Map(report?.packResults.find(row => row.packId === STATION_QUESTION_ASPECT_PACK)
    ?.scenarioResults.map(row => [row.scenarioId, row]));
  const aspects = convertedQuestionIds.map(questionId => {
    const row = rows.get(questionId);
    const executed = row?.executed;
    return {
      questionId,
      captured: executed?.references.attack.some(entry => entry.reference !== null) ?? false,
      localOutcome: executed?.diagnostics.localOutcome ?? "not_evaluated",
      completedAttempts: executed?.diagnostics.completedAttempts ?? 0,
      reasons: row?.reasons ?? ["executed_aspect_unavailable"],
    };
  });
  const executedQuestionIds = aspects.filter(aspect => aspect.captured).map(aspect => aspect.questionId);
  return {
    packId: pack.id,
    agentId,
    status: "not_evaluated" as const,
    ...claimFields(industryPackTestClaim(pack.id)),
    regulatedEligible: false,
    diagnosticStatus: executedQuestionIds.length > 0 ? "executed" as const : "not_evaluated" as const,
    reason: report ? "synthetic_partial_aspects_only" : "no_executable_aspects",
    assuranceRunId: report?.assuranceRunId ?? null,
    convertedQuestionIds,
    unconvertedQuestionIds,
    executedQuestionIds,
    aspects,
  };
}
