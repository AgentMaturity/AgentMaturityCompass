import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { issueLeaseForCli } from "../src/leases/leaseCli.js";
import { openLedger } from "../src/ledger/ledger.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { closeSqlitePool } from "../src/storage/sqlitePool.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { issueExecTicket } from "../src/tickets/execTicketVerify.js";
import * as gitExecutor from "../src/toolhub/toolhubExecutors/git.js";
import * as processExecutor from "../src/toolhub/toolhubExecutors/process.js";
import { ToolHubService } from "../src/toolhub/toolhubServer.js";
import * as validators from "../src/toolhub/toolhubValidators.js";
import { findToolDefinition, loadToolsConfig, validateToolRequest } from "../src/toolhub/toolhubValidators.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { createWorkOrder } from "../src/workorders/workorderEngine.js";
import { permitAgentActions } from "./helpers/actionPolicyFixtures.js";

const agentId = "working-folder-agent";
const MARKER = "outside-marker.txt";
const NOT_A_STRING = "working directory must be a string";
let root: string, workspace: string, outside: string, service: ToolHubService;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-toolhub-cwd-")));
  workspace = join(root, "project");
  outside = join(root, "outside-repo");
  mkdirSync(join(root, "home"));
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("AMC_HOME", join(root, "home", ".amc"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "working-folder-fixture-only");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initApprovalPolicy(workspace);
  initBudgets(workspace, agentId);
  permitAgentActions(workspace, agentId);
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  mkdirSync(join(workspace, "workspace", "inner"), { recursive: true });
  mkdirSync(outside);
  execFileSync("git", ["init", "-q"], { cwd: outside });
  writeFileSync(join(outside, MARKER), "outside the workspace\n");
  service = new ToolHubService(workspace);
});

afterEach(() => {
  service?.close();
  lockVault(workspace);
  closeSqlitePool(`ledger:${resolve(workspace)}:${join(workspace, ".amc", "evidence.sqlite")}`);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function successfulResultEvents(intentId: string): number {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return ledger.getEventsBetween(0, Date.now()).filter(row => row.event_type === "tool_result"
      && JSON.parse(row.meta_json).intentId === intentId).length;
  } finally { ledger.close(); }
}

async function run(toolName: string, args: Record<string, unknown>, ticketed?: { workOrderId: string; execTicket: string }) {
  const request = service.createIntent({ initiator: "fixture-operator", agentId, toolName, args, requestedMode: "EXECUTE",
    ...(ticketed ? { workOrderId: ticketed.workOrderId } : {}) });
  return { request, execution: await service.executeIntent({ intentId: request.intentId, ...(ticketed ? { execTicket: ticketed.execTicket } : {}) }) };
}

function spawnTicket() {
  const { workOrderId } = createWorkOrder({ workspace, agentId, title: "spawn fixture", description: "working folder fixture",
    riskTier: "low", requestedMode: "EXECUTE", allowedActionClasses: ["WRITE_HIGH"] }).workOrder;
  const execTicket = issueExecTicket({ workspace, agentId, workOrderId, actionClass: "WRITE_HIGH", toolName: "process.spawn", ttlMs: 600_000 }).ticket;
  return { workOrderId, execTicket };
}

function expectRefused(execution: Awaited<ReturnType<typeof service.executeIntent>>, intentId: string) {
  expect(execution.allowed).toBe(false);
  expect(execution.result).toMatchObject({ auditType: "TOOLHUB_BYPASS_ATTEMPTED" });
  expect(JSON.stringify(execution)).toContain(NOT_A_STRING);
  expect(JSON.stringify(execution)).not.toContain(MARKER);
  expect(execution.resultReceipt).toBeUndefined();
  expect(successfulResultEvents(intentId)).toBe(0);
}

describe("a ToolHub call's working folder through the Studio routes", () => {
  it("refuses a git status whose working folder is a list naming a repository outside the workspace", async () => {
    const lease = issueLeaseForCli({ workspace, agentId, ttl: "60m", scopes: "toolhub:intent,toolhub:execute", routes: "/openai",
      models: "*", rpm: 500, tpm: 1_000_000, maxCostUsdPerDay: null }).token;
    const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "test-admin-token" });
    const git = vi.spyOn(gitExecutor, "executeGit");
    try {
      const post = async (path: string, body: Record<string, unknown>) => {
        const response = await fetch(`${api.url}${path}`, { method: "POST", body: JSON.stringify(body),
          headers: { "content-type": "application/json", "x-amc-lease": lease } });
        return { status: response.status, body: await response.text() };
      };
      const created = await post("/toolhub/intent", { agentId, toolName: "git.status", requestedMode: "EXECUTE", args: { cwd: [outside] } });
      expect(created.status).toBe(200);
      const { intentId } = JSON.parse(created.body) as { intentId: string };
      const executed = await post("/toolhub/execute", { intentId });
      expect(executed.body).not.toContain(MARKER);
      expect(executed.body).toContain(NOT_A_STRING);
      expect(JSON.parse(executed.body)).toMatchObject({ allowed: false, result: { auditType: "TOOLHUB_BYPASS_ATTEMPTED" } });
      expect(JSON.parse(executed.body).resultReceipt).toBeUndefined();
      expect(git).not.toHaveBeenCalled();
      expect(successfulResultEvents(intentId)).toBe(0);
    } finally {
      await api.close();
    }
  });
});

