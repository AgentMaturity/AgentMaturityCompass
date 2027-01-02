import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { applyStarterProfile } from "../src/setup/starterProfiles.js";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { listApprovalRequests } from "../src/approvals/approvalChainStore.js";
import { agentCall } from "./helpers/agentCall.js";

// As in starterProfiles, offer the confined shell on either test host. No command should run.
const backend = vi.hoisted(() => ({ available: () => ({ ok: true }), run: vi.fn() }));
vi.mock("../src/sandbox/bwrapBackend.js", async original => ({
  ...await original<typeof import("../src/sandbox/bwrapBackend.js")>(), bwrapBackend: () => ({ kind: "bwrap", ...backend })
}));
vi.mock("../src/sandbox/seatbeltNativeShell.js", async original => ({
  ...await original<typeof import("../src/sandbox/seatbeltNativeShell.js")>(), seatbeltNativeShell: () => ({ kind: "seatbelt", ...backend })
}));

afterEach(() => vi.unstubAllEnvs());
test.each([true, false])("the shell asks for the signed HIGH quorum (coding %s)", async coding => {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "shell-approval-")));
  try {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
    initWorkspace({ workspacePath: workspace });
    applyStarterProfile(workspace, "coding", { username: "owner", password: randomUUID() });
    if (!coding) initApprovalPolicy(workspace);
    const call = await agentCall({ workspace, tool: "bash", args: { command: "echo hello" } });
    expect(call.asked, call.content).toEqual(["bash"]);
    expect(listApprovalRequests({ workspace })).toMatchObject([{ actionClass: "WRITE_HIGH",
      requiredApprovals: coding ? 1 : 2, requireDistinctUsers: !coding }]);
    expect(backend.run).not.toHaveBeenCalled();
  } finally { rmSync(workspace, { recursive: true, force: true }); }
});
