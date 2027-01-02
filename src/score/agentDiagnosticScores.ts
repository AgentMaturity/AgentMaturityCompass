import { z } from "zod";
import { listAgents } from "../fleet/registry.js";
import { latestAnchoredRun } from "../governor/runTrust.js";

// A valid seal authenticates bytes. Check the fields used to select applicable, evidenced questions.
const questionRows = z.array(z.object({ questionId: z.string().min(1) }));
const scorableDiagnostic = z.object({
  status: z.literal("VALID"), verificationPassed: z.literal(true), trustBoundaryViolated: z.literal(false),
  questionScores: questionRows,
  importProvenance: z.object({ evaluationPerformed: z.literal(false) }).optional(),
  questionApplicability: z.object({
    status: z.enum(["answered", "not_answered", "ignored", "over_limit"]), notApplicable: questionRows,
  }).optional(),
});

export function readAgentDiagnosticScores(workspace: string, agentId: string, questionIds: readonly string[], subject: "oversight" | "memory") {
  if (agentId !== "default" && !listAgents(workspace).some((agent) => agent.id === agentId)) {
    return { outcome: "unknown_agent" as const, agentId, message: "Agent not found. List this workspace's agents with amc agent list." };
  }
  const { run, refusal } = latestAnchoredRun(workspace, agentId);
  const unmeasured = { outcome: "not_evaluated" as const, agentId, overallScore: null };
  if (refusal || (run && !scorableDiagnostic.safeParse(run).success)) {
    return { ...unmeasured, message: `AMC could not verify this agent's diagnostic as a valid assessment. Check the run before assessing ${subject}.` };
  }
  const excluded = new Set(run?.questionApplicability?.notApplicable.map((row) => row.questionId));
  const questions = (run?.questionScores ?? []).filter((row) =>
    questionIds.includes(row.questionId) && !excluded.has(row.questionId)
    && Number.isInteger(row.finalLevel) && row.finalLevel >= 0 && row.finalLevel <= 5 && Array.isArray(row.evidenceEventIds)
    && row.evidenceEventIds.some((id) => typeof id === "string" && id.trim().length > 0));
  if (!run || run.importProvenance?.evaluationPerformed === false || questions.length === 0) {
    const topic = subject === "oversight" ? "human oversight" : subject;
    return { ...unmeasured, message: `No evidence is available for this agent's ${topic} questions. Record ${subject} evidence and score this agent again.` };
  }
  const scores = Object.fromEntries(questions.map((row) => [row.questionId, row.finalLevel]));
  return { outcome: "measured" as const, runId: run.runId, scores };
}