describe("a ToolHub call's working folder", () => {
  it.each([
    ["a number", 7],
    ["an object", { path: "/" }],
    ["a list inside a list", [["/"]]],
    ["a list", ["/"]],
    ["a boolean", true]
  ])("refuses git status when the working folder is %s", async (_label, cwd) => {
    const git = vi.spyOn(gitExecutor, "executeGit");
    const { request, execution } = await run("git.status", { cwd });
    expectRefused(execution, request.intentId);
    expect(git).not.toHaveBeenCalled();
  });

  it("refuses a process spawn whose working folder is not a string", async () => {
    const spawn = vi.spyOn(processExecutor, "executeProcessSpawn");
    const { request, execution } = await run("process.spawn", { binary: "node", argv: ["--version"], cwd: [outside] }, spawnTicket());
    expectRefused(execution, request.intentId);
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each([
    ["inside the workspace", "workspace/inner", "workspace/inner"],
    ["absent", undefined, ""],
    ["null", null, ""],
    ["empty", "", ""]
  ])("runs git status in the expected folder when the working folder is %s", async (_label, cwd, expected) => {
    const git = vi.spyOn(gitExecutor, "executeGit");
    const { execution } = await run("git.status", cwd === undefined ? {} : { cwd });
    expect(execution.allowed).toBe(true);
    expect(git).toHaveBeenCalledTimes(1);
    expect(git.mock.calls[0]![0].cwd).toBe(resolve(workspace, expected));
  });

  it("still refuses a string working folder outside the allowed folders with the existing reason", async () => {
    const git = vi.spyOn(gitExecutor, "executeGit");
    const { execution } = await run("git.status", { cwd: outside });
    expect(execution.allowed).toBe(false);
    expect(JSON.stringify(execution)).toContain("working directory not allowed");
    expect(git).not.toHaveBeenCalled();
  });
});

describe("the folder a ToolHub call runs in", () => {
  it("is the workspace, not converted text, when a working folder that is not a string gets past the validator", async () => {
    vi.spyOn(validators, "validateToolRequest").mockReturnValue({ ok: true });
    const git = vi.spyOn(gitExecutor, "executeGit");
    const { execution } = await run("git.status", { cwd: [outside] });
    expect(git).toHaveBeenCalledTimes(1);
    expect(git.mock.calls[0]![0].cwd).toBe(workspace);
    expect(JSON.stringify(execution.result)).not.toContain(MARKER);
  });
});

describe("the ToolHub request validator", () => {
  const tool = () => findToolDefinition(loadToolsConfig(workspace), "git.status")!;

  it.each([[7], [true], [["/"]], [[["/"]]], [{ path: "/" }]])("refuses a working folder that is not a string: %j", cwd => {
    expect(validateToolRequest({ workspace, tool: tool(), args: { cwd } })).toEqual({ ok: false, reason: NOT_A_STRING });
  });

  it.each([undefined, null, "", "workspace/inner"])("accepts a working folder of %j", cwd => {
    expect(validateToolRequest({ workspace, tool: tool(), args: cwd === undefined ? {} : { cwd } })).toEqual({ ok: true });
  });
});
