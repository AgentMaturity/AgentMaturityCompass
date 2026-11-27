/**
 * Which session start authentication a workspace gets: `incremental` (the default, sessionStartMark.ts) or `full`.
 *
 * `full` comes from either place, and the stricter one wins:
 * - the organisation floor on this machine: `sessions.startAuthentication: full` (src/managed/managedPolicy.ts), which
 *   a workspace cannot change;
 * - the workspace's signed `.amc/amc.config.yaml`: `sessions: { startAuthentication: full }`.
 *
 * Choosing `full` needs no signature, because it only adds checks. A config whose signature exists but does not verify,
 * or a `sessions` value that does not parse, gives `full`, and so does a refused organisation floor. A config with no
 * signature file and no setting gives `incremental`, so whoever can write the workspace can remove the workspace
 * setting; only the organisation floor binds against that.
 * Even in incremental mode a start runs the full check when the last full pass on this machine is older than
 * FULL_START_MAX_AGE_MS, so a long-lived workspace is fully re-checked at start at least once a day.
 */
import YAML from "yaml";
import { verifyAmcConfigSignature } from "../config/amcConfigSignature.js";
import { CONFIG_REL } from "../keys/keysConfig.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { readContainedOrNull } from "../utils/containedFs.js";

/** The longest a workspace goes between full start authentications on one machine: 24 hours. */
export const FULL_START_MAX_AGE_MS = 24 * 3_600_000;

export type StartAuthentication = "full" | "incremental";
export type StartPolicyReason = "default" | "organisation-floor" | "workspace-config" | "config-signature-invalid" | "config-unreadable";

function workspaceSetting(workspace: string): { readonly mode: StartAuthentication; readonly reason: StartPolicyReason } {
  let value: unknown;
  try {
    const bytes = readContainedOrNull(workspace, CONFIG_REL, 1024 * 1024);
    value = bytes === null ? undefined : (YAML.parse(bytes.toString("utf8")) as { sessions?: { startAuthentication?: unknown } } | null)?.sessions?.startAuthentication;
  } catch { return { mode: "full", reason: "config-unreadable" }; }
  if (value === "full") return { mode: "full", reason: "workspace-config" };
  if (value !== undefined && value !== "incremental") return { mode: "full", reason: "config-unreadable" };
  const signature = verifyAmcConfigSignature(workspace);
  if (signature.signatureExists && !signature.valid) return { mode: "full", reason: "config-signature-invalid" };
  return { mode: "incremental", reason: "default" };
}

export function startAuthenticationPolicy(workspace: string): { readonly mode: StartAuthentication; readonly reason: StartPolicyReason } {
  const managed = loadManagedState();
  if (managed.state === "refused" || (managed.state === "active" && managed.policy.floor.sessions?.startAuthentication === "full")) {
    return { mode: "full", reason: "organisation-floor" };
  }
  return workspaceSetting(workspace);
}
