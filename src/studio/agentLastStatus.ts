import { latestRunFile, readRunReportBytes } from "../diagnostic/runReportResolution.js";
import { summarizeDiagnosticEvidenceReadiness } from "../diagnostic/evidenceReadiness.js";
import { sealedRunReportVerifies } from "../diagnostic/reportSeal.js";

interface AgentLatestRunSummary {
  runId: string;
  ts: number;
  integrityIndex: number;
  trustLabel: string;
  status: string;
  /** Whether the run file's seal verifies under this workspace's keys; `status` is what the file says about itself. */
  sealVerified: boolean;
}

export interface AgentStatusResponse {
  agentId: string;
  latestRun: (AgentLatestRunSummary & ReturnType<typeof summarizeDiagnosticEvidenceReadiness>) | null;
}

/** The newest run file's summary for Studio's agent status routes, with whether its seal verifies. */
export function agentLastStatus(workspace: string, agentId: string): AgentStatusResponse {
  const latest = latestRunFile(workspace, agentId);
  if (!latest) {
    return { agentId, latestRun: null };
  }
  let last: Record<string, unknown>;
  try {
    last = JSON.parse(readRunReportBytes(workspace, latest).toString("utf8")) as Record<string, unknown>;
  } catch {
    return { agentId, latestRun: null }; // The selected report may have been replaced.
  }
  return {
    agentId,
    latestRun: {
      runId: String(last.runId ?? ""),
      ts: Number(last.ts ?? 0),
      integrityIndex: Number(last.integrityIndex ?? 0),
      trustLabel: String(last.trustLabel ?? "UNKNOWN"),
      status: String(last.status ?? "INVALID"),
      sealVerified: sealedRunReportVerifies(workspace, last),
      ...summarizeDiagnosticEvidenceReadiness(last as Parameters<typeof summarizeDiagnosticEvidenceReadiness>[0])
    }
  };
}
