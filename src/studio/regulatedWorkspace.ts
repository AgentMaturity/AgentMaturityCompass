import { existsSync } from "node:fs";
import { join } from "node:path";
import { a4FloorFor, loadVerifiedApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import { regulatedLeaseProfile } from "../leases/regulatedProfile.js";
import { planRequiresPrincipal } from "../tools/guards/compiledPolicyGuard.js";

export function regulatedWorkspace(workspace: string): boolean {
  return existsSync(join(workspace, "amc-control-plans", "regulated-starter")) || planRequiresPrincipal(workspace);
}

/** No regulated start, no active control plan, no regulated floor in the approval rules. Rules that do not verify are not ordinary. */
export function ordinaryWorkspace(workspace: string): boolean {
  const { policy, verdict } = loadVerifiedApprovalPolicy(workspace);
  return verdict !== "unsigned" && (policy === null || a4FloorFor(policy).regulated !== true)
    && !regulatedWorkspace(workspace) && !regulatedLeaseProfile(workspace).regulated;
}
