import { canaryOwner, readCanaryState } from "./canaryPlan.js";
import { monitoringMeta } from "./monitoringEvidence.js";
import { readVerifiedUpdateSession } from "./updateEvidenceReader.js";
import { updatePolicyRowsOf } from "./updatePolicyEvidence.js";

/**
 * HP-42 shadow run preflight: every check that does not need a model call. A shadow sends the user's input to a model
 * again, so it is off by default, person-run, and limited to a baseline session's first turn (a later turn would lack
 * its history). The organisation floor has no shadow switch, so it cannot forbid shadowing yet.
 */
export function shadowPreflight(input: { workspace: string; agentId: string; sessionId: string; sessionTokenFile: string }): never {
  const { workspace, agentId, sessionId } = input;
  canaryOwner(workspace, input.sessionTokenFile, "Starting a shadow run");
  const state = readCanaryState(workspace, agentId);
  if (state === null || state.change.status !== "active") throw new Error("Shadow runs need an active canary for this agent.");
  const { plan } = state.change;
  if (!plan.shadow.enabled) throw new Error("Shadow runs are off for this canary. Plan a canary with --shadow to allow them.");
  if (plan.shadow.maxRuns === 0 || plan.shadow.maxTokens === 0) throw new Error("The canary's shadow budget is zero.");
  const session = readVerifiedUpdateSession(workspace, sessionId);
  if (session === null || monitoringMeta(session.rows[0]!).agentId !== agentId) throw new Error("No verified session of this agent has that id.");
  const versions = updatePolicyRowsOf(session.rows).filter(row => row.decision !== "refuse").map(row => row.versionDigest);
  if (versions.at(-1) !== plan.baselineVersionDigest) throw new Error("The session did not run the canary's baseline version.");
  if (!session.rows.some(row => row.event_type === "user/message")) throw new Error("The session has no recorded user input.");
  // lane-monitor2: seam needed. A shadow must run exactly the candidate version: its digest covers the composition
  // (routes, prompt sections, approval gate, sources) and the tool schemas, which only the deployed run path builds.
  // AMC cannot rebuild that composition from the candidate's manifest or harness record, and running another
  // configuration would resend the user's input under an unapproved version. Until the seam exists, refuse here.
  throw new Error(`Shadow execution is not available yet: AMC cannot compose the candidate version ${plan.candidateVersionDigest} `
    + "outside its deployed run path. No model was called and no input was sent.");
}
