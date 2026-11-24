import chalk from "chalk";
import { readAgentDiagnosticScores } from "./agentDiagnosticScores.js";
import { escapeTerminalControls, oneLineText } from "../utils/terminalEscape.js";
import { assessOversightQuality } from "./humanOversightQuality.js";

const oversightQuestions = ["AMC-HOQ-1", "AMC-HOQ-2", "AMC-HOQ-3", "AMC-HOQ-4"];

/** Score the requested agent's applicable oversight questions from its latest verified, ledger-anchored diagnostic. */
export function assessAgentOversight(workspace: string, agentId: string) {
  const result = readAgentDiagnosticScores(workspace, agentId, oversightQuestions, "oversight");
  if (result.outcome !== "measured") return result;
  return { outcome: result.outcome, runId: result.runId, ...assessOversightQuality({ agentId, scores: result.scores }) };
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
