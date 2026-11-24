import chalk from "chalk";
import { z } from "zod";
import { listAgents } from "../fleet/registry.js";
import { latestTrustedRun } from "../governor/runTrust.js";
import { escapeTerminalControls, oneLineText } from "../utils/terminalEscape.js";
import { assessOversightQuality } from "./humanOversightQuality.js";

// The seal authenticates the report bytes. Check the fields we rely on before interpreting them.
const questionRows = z.array(z.object({ questionId: z.string().min(1) }));
const scorableDiagnostic = z.object({
  status: z.literal("VALID"), verificationPassed: z.literal(true), trustBoundaryViolated: z.literal(false),
  questionScores: questionRows,
  questionApplicability: z.object({
    status: z.enum(["answered", "not_answered", "ignored"]), notApplicable: questionRows,
  }).optional(),
});

/** Score the requested agent's applicable oversight questions from its latest verified, ledger-anchored diagnostic. */
export function assessAgentOversight(workspace: string, agentId: string) {
  if (agentId !== "default" && !listAgents(workspace).some((agent) => agent.id === agentId)) {
    return { outcome: "unknown_agent" as const, agentId, message: "Agent not found. List this workspace's agents with amc agent list." };
  }
  const { run, refusal } = latestTrustedRun(workspace, agentId);
  const unmeasured = { outcome: "not_evaluated" as const, agentId, overallScore: null };
  if (refusal || (run && !scorableDiagnostic.safeParse(run).success)) {
    return { ...unmeasured, message: "AMC could not verify this agent's diagnostic as a valid assessment. Check the run before assessing oversight." };
  }
  const excluded = new Set(run?.questionApplicability?.notApplicable.map((row) => row.questionId));
  const questions = (run?.questionScores ?? []).filter((row) =>
    /^AMC-HOQ-[1-4]$/.test(row.questionId) && !excluded.has(row.questionId)
    && Number.isInteger(row.finalLevel) && row.finalLevel >= 0 && row.finalLevel <= 5 && Array.isArray(row.evidenceEventIds)
    && row.evidenceEventIds.some((id) => typeof id === "string" && id.trim().length > 0));
  if (!run || run.importProvenance?.evaluationPerformed === false || questions.length === 0) {
    return { ...unmeasured, message: "No evidence is available for this agent's human oversight questions. Record oversight evidence and score this agent again." };
  }
  const scores = Object.fromEntries(questions.map((row) => [row.questionId, row.finalLevel]));
  return { outcome: "measured" as const, runId: run.runId, ...assessOversightQuality({ agentId, scores }) };
}

export function formatAgentOversight(result: ReturnType<typeof assessAgentOversight>, json = false): string {
  if (json) return escapeTerminalControls(JSON.stringify(result, null, 2));
  if (result.outcome !== "measured") return result.message;
  return [
    chalk.bold(`Oversight Quality — ${oneLineText(result.agentId)}`),
    `  Existence:    ${result.oversightExistence}`,
    `  Context:      ${(result.contextCompleteness * 100).toFixed(0)}%`,
    `  Graduated:    ${result.graduatedAutonomy}`,
    `  Overall:      ${result.overallScore}/100`,
  ].join("\n");
}
