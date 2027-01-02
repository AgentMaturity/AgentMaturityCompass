import { lstatSync } from "node:fs";
import { join } from "node:path";
import { verifyAmcConfigSignature } from "../config/amcConfigSignature.js";
import { verifyGatewayConfigSignature } from "../gateway/config.js";
import { verifyActionPolicySignature } from "../governor/actionPolicyEngine.js";
import { verifyToolsConfigSignature } from "../toolhub/toolhubValidators.js";
import { createFirstApprovalPolicy, verifyApprovalPolicySignature } from "../approvals/approvalPolicyEngine.js";
import { verifyAgentConfigSignature, verifyFleetConfigSignature } from "../fleet/registry.js";
import { resolveAgentId } from "../fleet/paths.js";
import { verifyAdaptersConfigSignature } from "../adapters/adapterConfigStore.js";
import { verifyBudgetsConfigSignature } from "../budgets/budgets.js";
import { verifyLanModeSignature } from "../pairing/lanMode.js";
import { assertNoUsers, listVerifiedUsers, verifyUsersConfigSignature } from "../auth/authApi.js";
import { verifyOpsPolicySignature } from "../ops/policy.js";
import { verifyForecastPolicySignature } from "../forecast/forecastStore.js";
import { verifyValuePolicySignature } from "../value/valueStore.js";
import { initPluginWorkspaceAsync, verifyPluginWorkspace } from "../plugins/pluginApi.js";
import { checkNotaryTrust, verifyTrustConfigSignature } from "../trust/trustConfig.js";
import { verifyMechanicTargetsSignature } from "../mechanic/targetsStore.js";
import { verifyMechanicProfilesSignature } from "../mechanic/profiles.js";
import { verifyMechanicTuningSignature } from "../mechanic/tuningStore.js";
import { verifyPromptPolicySignature } from "../prompt/promptPolicyStore.js";

export const DESKTOP_SESSION_PROTOCOL = "amc-studio-desktop/1";

/** The desktop gate and the Studio audit must judge the same signed settings. */
export function studioSignatures(workspace: string, agentId: string, readonly = false) {
  const controls = {
    gatewayValid: verifyGatewayConfigSignature(workspace).valid,
    actionPolicyValid: verifyActionPolicySignature(workspace).valid,
    toolsValid: verifyToolsConfigSignature(workspace).valid,
    opsPolicyValid: verifyOpsPolicySignature(workspace).valid,
    fleetValid: verifyFleetConfigSignature(workspace).valid,
    agentValid: verifyAgentConfigSignature(workspace, agentId).valid,
    trustValid: verifyTrustConfigSignature(workspace).valid
  };
  const policies = {
    promptPolicyValid: verifyPromptPolicySignature(workspace).valid,
    mechanicTargetsValid: verifyMechanicTargetsSignature(workspace).valid,
    mechanicProfilesValid: verifyMechanicProfilesSignature(workspace).valid,
    mechanicTuningValid: verifyMechanicTuningSignature(workspace).valid
  };
  const approval = verifyApprovalPolicySignature(workspace);
  const users = verifyUsersConfigSignature(workspace);
  const lan = verifyLanModeSignature(workspace);
  const plugins = verifyPluginWorkspace({ workspace, readonly });
  const required = Object.values(controls).every(Boolean);
  const policyReady = Object.values(policies).every(Boolean);
  const trusted = required && approval.valid && (users.valid || !users.signatureExists) && lan.valid && plugins.ok;
  const audit = { ...controls, ...policies, approvalPolicyValid: approval.valid, usersValid: users.valid,
    lanValid: lan.valid, pluginsValid: plugins.ok, pluginErrors: plugins.errors };
  return { required, policyReady, trusted, audit, approval, users, lan, plugins };
}

export class DesktopSettingsError extends Error {
  constructor() {
    super("Desktop startup stopped. AMC could not verify the workspace settings. Keep the workspace intact and restore its signed settings from a trusted backup.");
  }
}

function absent(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) === undefined;
}

/** Only a launcher that just initialized an empty folder can request the two missing defaults. */
async function check(workspace: string, mode: "new" | "setup" | "existing"): Promise<void> {
  let state = studioSignatures(workspace, resolveAgentId(workspace), true);
  // The running Studio can append an audit event while we verify the first approval receipt.
  // Discard that snapshot and repeat the read-only checks once. Never repeat setup or a write.
  if (mode === "existing" && state.approval.receiptChanged) {
    state = studioSignatures(workspace, resolveAgentId(workspace), true);
  }
  if (!state.required || !state.policyReady || !state.lan.valid || (!state.lan.signatureExists && !absent(state.lan.sigPath)) ||
      !verifyAmcConfigSignature(workspace).valid || !verifyBudgetsConfigSignature(workspace).valid ||
      !verifyAdaptersConfigSignature(workspace).valid || !verifyForecastPolicySignature(workspace).valid ||
      !verifyValuePolicySignature(workspace).valid) throw new DesktopSettingsError();
  if (mode === "existing") {
    if (!state.users.valid || listVerifiedUsers(workspace).users.length === 0) throw new DesktopSettingsError();
  } else {
    assertNoUsers(workspace);
  }
  if (mode === "new") {
    if (!absent(state.approval.path) || !absent(state.approval.sigPath) || !absent(join(workspace, ".amc", "plugins"))) throw new DesktopSettingsError();
  } else if (!state.trusted || !state.plugins.registries.signatureExists || !state.plugins.lock.signatureExists) {
    throw new DesktopSettingsError();
  }
  if (!(await checkNotaryTrust(workspace)).ok) throw new DesktopSettingsError();
}

export async function assertDesktopSettings(workspace: string, mode: "setup" | "existing"): Promise<void> {
  try { await check(workspace, mode); }
  catch { throw new DesktopSettingsError(); }
}

export async function prepareNewDesktopSettings(workspace: string): Promise<void> {
  try {
    await check(workspace, "new");
    await initPluginWorkspaceAsync({ workspace });
    await createFirstApprovalPolicy(workspace);
    await check(workspace, "setup");
  } catch { throw new DesktopSettingsError(); }
}
