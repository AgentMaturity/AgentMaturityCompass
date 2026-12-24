/**
 * `opsPolicy.onlyAis` in the signed file .amc/ops-policy.yaml: AMC refuses sites, tool servers, messages and traces
 * on other computers. It only refuses. The way to the AIs (`provider`) and between the parts of AMC (`bridge`: its gateway, a
 * second signer) stay open, because without them nothing answers and no record gets a signature. A database for the records
 * (Postgres) does not pass this check; the page What leaves this computer names it. A file that does not verify refuses too: AMC cannot know then
 * whether an owner closed the ways.
 */
import { opsPolicyPath, readVerifiedOpsPolicy } from "../ops/policy.js";
import { pathExists } from "../utils/fs.js";
import type { CheckEgressInput } from "./types.js";

const HERE = /^(localhost|127(\.\d+){3}|\[::1\])$/;

/** Whether an owner closed every way but the one to the AIs. Throws when the signature of the file does not verify. */
export const reachesOnlyAis = (workspace: string): boolean =>
  pathExists(opsPolicyPath(workspace)) && readVerifiedOpsPolicy(workspace).policy.opsPolicy.onlyAis === true;

/** Why this call must not go out, or null. It runs after the other rules of checkEgress.ts. */
export function onlyAisRefusal({ workspace, channel, url }: Pick<CheckEgressInput, "workspace" | "channel" | "url">): { readonly detail: string; readonly cause: string } | null {
  if (channel === "provider" || channel === "bridge") return null;
  if (HERE.test(new URL(url).hostname)) return null; // the check before this one refused an address that is none
  try {
    return reachesOnlyAis(workspace)
      ? { detail: "only_ais", cause: "This workspace lets AMC reach only the AIs. An owner can change that in Settings, under Privacy and history." } : null;
  } catch {
    return { detail: "ops_policy_unverifiable", cause: "AMC cannot check the signature of .amc/ops-policy.yaml, so it does not know which ways are open. An owner looks at this file and types amc ops sign." };
  }
}
