import chalk from "chalk";
import { oneLineText } from "../utils/terminalEscape.js";
import { readAgentDiagnosticScores } from "./agentDiagnosticScores.js";
import { assessMemoryMaturity } from "./memoryMaturity.js";

const memoryQuestions = ["AMC-MEM-1.1", "AMC-MEM-1.2", "AMC-MEM-2.1"];

export function assessAgentMemory(workspace: string, agentId: string) {
  const result = readAgentDiagnosticScores(workspace, agentId, memoryQuestions, "memory");
  if (result.outcome !== "measured") return result;
  const profile = assessMemoryMaturity({ agentId, questionScores: result.scores });
  return { ...profile, outcome: result.outcome, runId: result.runId,
    persistenceLevel: profile.metricOutcomes.persistence === "measured" ? profile.persistenceLevel : null,
    continuityLevel: profile.metricOutcomes.continuity === "measured" ? profile.continuityLevel : null,
    integrityLevel: profile.metricOutcomes.integrity === "measured" ? profile.integrityLevel : null,
  };
}

export function formatAgentMemory(result: ReturnType<typeof assessAgentMemory>): string {
  if (result.outcome !== "measured") return result.message;
  const level = (value: number | null) => value === null ? "not evaluated" : `L${value}`;
  const lines = [
    chalk.bold(`Memory Maturity — ${oneLineText(result.agentId)}`),
    `  Persistence: ${level(result.persistenceLevel)}`,
    `  Continuity:  ${level(result.continuityLevel)}`,
    `  Integrity:   ${level(result.integrityLevel)}`,
    `  Overall:     ${result.overallScore}/100 (measured score without a pass/fail threshold)`,
  ];
  if (result.gaps.length > 0) lines.push(chalk.yellow(`  Gaps: ${result.gaps.join("; ")}`));
  return lines.join("\n");
}
