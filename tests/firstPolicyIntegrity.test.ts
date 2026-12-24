import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { startFacts } from "../src/a4/a4Onboarding.js";
import { approvalPolicyPath, canCreateFirstApprovalPolicy, createFirstApprovalPolicy,
  loadVerifiedApprovalPolicy, verifyApprovalPolicySignature } from "../src/approvals/approvalPolicyEngine.js";
import { appendTransparencyEntry } from "../src/transparency/logChain.js";
import { merkleCurrentRootPath, merkleCurrentRootSigPath } from "../src/transparency/merklePaths.js";
import { assertCommandAllowed, setMode } from "../src/mode/mode.js";
import { sha256Hex } from "../src/utils/hash.js";

let workspace: string;
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "limited-first-policy-test");
  workspace = mkdtempSync(join(tmpdir(), "first-policy-"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(workspace, { recursive: true, force: true }); });

it("refuses first setup before writing when a nonempty signed history has lost its root", async () => {
  appendTransparencyEntry({ workspace, type: "AUDIT_POLICY_APPLIED", agentId: "default",
    artifact: { kind: "policy", id: "test", sha256: "0".repeat(64) } });
  for (const path of [merkleCurrentRootPath(workspace), merkleCurrentRootSigPath(workspace)]) rmSync(path);
  await expect(createFirstApprovalPolicy(workspace)).rejects.toThrow();
  expect(existsSync(approvalPolicyPath(workspace))).toBe(false);
  expect(canCreateFirstApprovalPolicy(workspace)).toBe(false);
  expect(startFacts(workspace, null, false).approvalSetup).toBe("repair");
});

it("a published pair without the first signing event remains on hold after reopening", async () => {
  const path = approvalPolicyPath(workspace);
  await expect(createFirstApprovalPolicy(workspace, () => {
    if (existsSync(path + ".sig")) throw new Error("owner signed out");
  })).rejects.toThrow();
  expect(existsSync(path + ".sig")).toBe(true);
  expect(loadVerifiedApprovalPolicy(workspace).policy).toBeNull();
  expect(verifyApprovalPolicySignature(workspace).valid).toBe(false);
  expect(startFacts(workspace, null, false).approvalSetup).toBe("repair");
});

it("refuses policy approval init in agent mode with usable signing credentials", async () => {
  setMode(workspace, "agent");
  expect(() => assertCommandAllowed(workspace, "policy approval init")).toThrow(/agent mode/);
  await expect(createFirstApprovalPolicy(workspace)).rejects.toThrow(/agent mode/);
  expect(existsSync(approvalPolicyPath(workspace))).toBe(false);
});

it("rechecks the mode before committing the policy", async () => {
  let checks = 0;
  await expect(createFirstApprovalPolicy(workspace, () => {
    if (++checks === 2) setMode(workspace, "agent");
  })).rejects.toThrow(/agent mode/);
  expect(existsSync(approvalPolicyPath(workspace))).toBe(false);
});

it("binds the local owner identifier by digest without copying the name into the policy", async () => {
  const owner = "local-owner-203";
  const result = await createFirstApprovalPolicy(workspace, () => {}, owner);
  const signed = readFileSync(result.path, "utf8");
  expect(signed).toContain("owner-sha256=" + sha256Hex(owner));
  expect(signed).not.toContain(owner);
  expect(loadVerifiedApprovalPolicy(workspace).verdict).toBe("valid");
  expect(startFacts(workspace, null, false).approvalSetup).toBe("ready");
});
