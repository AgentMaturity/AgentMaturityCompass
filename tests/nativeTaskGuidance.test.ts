// Run a task setup names each unmet workspace-tool condition (the readiness, firewall, signature and quorum checks).
import { afterEach, describe, expect, test, vi } from "vitest";
import * as approvals from "../src/approvals/approvalPolicyEngine.js";
import * as budgets from "../src/budgets/budgets.js";
import * as firewall from "../src/runtime/firewall.js";
import { workspaceToolBlockers } from "../src/studio/nativeTaskGuidance.js";

function conditions(input: { integrity: "trusted" | "invalid" | "uninitialized"; reason?: string | null; quorum?: number | null; signed?: boolean }) {
  vi.spyOn(firewall, "inspectRuntimeFirewallPolicy").mockReturnValue({ integrity: input.integrity, reason: input.reason ?? null } as ReturnType<typeof firewall.inspectRuntimeFirewallPolicy>);
  vi.spyOn(approvals, "loadApprovalPolicy").mockReturnValue({ approvalPolicy: { actionClasses: input.quorum === null ? {} : { WRITE_HIGH: { requiredApprovals: input.quorum ?? 1 } } } } as unknown as ReturnType<typeof approvals.loadApprovalPolicy>);
  vi.spyOn(approvals, "verifyApprovalPolicySignature").mockReturnValue({ valid: input.signed ?? true } as ReturnType<typeof approvals.verifyApprovalPolicySignature>);
  vi.spyOn(budgets, "verifyBudgetsConfigSignature").mockReturnValue({ valid: input.signed ?? true } as ReturnType<typeof budgets.verifyBudgetsConfigSignature>);
  return workspaceToolBlockers("/workspace", ["no signed runtime firewall policy — run: amc firewall enable"].slice(input.integrity === "uninitialized" ? 0 : 1));
}
afterEach(() => { vi.restoreAllMocks(); });

describe("workspaceToolBlockers", () => {
  test("all conditions met: no blockers and a trusted firewall", () => {
    expect(conditions({ integrity: "trusted" })).toEqual({ blockers: [], firewallTrusted: true });
  });

  test("a firewall policy that does not verify gives its own reason and where to look", () => {
    expect(conditions({ integrity: "invalid", reason: "Runtime Firewall policy journal invalid: no checkpoint." }).blockers)
      .toEqual(["Runtime Firewall policy journal invalid: no checkpoint. — inspect: amc firewall status"]);
    expect(conditions({ integrity: "invalid", reason: null }).blockers).toEqual(["the runtime firewall policy does not verify — inspect: amc firewall status"]);
  });

  test("a missing firewall stays the readiness blocker only", () => {
    expect(conditions({ integrity: "uninitialized" })).toEqual({ blockers: ["no signed runtime firewall policy — run: amc firewall enable"], firewallTrusted: false });
  });

  test("failed signatures and a missing or zero quorum are each named", () => {
    expect(conditions({ integrity: "trusted", signed: false, quorum: 0 }).blockers).toEqual(["the approval policy signature does not verify",
      "the budgets signature does not verify", "the WRITE_HIGH approval policy has no reviewer quorum"]);
    expect(conditions({ integrity: "trusted", quorum: null }).blockers).toEqual(["the WRITE_HIGH approval policy has no reviewer quorum"]);
  });
});
