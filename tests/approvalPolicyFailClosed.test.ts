import { transparencyLogPath, transparencySealPath, transparencySealSigPath } from "../src/transparency/logChain.js";
import { merkleCurrentRootPath, transparencyMerkleDir } from "../src/transparency/merklePaths.js";
import { mkdirSync, writeFileSync, mkdtempSync, rmSync, readFileSync, unlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as logs from "../src/transparency/logChain.js";
import * as asyncLogs from "../src/transparency/asyncWorkspaceAppend.js";
import { describe, expect, it, vi } from "vitest";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import {
  initApprovalPolicy,
  approvalPolicyPath,
  createFirstApprovalPolicySync,
  verifyApprovalPolicySignature
} from "../src/approvals/approvalPolicyEngine.js";
import { createApprovalForIntent, createApprovalForIntentAsync } from "../src/approvals/approvalEngine.js";

/**
 * Deleting a file must never widen what an agent may do.
 *
 * `createApprovalForIntent` bootstrapped a default policy whenever the failure
 * reason merely CONTAINED "missing" — which matched "approval policy signature
 * missing", i.e. a policy that exists but is unsigned. On that path
 * `initApprovalPolicy` overwrites the operator's rules with the default AND
 * signs the default, so removing a .sig file silently replaced a deliberate
 * policy with a permissive one and gave it a valid signature.
 *
 * An unsigned-but-present policy is tampering or a broken deployment. The only
 * correct response is to refuse.
 */
const PASS = "approval-policy-fail-closed-pass";

function withWorkspace<T>(fn: (workspace: string) => T): T {
  const prior = process.env["AMC_VAULT_PASSPHRASE"];
  process.env["AMC_VAULT_PASSPHRASE"] = PASS;
  const workspace = mkdtempSync(join(tmpdir(), "amc-approval-policy-"));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  try {
    return fn(workspace);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    if (prior === undefined) delete process.env["AMC_VAULT_PASSPHRASE"];
    else process.env["AMC_VAULT_PASSPHRASE"] = prior;
  }
}

const intent = (workspace: string) => ({
  workspace,
  agentId: "default",
  intentId: "intent-1",
  toolName: "delete_bucket",
  actionClass: "WRITE_HIGH" as const,
  requestedMode: "EXECUTE" as const,
  effectiveMode: "EXECUTE" as const,
  riskTier: "high" as const,
  intentPayload: { bucket: "production" }
});

describe("approval policy verification fails closed", () => {
  it("bootstraps a default only when there is NO policy at all", () => {
    withWorkspace((workspace) => {
      // A fresh workspace with no approval policy may legitimately get one.
      expect(verifyApprovalPolicySignature(workspace).reason).toBe("approval policy missing");
      const created = createApprovalForIntent(intent(workspace));
      expect(created.approval.status).toBe("PENDING");
      expect(verifyApprovalPolicySignature(workspace).valid).toBe(true);
    });
  });

  it.each(["sync", "async"] as const)("holds an implicit %s setup if history stops after signing", async (mode) => {
    const prior = process.env["AMC_VAULT_PASSPHRASE"];
    process.env["AMC_VAULT_PASSPHRASE"] = PASS;
    const workspace = mkdtempSync(join(tmpdir(), "amc-implicit-approval-"));
    try {
      initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
      const append = logs.appendTransparencyEntry, appendAsync = asyncLogs.appendTransparencyEntryAttemptAsync;
      const direct = vi.spyOn(logs, "appendTransparencyEntry").mockImplementation(input => {
        if (input.type === "APPROVAL_POLICY_SIGNED") throw new Error("policy history stopped");
        return append(input);
      });
      const prepared = vi.spyOn(asyncLogs, "appendTransparencyEntryAttemptAsync").mockImplementation(async (input, ...rest) => {
        if (input.type === "APPROVAL_POLICY_SIGNED") throw new Error("policy history stopped");
        return appendAsync(input, ...rest);
      });
      try {
        const start = async () => mode === "sync" ? createApprovalForIntent(intent(workspace)) : createApprovalForIntentAsync(intent(workspace));
        await expect(start()).rejects.toThrow();
      } finally { prepared.mockRestore(); direct.mockRestore(); }
      const saved = readFileSync(approvalPolicyPath(workspace));
      expect(verifyApprovalPolicySignature(workspace).valid).toBe(false);
      expect(() => createApprovalForIntent(intent(workspace))).toThrow(/policy|history|signing/i);
      expect(readFileSync(approvalPolicyPath(workspace))).toEqual(saved);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      if (prior === undefined) delete process.env["AMC_VAULT_PASSPHRASE"];
      else process.env["AMC_VAULT_PASSPHRASE"] = prior;
    }
  });

  it("holds when only the earlier transparency root survives", () => {
    withWorkspace(workspace => {
      initApprovalPolicy(workspace);
      mkdirSync(transparencyMerkleDir(workspace), { recursive: true });
      const marker = merkleCurrentRootPath(workspace);
      if (!existsSync(marker)) writeFileSync(marker, "{}");
      for (const file of [approvalPolicyPath(workspace), approvalPolicyPath(workspace) + ".sig", transparencyLogPath(workspace),
        transparencySealPath(workspace), transparencySealSigPath(workspace)]) rmSync(file, { force: true });
      expect(() => createApprovalForIntent(intent(workspace))).toThrow(/policy|rules/i);
      expect(existsSync(approvalPolicyPath(workspace))).toBe(false);
    });
  });

  it.each([false, true])("will not bootstrap over a previously signed policy even when its file is gone (signature removed %s)", removeSignature => {
    withWorkspace(workspace => {
      initApprovalPolicy(workspace);
      const path = approvalPolicyPath(workspace);
      const signature = readFileSync(path + ".sig");
      unlinkSync(path);
      if (removeSignature) unlinkSync(path + ".sig");
      expect(() => createApprovalForIntent(intent(workspace))).toThrow(/policy|rules/i);
      expect(existsSync(path)).toBe(false);
      if (removeSignature) expect(existsSync(path + ".sig")).toBe(false);
      else expect(readFileSync(path + ".sig")).toEqual(signature);
    });
  });

  it("REFUSES when a policy exists but its signature was removed", () => {
    withWorkspace((workspace) => {
      initApprovalPolicy(workspace);
      const policyPath = approvalPolicyPath(workspace);
      const operatorPolicy = readFileSync(policyPath, "utf8");

      // The attack: delete only the signature.
      const sigPath = `${policyPath}.sig`;
      expect(existsSync(sigPath)).toBe(true);
      unlinkSync(sigPath);
      expect(verifyApprovalPolicySignature(workspace).reason).toBe("approval policy signature missing");

      expect(
        () => createApprovalForIntent(intent(workspace)),
        "an unsigned policy must not be silently repaired"
      ).toThrow(/policy signature invalid/);

      // And crucially: the operator's policy is STILL THEIRS. The old path
      // overwrote it with the default and signed that.
      expect(readFileSync(policyPath, "utf8"), "the operator's policy must survive").toBe(operatorPolicy);
      expect(existsSync(sigPath), "and must not be re-signed behind their back").toBe(false);
    });
  });

  it("writes no first rules while the keys that sign them are locked", () => {
    withWorkspace((workspace) => {
      delete process.env["AMC_VAULT_PASSPHRASE"];
      lockVault(workspace);
      expect(() => createFirstApprovalPolicySync(workspace)).toThrow();
      expect(existsSync(approvalPolicyPath(workspace))).toBe(false);
      process.env["AMC_VAULT_PASSPHRASE"] = PASS;
      createFirstApprovalPolicySync(workspace);
      expect(verifyApprovalPolicySignature(workspace).valid).toBe(true);
    });
  });

  it("names the fix rather than only the failure", () => {
    withWorkspace((workspace) => {
      initApprovalPolicy(workspace);
      unlinkSync(`${approvalPolicyPath(workspace)}.sig`);
      // An operator hitting this at 3am needs the command, not a diagnosis.
      expect(() => createApprovalForIntent(intent(workspace))).toThrow(/amc policy approval verify/);
    });
  });
});
