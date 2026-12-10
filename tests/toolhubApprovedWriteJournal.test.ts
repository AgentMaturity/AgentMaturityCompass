/**
 * P1-02 follow-up: a ToolHub call an approval authorizes is journaled, even in a class ToolHub otherwise runs
 * unjournaled (WRITE_LOW). The approval is spent by the journal's recheck, as P1-54 spends it for consequential classes,
 * so a call whose effect fails leaves a journal execution naming the approval that `amc action` can reconcile, instead
 * of an approval consumed by a call with no record.
 */
import * as childProcess from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test, vi } from "vitest";
import { openActionJournal } from "../src/actions/actionJournal.js";
import { decideApprovalForIntent, verifyApprovalForExecution } from "../src/approvals/approvalEngine.js";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { closeSqlitePool } from "../src/storage/sqlitePool.js";
import { ToolHubService } from "../src/toolhub/toolhubServer.js";
import * as fileExecutor from "../src/toolhub/toolhubExecutors/fs.js";
import { toolhubExecutionId } from "../src/toolhub/toolhubJournal.js";
import { workspaceIdFromDirectory } from "../src/workspaces/workspaceId.js";
import { initWorkspace } from "../src/workspace.js";
import { permitAgentActions } from "./helpers/actionPolicyFixtures.js";

vi.mock("node:child_process", { spy: true });
vi.mock("../src/toolhub/toolhubExecutors/fs.js", { spy: true });

const agentId = "approved-write-agent";
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) {
    closeSqlitePool(`ledger:${dir}:${join(dir, ".amc", "evidence.sqlite")}`);
    rmSync(dir, { recursive: true, force: true });
  }
});

function workspace(): string {
  process.env.AMC_VAULT_PASSPHRASE ??= "toolhub-approved-write-pass";
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-approved-write-")));
  dirs.push(dir);
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  initApprovalPolicy(dir);
  initBudgets(dir, agentId);
  permitAgentActions(dir, agentId);
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  mkdirSync(join(dir, "workspace", "output"), { recursive: true });
  return dir;
}

async function approvedWrite(dir: string, service: ToolHubService, name: string) {
  const intent = service.createIntent({ initiator: "fixture-operator", agentId, toolName: "fs.write",
    args: { path: `./workspace/output/${name}`, content: "new" }, requestedMode: "EXECUTE" });
  const approvalId = intent.approvalRequestId!;
  expect(approvalId).toBeTruthy();
  decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace: dir, agentId, approvalId, decision: "APPROVED",
    mode: "EXECUTE", reason: "fixture review", userId: "owner-a", username: "owner-a", userRoles: ["OWNER"] });
  return service.executeIntent({ intentId: intent.intentId, approvalRequestId: approvalId });
}

test("an approved WRITE_LOW call whose write fails is journaled with its approval, not consumed unrecorded", async () => {
  const dir = workspace();
  const service = new ToolHubService(dir);
  try {
    // The parent directory does not exist, so the write itself fails.
    const intent = service.createIntent({ initiator: "fixture-operator", agentId, toolName: "fs.write",
      args: { path: "./workspace/output/missing/out.txt", content: "x" }, requestedMode: "EXECUTE" });
    expect(intent.approvalRequestId).toBeTruthy();
    const approvalId = intent.approvalRequestId!;
    decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace: dir, agentId, approvalId, decision: "APPROVED", mode: "EXECUTE", reason: "fixture review",
      userId: "owner-a", username: "owner-a", userRoles: ["OWNER"] });
    const result = await service.executeIntent({ intentId: intent.intentId, approvalRequestId: approvalId }).catch((error: unknown) => ({ thrown: String(error) }));
    expect(result).not.toHaveProperty("thrown");
    const executionId = toolhubExecutionId(workspaceIdFromDirectory(dir), intent.intentId);
    const journal = openActionJournal(dir);
    try {
      const row = journal.get(executionId);
      expect(row).toBeTruthy();
      expect(["outcome_unknown", "completed"]).toContain(row!.state);
    } finally { journal.close(); }
    expect(verifyApprovalForExecution({ workspace: dir, approvalId, expectedAgentId: agentId, expectedIntentId: intent.intentId,
      expectedToolName: "fs.write", expectedActionClass: "WRITE_LOW" }).status).toBe("CONSUMED");
  } finally { service.close(); }
});

test.skipIf(process.platform !== "win32")("native Windows read-only refusal does not block the next approved write", async () => {
  const dir = workspace();
  const service = new ToolHubService(dir);
  const refusedPath = join(dir, "workspace", "output", "refused.txt");
  try {
    writeFileSync(refusedPath, "old");
    chmodSync(refusedPath, 0o444);
    const refusal = await approvedWrite(dir, service, "refused.txt");
    expect(refusal).toMatchObject({ action: { state: "completed", evidenceComplete: true }, result: { error: expect.any(String) } });
    expect(readFileSync(refusedPath, "utf8")).toBe("old");
    expect(await approvedWrite(dir, service, "later.txt")).toMatchObject({ action: { state: "completed", evidenceComplete: true } });
    expect(readFileSync(join(dir, "workspace", "output", "later.txt"), "utf8")).toBe("new");
  } finally {
    service.close();
    chmodSync(refusedPath, 0o644);
  }
});

test.skipIf(process.platform !== "linux")("simulated Windows ToolHub refusal does not block the next approved write", async () => {
  const dir = workspace();
  const service = new ToolHubService(dir);
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const { executeFsWrite } = await vi.importActual<typeof fileExecutor>("../src/toolhub/toolhubExecutors/fs.js");
  const refusedPath = join(dir, "workspace", "output", "refused.txt");
  writeFileSync(refusedPath, "old");
  const execute = vi.spyOn(fileExecutor, "executeFsWrite").mockImplementation(params => {
    const acl = vi.spyOn(childProcess, "spawnSync").mockReturnValue({ status: 1, stdout: "" } as never);
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    try { return executeFsWrite(params); }
    finally {
      Object.defineProperty(process, "platform", platform);
      acl.mockRestore();
    }
  });
  try {
    const refusal = await approvedWrite(dir, service, "refused.txt");
    expect(refusal).toMatchObject({ action: { state: "completed" }, result: { error: "Could not stage the replacement with the destination DACL." } });
    expect(readFileSync(refusedPath, "utf8")).toBe("old");
    expect(await approvedWrite(dir, service, "later.txt")).toMatchObject({ action: { state: "completed" } });
    expect(readFileSync(join(dir, "workspace", "output", "later.txt"), "utf8")).toBe("new");
  } finally {
    execute.mockRestore();
    service.close();
  }
});
