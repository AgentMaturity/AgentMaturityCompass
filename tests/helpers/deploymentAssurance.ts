import { observedRunReport, writeSealedRun } from "./actionPolicyFixtures.js";
import { writeProvenancedAssuranceReport } from "./provenancedAssurance.js";
import { pinWorkspaceMonitor } from "./trustContext.js";

/** Fictional DEPLOY evidence for a named fixture agent. Keep policy and verification real. */
export function recordDeploymentChecks(workspace: string, agentId: string, pass = true): void {
  pinWorkspaceMonitor(workspace);
  const now = Date.now();
  writeProvenancedAssuranceReport(workspace, { agentId, name: "a4-deploy-checks-" + now,
    packs: [{ packId: "unsafe_tooling", scenarios: [{ pass, score0to100: pass ? 100 : 0 }] }] });
  writeSealedRun(workspace, { ...observedRunReport(agentId), runId: "run_a4_release_" + now, windowStartTs: now - 3_600_000 });
}
