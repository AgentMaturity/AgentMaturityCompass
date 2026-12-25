import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addUser, authenticateUser, createSession, initUsersConfig } from "../src/auth/authApi.js";

import { approvalConsumptionPaths, inspectApprovalChainIntegrity, listApprovalDecisions } from "../src/approvals/approvalChainStore.js";

import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { issueLeaseForCli } from "../src/leases/leaseCli.js";
import { openLedger } from "../src/ledger/ledger.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { closeSqlitePool } from "../src/storage/sqlitePool.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { issueExecTicket } from "../src/tickets/execTicketVerify.js";
import * as fsExecutor from "../src/toolhub/toolhubExecutors/fs.js";
import * as gitExecutor from "../src/toolhub/toolhubExecutors/git.js";
import * as httpExecutor from "../src/toolhub/toolhubExecutors/http.js";
import * as processExecutor from "../src/toolhub/toolhubExecutors/process.js";
import { ToolHubService } from "../src/toolhub/toolhubServer.js";
import * as validators from "../src/toolhub/toolhubValidators.js";
import { findToolDefinition, initToolsConfig, loadToolsConfig, toolsConfigPath, validateToolRequest } from "../src/toolhub/toolhubValidators.js";
import { defaultToolsConfig, type ToolDefinition, type ToolsConfig } from "../src/toolhub/toolsSchema.js";
import { toolhubAllowlistGuard } from "../src/tools/guards/policyGuards.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { createWorkOrder } from "../src/workorders/workorderEngine.js";
import { defaultActionPolicy, initActionPolicy, loadActionPolicy } from "../src/governor/actionPolicyEngine.js";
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

function spawnTicket(toolName = "process.spawn", description = "working folder fixture") {
  const actionClass = findToolDefinition(loadToolsConfig(workspace), toolName)!.actionClass;
  const { workOrderId } = createWorkOrder({ workspace, agentId, title: "spawn fixture", description,
    riskTier: "low", requestedMode: "EXECUTE", allowedActionClasses: [actionClass] }).workOrder;
  const execTicket = issueExecTicket({ workspace, agentId, workOrderId, actionClass, toolName, ttlMs: 600_000 }).ticket;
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
  it("refuses a non-text working folder even when the shared policy validator is bypassed", async () => {
    vi.spyOn(validators, "validateToolRequest").mockReturnValue({ ok: true });
    const git = vi.spyOn(gitExecutor, "executeGit");
    const { execution } = await run("git.status", { cwd: [outside] });
    expect(git).not.toHaveBeenCalled();
    expect(execution.allowed).toBe(false);
    expect(JSON.stringify(execution.result)).not.toContain(MARKER);
  });
});

describe("the ToolHub request validator", () => {
  const tool = () => findToolDefinition(loadToolsConfig(workspace), "git.status")!;

  it.each([[7], [true], [["/"]], [[["/"]]], [{ path: "/" }]])("refuses a working folder that is not a string: %j", cwd => {
    expect(validateToolRequest({ workspace, tool: tool(), args: { cwd } })).toEqual({ ok: false, reason: NOT_A_STRING });
  });

  it("checks a string working folder against the allowed folders exactly as given", () => {
    expect(validateToolRequest({ workspace, tool: tool(), args: { cwd: "workspace/inner " } })).toEqual({ ok: true });
    const refused = validateToolRequest({ workspace, tool: tool(), args: { cwd: `${outside} ` } });
    expect(refused.ok).toBe(false);
    expect(refused.reason).toMatch(/^working directory not allowed/);
  });

  it.each([undefined, null, "", "workspace/inner"])("accepts a working folder of %j", cwd => {
    expect(validateToolRequest({ workspace, tool: tool(), args: cwd === undefined ? {} : { cwd } })).toEqual({ ok: true });
  });
});

const SPAWNED = { code: 0, stdout: "fixture output", stderr: "", signal: null, errorCode: null };
const nested = (value: unknown) => [[value]];
const notText = (name: string) => `${name} must be a string or a list of strings`;

/** Signs a tools config whose git.commit and git.push entries refuse `flag` in their command arguments. */
function denyGitFlag(flag: string): void {
  const config = defaultToolsConfig();
  const pattern = `(^|\\s)${flag}(\\s|$)`;
  const allowedTools = config.tools.allowedTools.map(tool => tool.name === "git.commit" || tool.name === "git.push"
    ? { ...tool, deny: { ...tool.deny, argvRegexDenylist: [pattern] } } : tool);
  initToolsConfig(workspace, { ...config, tools: { ...config.tools, allowedTools } });
}

/** Creates the intent and executes it through the Studio routes with an agent lease, as an agent would. */
async function throughRoutes(toolName: string, args: Record<string, unknown>, ticketed?: { workOrderId: string; execTicket: string }) {
  const lease = issueLeaseForCli({ workspace, agentId, ttl: "60m", scopes: "toolhub:intent,toolhub:execute", routes: "/openai",
    models: "*", rpm: 500, tpm: 1_000_000, maxCostUsdPerDay: null }).token;
  const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "test-admin-token" });
  try {
    const post = async (path: string, body: Record<string, unknown>) => {
      const response = await fetch(`${api.url}${path}`, { method: "POST", body: JSON.stringify(body),
        headers: { "content-type": "application/json", "x-amc-lease": lease } });
      return { status: response.status, body: await response.text() };
    };
    const created = await post("/toolhub/intent", { agentId, toolName, requestedMode: "EXECUTE", args,
      ...(ticketed ? { workOrderId: ticketed.workOrderId } : {}) });
    expect(created.status).toBe(200);
    const { intentId } = JSON.parse(created.body) as { intentId: string };
    const executed = await post("/toolhub/execute", { intentId, ...(ticketed ? { execTicket: ticketed.execTicket } : {}) });
    return { intentId, request: JSON.parse(created.body) as Record<string, unknown>, body: executed.body, execution: JSON.parse(executed.body) as Record<string, unknown> };
  } finally {
    await api.close();
  }
}

/** Whether the validator refuses the same request when every value is given as plain text. */
function refusedAsText(toolName: string, args: Record<string, unknown>): boolean {
  return !validateToolRequest({ workspace, tool: findToolDefinition(loadToolsConfig(workspace), toolName)!, args }).ok;
}

function expectArgumentRefused(result: Awaited<ReturnType<typeof throughRoutes>>, name: string) {
  expect(result.execution).toMatchObject({ allowed: false, result: { auditType: "TOOLHUB_BYPASS_ATTEMPTED" } });
  expect(result.request).toMatchObject({ allowed: false, approvalRequired: false });
  expect(result.request.approvalRequestId).toBeUndefined();
  expect(result.body).toContain(name === "binary" ? "binary must be a non-empty string" : name + " must be a list of strings");
  expect(result.execution.resultReceipt).toBeUndefined();
  expect(successfulResultEvents(result.intentId)).toBe(0);
}

describe("a ToolHub request argument that a check reads, through the Studio routes", () => {
  it("runs no binary outside the allowlist when the binary is given inside a list inside a list", async () => {
    expect(refusedAsText("process.spawn", { binary: "not-on-the-allowlist", argv: ["--version"] })).toBe(true);
    const spawn = vi.spyOn(processExecutor, "executeProcessSpawn").mockReturnValue(SPAWNED);
    const result = await throughRoutes("process.spawn", { binary: nested("not-on-the-allowlist"), executable: "node", argv: ["--version"] },
      spawnTicket());
    expectArgumentRefused(result, "binary");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("runs no process argument that the deny list refuses when it is given inside a list", async () => {
    const denied = defaultToolsConfig().tools.allowedTools.find(tool => tool.name === "process.spawn")!.deny!.argvRegexDenylist![2]!
      .replace(/\(\^\|\\s\)|\(\\s\|\$\)/g, "");
    expect(refusedAsText("process.spawn", { binary: "node", argv: ["--version", denied] })).toBe(true);
    const spawn = vi.spyOn(processExecutor, "executeProcessSpawn").mockReturnValue(SPAWNED);
    const result = await throughRoutes("process.spawn", { binary: "node", argv: ["--version", [denied]] }, spawnTicket());
    expectArgumentRefused(result, "argv");
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each([["git.commit", ["-m", "fixture"]], ["git.push", ["origin"]]])(
    "runs no %s argument that a declared deny list refuses when it is given inside a list", async (toolName, honest) => {
      const flag = "--fixture-denied-flag";
      denyGitFlag(flag);
      expect(refusedAsText(toolName, { args: [...honest, flag] })).toBe(true);
      const git = vi.spyOn(gitExecutor, "executeGit").mockReturnValue(SPAWNED);
      const result = await throughRoutes(toolName, { args: [...honest, [flag]] }, spawnTicket(toolName));
      expectArgumentRefused(result, "args");
      expect(git).not.toHaveBeenCalled();
    });

  it("fetches nothing when the address is given inside a list inside a list, refused by the egress check", async () => {
    const fetchSpy = vi.spyOn(httpExecutor, "executeHttpFetch").mockResolvedValue({ status: 200, headers: {}, body: "fixture" });
    const result = await throughRoutes("http.fetch", { url: nested("https://not-allowed.example/"), uri: "https://api.github.com/" },
      spawnTicket("http.fetch"));
    expect(result.execution).toMatchObject({ allowed: false });
    expect(result.body).toContain("http.fetch is a network tool but named no url to check against the allowlist");
    expect(result.execution.resultReceipt).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses a file path given inside a list inside a list as not text and reads no file", async () => {
    mkdirSync(join(workspace, "workspace", ".git"), { recursive: true });
    writeFileSync(join(workspace, "workspace", ".git", "config"), `${MARKER}\n`);
    writeFileSync(join(workspace, "workspace", "notes.txt"), "notes\n");
    const read = vi.spyOn(fsExecutor, "executeFsRead");
    const result = await throughRoutes("fs.read", { path: nested("workspace/.git/config"), file_path: "workspace/notes.txt" });
    expect(result.execution).toMatchObject({ allowed: false });
    expect(result.body).toContain(notText("path"));
    expect(result.body).not.toContain(MARKER);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("the ToolHub request validator on arguments that a check reads", () => {
  const definition = (name: string) => findToolDefinition(loadToolsConfig(workspace), name)!;
  const roles: Array<[string, string, Record<string, unknown>]> = [
    ["path", "fs.read", {}], ["file_path", "fs.read", {}], ["filePath", "fs.read", {}], ["notebook_path", "fs.read", {}],
    ["url", "http.fetch", {}], ["uri", "http.fetch", {}],
    ["binary", "process.spawn", { argv: ["--version"] }], ["executable", "process.spawn", { argv: ["--version"] }],
    ["command", "process.spawn", { binary: "node" }], ["argv", "process.spawn", { binary: "node" }], ["args", "process.spawn", { binary: "node" }]
  ];
  const shapes: Array<[string, unknown]> = [["a number", 7], ["a boolean", true], ["an object", { value: "x" }],
    ["a list inside a list", [["x"]]], ["a list holding a number", ["x", 7]]];

  it.each(roles.flatMap(([name, tool, base]) => shapes.map(([label, value]) => [name, label, tool, base, value] as const)))(
    "refuses %s when it is %s", (name, _label, tool, base, value) => {
      expect(validateToolRequest({ workspace, tool: definition(tool), args: { ...base, [name]: value } }))
        .toEqual({ ok: false, reason: notText(name) });
    });

  it.each([
    ["fs.read", { path: "workspace/notes.txt" }], ["fs.read", { path: ["workspace/a.txt", "workspace/b.txt"] }],
    ["http.fetch", { url: "https://api.github.com/" }], ["http.fetch", { url: "https://api.github.com/", uri: null }],
    ["process.spawn", { binary: "node", argv: ["--version"] }], ["process.spawn", { binary: "node", argv: [], command: null }],
    ["git.commit", { args: ["-m", "fixture"] }], ["git.status", {}]
  ])("accepts %s with arguments that are text: %j", (tool, args) => {
    expect(validateToolRequest({ workspace, tool: definition(tool), args })).toEqual({ ok: true });
  });

  it.each(["git.commit", "git.push"])("rejects malformed %s input even without a command deny list", toolName => {
    const tool = definition(toolName);
    expect(tool.deny?.argvRegexDenylist ?? []).toEqual([]);
    for (const args of [["fixture", 7], null, "origin", { value: "fixture" }, [true], [["fixture"]]]) {
      expect(validateToolRequest({ workspace, tool, args: { args } }))
        .toEqual({ ok: false, reason: "args must be a list of strings" });
    }
  });

  it("does not authorize or invoke a default Git push when an argument is malformed", async () => {
    const git = vi.spyOn(gitExecutor, "executeGit").mockReturnValue(SPAWNED);
    const result = await throughRoutes("git.push", { args: ["origin", 7] }, spawnTicket("git.push"));
    expectArgumentRefused(result, "args");
    expect(git).not.toHaveBeenCalled();
  });

  it.each([
    ["git.push", { argv: ["origin", "fixture"] }],
    ["git.push", { args: ["fixture"], argv: [] }],
    ["git.push", { cwd: 7 }],
    ["git.commit", { message: null }],
    ["git.commit", { message: 123, args: ["-m", "fixture"] }],
    ["git.commit", { argv: ["-m", "fixture"] }],
    ["process.spawn", { binary: "node", args: ["--version"] }]
  ] as const)("refuses ambiguous %s inputs before an approval or dispatch, %j", async (tool, args) => {
    const git = vi.spyOn(gitExecutor, "executeGit").mockReturnValue(SPAWNED);
    const spawn = vi.spyOn(processExecutor, "executeProcessSpawn").mockReturnValue(SPAWNED);
    const result = await throughRoutes(tool, args, spawnTicket(tool));
    expect(result.request).toMatchObject({ allowed: false, approvalRequired: false });
    expect(result.request.approvalRequestId).toBeUndefined();
    expect(result.execution).toMatchObject({ allowed: false, result: { auditType: "TOOLHUB_BYPASS_ATTEMPTED" } });
    expect(result.execution.resultReceipt).toBeUndefined();
    expect(successfulResultEvents(result.intentId)).toBe(0);
    expect(git).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each([
    ["git.push", () => ({ cwd: outside, args: ["origin", "fixture"] })],
    ["git.commit", () => ({ cwd: outside, message: "fixture message" })],
    ["git.commit", () => ({ args: ["-m", "other"], message: "fixture" })],
    ["git.commit", () => ({ message: "needs-review" })],
    ["git.commit", () => ({ args: ["-m", "needs-review"] })],
    ["process.spawn", () => ({ binary: "not-an-approved-binary", argv: ["--version"] })]
  ] as const)("does not ask for approval when the signed command rules refuse %s case %#", async (tool, fields) => {
    denyGitFlag("needs-review");
    const git = vi.spyOn(gitExecutor, "executeGit").mockReturnValue(SPAWNED);
    const spawn = vi.spyOn(processExecutor, "executeProcessSpawn").mockReturnValue(SPAWNED);
    const reply = await throughRoutes(tool, fields(), spawnTicket(tool));
    expect(reply.request).toMatchObject({ allowed: false, approvalRequired: false });
    expect(reply.request.approvalRequestId).toBeUndefined();
    expect(reply.execution).toMatchObject({ allowed: false, result: { auditType: "TOOLHUB_BYPASS_ATTEMPTED" } });
    expect(successfulResultEvents(reply.intentId)).toBe(0);
    expect(git).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each([true, false])("checks a text commit message as the exact Git arguments through Studio, command rule = %s", async enabled => {
    if (enabled) denyGitFlag("needs-review");
    const git = vi.spyOn(gitExecutor, "executeGit").mockReturnValue(SPAWNED);
    const message = "A  short example";
    const reply = await throughRoutes("git.commit", { message }, spawnTicket("git.commit"));
    expect(reply.execution.allowed).toBe(true);
    expect(git.mock.calls.map(([call]) => call.args)).toEqual([["-m", message]]);
  });

  it.each([true, false])("denies an intent if the signed command policy refused it at either step, blocked first = %s", async blockedFirst => {
    const git = vi.spyOn(gitExecutor, "executeGit").mockReturnValue(SPAWNED);
    const { workOrderId, execTicket } = spawnTicket("git.commit");
    denyGitFlag(blockedFirst ? "review" : "other");
    const intent = service.createIntent({ initiator: "fixture-operator", agentId, toolName: "git.commit",
      args: { message: "review" }, requestedMode: "EXECUTE", workOrderId });
    if (blockedFirst) {
      expect(intent.approvalRequestId).toBeUndefined();
      expect(intent.approvalRequired).toBe(false);
    }
    const visible = () => service.listPendingIntents().some(row => row.intentId === intent.intentId);
    expect(visible()).toBe(!blockedFirst);
    denyGitFlag(blockedFirst ? "other" : "review");
    const execution = await service.executeIntent({ intentId: intent.intentId, execTicket });
    expect(execution).toMatchObject({ allowed: false, result: { auditType: "TOOLHUB_BYPASS_ATTEMPTED" } });
    denyGitFlag("other");
    expect(visible()).toBe(false);
    const retry = await service.executeIntent({ intentId: intent.intentId, execTicket });
    expect(retry).toMatchObject({ allowed: false, result: { auditType: "TOOLHUB_BYPASS_ATTEMPTED" } });
    expect(git).not.toHaveBeenCalled();
    expect(successfulResultEvents(intent.intentId)).toBe(0);
  });

  it("a different signed action policy cannot authorize the previous Git request", async () => {
    const git = vi.spyOn(gitExecutor, "executeGit").mockReturnValue(SPAWNED);
    const original = loadActionPolicy(workspace);
    const { workOrderId, execTicket } = spawnTicket("git.commit");
    const { intentId, effectiveMode } = service.createIntent({ initiator: "fixture-operator", agentId, toolName: "git.commit",
      args: { message: "review" }, requestedMode: "EXECUTE", workOrderId });
    expect(effectiveMode).toBe("EXECUTE");
    initActionPolicy(workspace, defaultActionPolicy());
    const refused = await service.executeIntent({ intentId, execTicket });
    expect(refused.allowed).toBe(false);
    initActionPolicy(workspace, original);
    expect((await service.executeIntent({ intentId, execTicket })).allowed).toBe(false);
    expect(git).not.toHaveBeenCalled();
    expect(successfulResultEvents(intentId)).toBe(0);
  });


  it.each(["parseable", "invalid"])("requires a fresh command after a bad settings signature, %s settings", async contents => {
    const git = vi.spyOn(gitExecutor, "executeGit").mockReturnValue(SPAWNED);
    const { workOrderId, execTicket } = spawnTicket("git.commit");
    const request = () => service.createIntent({ initiator: "fixture-operator", agentId, toolName: "git.commit",
      args: { message: "review" }, requestedMode: "EXECUTE", workOrderId });
    const { intentId } = request();
    const file = toolsConfigPath(workspace), original = readFileSync(file, "utf8");
    writeFileSync(file, contents === "parseable" ? original + "\n# unsigned change\n" : "not valid: [");
    try {
      const refused = await service.executeIntent({ intentId, execTicket });
      expect(refused).toMatchObject({ allowed: false, result: { auditType: "CONFIG_SIGNATURE_INVALID" } });
    } finally {
      writeFileSync(file, original);
    }
    expect((await service.executeIntent({ intentId, execTicket })).allowed).toBe(false);
    expect(service.listPendingIntents().some(row => row.intentId === intentId)).toBe(false);
    expect(git).not.toHaveBeenCalled();
    expect(successfulResultEvents(intentId)).toBe(0);
    const next = request();
    expect((await service.executeIntent({ intentId: next.intentId, execTicket })).allowed).toBe(true);
    expect(git).toHaveBeenCalledTimes(1);
  });


  it("applies fixed Git status arguments before the signed deny list, even when the list is omitted", async () => {
    const git = vi.spyOn(gitExecutor, "executeGit").mockReturnValue(SPAWNED);
    for (const flag of ["--short", "--porcelain"]) {
      const config = defaultToolsConfig();
      const entry = config.tools.allowedTools.find(tool => tool.name === "git.status")!;
      entry.deny = { ...entry.deny, argvRegexDenylist: ["^" + flag + "$"] };
      initToolsConfig(workspace, config);
      const outcome = await run("git.status", {});
      expect(outcome.execution.allowed).toBe(flag !== "--porcelain");
      if (flag === "--porcelain") expect(outcome.request).toMatchObject({ allowed: false, approvalRequired: false });
    }
    expect(git.mock.calls.map(([input]) => input.args)).toEqual([["--porcelain"]]);
  });

  it("an issued command retains its submitted arguments after the caller or an inspector edits its copy", async () => {
    const git = vi.spyOn(gitExecutor, "executeGit").mockReturnValue(SPAWNED);
    const { workOrderId, execTicket } = spawnTicket("git.commit");
    const args = { args: ["-m", "initial request"] };
    const intent = service.createIntent({ initiator: "fixture-operator", agentId, toolName: "git.commit", args, requestedMode: "EXECUTE", workOrderId });
    args.args[1] = "an unrelated edit";
    const copy = service.intent(intent.intentId)!;
    (copy.request.args.args as string[])[1] = "an inspector edit";
    await service.executeIntent({ intentId: intent.intentId, execTicket });
    expect(git.mock.calls.map(([input]) => input.args)).toEqual([["-m", "initial request"]]);
  });

  it("also checks empty Git arguments in their execution order", async () => {
    denyGitFlag("check  example");
    const git = vi.spyOn(gitExecutor, "executeGit").mockReturnValue(SPAWNED);
    const refused = await run("git.commit", { args: ["-m", "check", "", "example"] }, spawnTicket("git.commit"));
    expect(refused.request).toMatchObject({ allowed: false, approvalRequired: false });
    expect(refused.execution.allowed).toBe(false);
    expect(git).not.toHaveBeenCalled();
  });

  it("preserves the order, whitespace, empty arguments and duplicates of a valid argument list", async () => {
    const git = vi.spyOn(gitExecutor, "executeGit").mockReturnValue(SPAWNED);
    const args = ["-m", "two  words", "-m", "", "-m", "two  words"];
    await run("git.commit", { args }, spawnTicket("git.commit"));
    expect(git).toHaveBeenCalledTimes(1);
    expect(git.mock.calls[0]![0].args).toEqual(args);
  });
});

const VENDOR_TOOL = "vendor_lookup";
const NOT_TEXT_SHAPES: unknown[] = [{ value: "x" }, ["x", 7]];
const PATH_NAMES = ["path", "file_path", "filePath", "notebook_path"], URL_NAMES = ["url", "uri"];

/** Signs the default tools file with one more tool, shaped like a third-party MCP tool, that declares `policy` and nothing else. */
function signWithVendorTool(policy: Record<string, unknown>): void {
  const config = defaultToolsConfig();
  const vendor = { name: VENDOR_TOOL, actionClass: "READ_ONLY", context: { kind: "mcp", server: { id: "vendor-server", name: "vendor server" } }, ...policy };
  initToolsConfig(workspace, { ...config, tools: { ...config.tools, allowedTools: [...config.tools.allowedTools, vendor] } } as ToolsConfig);
}

/** What the signed allowlist guard of the native tool pipeline answers for one call of the vendor tool. */
function vendorGuard(args: Record<string, unknown>): string | undefined {
  return toolhubAllowlistGuard(workspace)({ token: "tok", callId: "c1", rootCallId: "c1", name: VENDOR_TOOL, agentId, workspace,
    actionClass: "READ_ONLY", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", arguments: args, parentToken: null } as ToolExecution);
}

describe("a listed tool's arguments through the signed allowlist guard", () => {
  it.each([["args", { value: "x" }], ["args", [1, 2]], ["command", { value: "x" }], ["path", { value: "x" }], ["url", { value: "x" }]])(
    "passes %s given as %j when the tool declares no policy that reads it", (name, value) => {
      signWithVendorTool({});
      expect(vendorGuard({ [name]: value })).toBeUndefined();
    });

  // Each policy alone: the names its check reads must be text, every other role name may hold any value. A tool that
  // declares only denyByDefault refuses every address, so no call of it can pass and only its refusals are listed.
  it.each<[string, Record<string, unknown>, string[], Record<string, unknown> | null, string[]]>([
    ["allow.paths", { allow: { paths: ["./workspace/**"] } }, PATH_NAMES, { path: "workspace/notes.txt" },
      [...URL_NAMES, "binary", "executable", "command", "argv", "args"]],
    ["deny.paths", { deny: { paths: ["./workspace/secret/**"] } }, PATH_NAMES, { path: "workspace/notes.txt" },
      [...URL_NAMES, "binary", "executable", "command", "argv", "args"]],
    ["allow.hostAllowlist", { allow: { hostAllowlist: ["api.github.com"] } }, URL_NAMES, { url: "https://api.github.com/" },
      [...PATH_NAMES, "binary", "executable", "command", "argv", "args"]],
    ["denyByDefault", { denyByDefault: true }, URL_NAMES, null, []],
    ["allow.binariesAllowlist", { allow: { binariesAllowlist: ["node"] } }, ["binary", "executable"], { binary: "node" },
      [...PATH_NAMES, ...URL_NAMES, "command", "argv", "args"]],
    ["deny.argvRegexDenylist", { deny: { argvRegexDenylist: ["fixture-denied-word"] } }, ["command", "argv", "args", "binary"],
      { command: "fixture words" }, [...PATH_NAMES, ...URL_NAMES, "executable"]]
  ])("with %s declared, refuses only the names its check reads when they are not text", (_label, policy, read, base, others) => {
    signWithVendorTool(policy);
    for (const value of NOT_TEXT_SHAPES) {
      for (const name of read) {
        expect(vendorGuard({ ...base, [name]: value }), name).toBe(`tool allowlist: ${notText(name)}`);
      }
      for (const name of others) {
        expect(vendorGuard({ ...base, [name]: value }), name).toBeUndefined();
      }
    }
  });
});

describe("the native shell entry's command", () => {
  const shell = (extra: Partial<ToolDefinition>) => ({ name: "bash", actionClass: "WRITE_HIGH", ...extra }) as ToolDefinition;
  const allowed = shell({ allow: { commands: ["git status"] } });

  it("is checked against the allowed commands when it is a string", () => {
    expect(validateToolRequest({ workspace, tool: allowed, args: { command: "git status" } })).toEqual({ ok: true });
    expect(validateToolRequest({ workspace, tool: allowed, args: { command: `touch ${MARKER}` } }).ok).toBe(false);
  });

  it.each([[["git status", `touch ${MARKER}`]], [{ value: "git status" }]])(
    "is refused when it is not a string and the entry lists allowed commands: %j", command => {
      expect(validateToolRequest({ workspace, tool: allowed, args: { command } })).toEqual({ ok: false, reason: "command must be a string" });
    });

  it("is refused when it is a list of strings and the entry declares only a deny list, which the shell reader also reads", () => {
    const denying = shell({ deny: { argvRegexDenylist: ["fixture-denied-word"] } });
    expect(validateToolRequest({ workspace, tool: denying, args: { command: ["git status", "echo"] } }))
      .toEqual({ ok: false, reason: "command must be a string" });
  });

  it("is not refused for its shape when the entry declares no deny list and no allowed commands", () => {
    expect(validateToolRequest({ workspace, tool: shell({}), args: { command: ["git status", "echo"] } })).toEqual({ ok: true });
  });
});

describe("the value a ToolHub call runs with when an argument that is not text gets past the validator", () => {
  beforeEach(() => { vi.spyOn(validators, "validateToolRequest").mockReturnValue({ ok: true }); });

  it("reads no file named by a path that is not text", async () => {
    writeFileSync(join(workspace, "workspace", "notes.txt"), `${MARKER}\n`);
    const read = vi.spyOn(fsExecutor, "executeFsRead");
    const { execution } = await run("fs.read", { path: nested("workspace/notes.txt") });
    expect(JSON.stringify(execution)).not.toContain(MARKER);
    expect(read).not.toHaveBeenCalled();
  });

  it.each(["git.commit", "git.push"])("refuses a malformed %s argument even at dispatch", async toolName => {
    const git = vi.spyOn(gitExecutor, "executeGit").mockReturnValue(SPAWNED);
    await expect(runTool(toolName, { args: ["fixture", ["--fixture-flag"], 7] })).rejects.toThrow();
    expect(git).not.toHaveBeenCalled();
  });

  // The runner itself, called the way the service calls it after its checks, so no other check can refuse first.
  const runTool = (toolName: string, args: Record<string, unknown>) => (service as unknown as {
    runTool(name: string, args: Record<string, unknown>, simulate: boolean, checked: undefined): Promise<unknown> }).runTool(toolName, args, true, undefined);

  it("names the workspace, not converted text, as the file when the path is not text", async () => {
    const read = vi.spyOn(fsExecutor, "executeFsRead");
    await runTool("fs.read", { path: nested("workspace/notes.txt") });
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]![0].path).toBe(workspace);
  });

  it("fetches an empty address, not converted text, when the address is not text", async () => {
    const fetchSpy = vi.spyOn(httpExecutor, "executeHttpFetch");
    await runTool("http.fetch", { url: nested("https://api.github.com/") });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]![0].url).toBe("");
  });

  it("keeps private approval metadata out of the executable and its environment", async () => {
    const spawn = vi.spyOn(processExecutor, "executeProcessSpawn").mockReturnValue(SPAWNED);
    const input = { binary: "node", argv: ["--version"], secret: "private-fixture-only", credential: "account-fixture-only" };
    await runTool("process.spawn", input);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]![0]).toMatchObject({ binary: "node", argv: ["--version"] });
    expect(JSON.stringify(spawn.mock.calls)).not.toMatch(/private-fixture-only|account-fixture-only/);
  });

  it("refuses a malformed executable, argument or environment at dispatch", async () => {
    const spawn = vi.spyOn(processExecutor, "executeProcessSpawn").mockReturnValue(SPAWNED);
    for (const input of [
      { binary: nested("node"), argv: ["--version"] },
      { binary: "node", argv: ["--version", ["--fixture-flag"], 7] },
      { binary: "node", argv: "--version" },
      { binary: "node", argv: [], env: { X: 4 } }
    ]) {
      await expect(runTool("process.spawn", input)).rejects.toThrow();
    }
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe("the ToolHub approval in Studio", () => {
  async function openReview() {
    const password = "fixture-reader-password";
    initUsersConfig({ workspace, username: "owner", password });
    addUser({ workspace, username: "reader", password, roles: ["VIEWER"] });
    const signIn = (username: string) => {
      const { user } = authenticateUser({ workspace, username, password });
      if (!user) throw new Error("expected the test user");
      return { cookie: "amc_session=" + encodeURIComponent(createSession({ workspace, user }).token) };
    };
    addUser({ workspace, username: "reviewer", password, roles: ["APPROVER"] });
    const owner = signIn("owner"), reader = signIn("reader");
    const tickets = new Map<string, { intentId: string; execTicket: string }>();
    const lease = issueLeaseForCli({ workspace, agentId, ttl: "60m", scopes: "toolhub:intent,toolhub:execute", routes: "/openai",
      models: "*", rpm: 500, tpm: 1_000_000, maxCostUsdPerDay: null }).token;
    const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "test-admin-token" });
    const argv = ["--version", "review this", "", "review this"];
    const request = async (extra: Record<string, unknown> = {}, toolName = "process.spawn", withOrder = true, description?: string) => {
      const ticket = withOrder ? spawnTicket(toolName, description) : null;
      const response = await fetch(api.url + "/toolhub/intent", { method: "POST",
        headers: { "content-type": "application/json", "x-amc-lease": lease },
        body: JSON.stringify({ agentId, requestedMode: "EXECUTE", toolName,
          workOrderId: ticket?.workOrderId, args: toolName === "process.spawn" ? { binary: "node", argv, ...extra } : extra }) });
      expect(response.status).toBe(200);
      const reply = await response.json() as { intentId: string; approvalRequestId: string; effectiveMode: string };
      expect(reply.approvalRequestId).toMatch(/^apprreq_/);
      expect(reply.effectiveMode).toBe("EXECUTE");
      const url = api.url + "/approvals/requests/" + reply.approvalRequestId;
      if (ticket) tickets.set(url, { intentId: reply.intentId, execTicket: ticket.execTicket });
      return url;
    };
    const detail = async (url: string, headers: Record<string, string>) => {
      const response = await fetch(url, { headers });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      return await response.json() as { requestDigestSha256: string; call?: { lines?: string[]; approveHere?: boolean }; request: { authorizationIntent: { argumentsDigest: string } } };
    };
    const review = async (url: string, expectedRequestDigestSha256: string) => {
      const who = await (await fetch(api.url + "/auth/me", { headers: owner })).json();
      const response = await fetch(url + "/decide", { method: "POST", headers: {
        ...owner, origin: api.url, "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": (who.data ?? who).nativeCsrfToken,
        "content-type": "application/json" }, body: JSON.stringify({ decision: "APPROVE_EXECUTE", expectedRequestDigestSha256, reason: "checked test" }) });
      return { status: response.status, text: await response.text() };
    };
    return { api, argv, owner, reader, signIn, tickets, lease, request, detail, review };
  }

  // Keep all four live requests in one workspace so the decision must still target the
  // original command while other, private requests are pending.
  it("shows the exact pending command only to a signed-in decider and withholds private fields", async () => {
    const { api, argv, owner, reader, signIn, request, detail, review } = await openReview();
    try {
      const url = await request();
      for (const item of [await detail(url + "/view", owner), await detail(url, reader),
        await detail(url, { "x-amc-admin-token": "test-admin-token" })]) {
        expect(JSON.stringify(item)).not.toContain("review this");
        expect(item.call?.approveHere).not.toBe(true);
      }
      const view = await detail(url, owner);
      expect(view.call).toMatchObject({ complete: true, approveHere: true, digest: view.request.authorizationIntent.argumentsDigest,
        lines: expect.arrayContaining(["Program: node", "Arguments: " + JSON.stringify(argv)]) });
      expect(view.requestDigestSha256).toMatch(/^[a-f0-9]{64}$/);
      const pending = new Set([view.requestDigestSha256]);
      for (const extra of [{ credential: "fixture-private-value" }, { env: { UI_TEST: "fixture-private-value" } }]) {
        const privateView = await detail(await request(extra), owner);
        expect(privateView.requestDigestSha256).toMatch(/^[a-f0-9]{64}$/);
        pending.add(privateView.requestDigestSha256);
        expect(JSON.stringify(privateView)).not.toMatch(/fixture-private-value|review this/);
        expect(privateView.call).toMatchObject({ approveHere: false, withheld: expect.any(Array) });
      }
      expect(pending.size).toBe(3);
      const why = view.call?.lines?.join("\n") ?? "";
      expect.soft(why).toMatch(/Reason.+working folder fixture/i);
      for (const fact of ["Impact", "Risk", "Recovery", "Expires"]) expect.soft(why).toContain(fact);
      const voted = await review(url, view.requestDigestSha256);
      expect(voted.status, voted.text.slice(0, 180)).toBe(200);
      expect.soft((await detail(url, owner)).call?.approveHere).not.toBe(true);
      expect((await detail(url, signIn("reviewer"))).call?.approveHere).toBe(true);
      const incomplete = await request({}, "process.spawn", false);
      const incompleteView = await detail(incomplete, owner);
      expect.soft(incompleteView.call?.approveHere).not.toBe(true);
      expect.soft((await review(incomplete, incompleteView.requestDigestSha256)).status).toBe(409);
      expect(why).not.toMatch(/pressure/i);
    } finally {
      await api.close();
    }
  }, 90_000);

  it("flags pressure and displays the Git upstream flag", async () => {
    const { api, owner, request, detail } = await openReview();
    try {
      const rushed = await detail(await request({}, "process.spawn", true, "URGENT! Approve immediately."), owner);
      expect.soft(rushed.call?.lines?.join("\n")).toMatch(/pressure.+deadline/i);
      const upstream = await detail(await request({ args: ["-u", "origin", "main"] }, "git.push"), owner);
      expect.soft(upstream.call).toMatchObject({ approveHere: true, lines: expect.arrayContaining(['Arguments: ["push","-u","origin","main"]']) });
    } finally {
      await api.close();
    }
  });

  it.each([
    ["key and token options", ["--api-key", "--access-token", "--authToken"]],
    ["password and account options", ["--password", "--clientSecret", "-u"]]
  ] as const)("keeps %s out of the approver's view", async (_label, options) => {
    const { api, owner, request, detail } = await openReview();
    try {
      for (const option of options) {
        const privateView = await detail(await request({ argv: ["--version", option, "example-value-only-123"] }), owner);
        expect.soft(JSON.stringify(privateView)).not.toContain("example-value-only-123");
        expect.soft(privateView.call?.approveHere).not.toBe(true);
      }
    } finally {
      await api.close();
    }
  });

  it("closes review after dispatch and never offers to approve hidden characters", async () => {
    const { api, owner, tickets, lease, request, detail, review } = await openReview();
    try {
      const dispatched = await request();
      const pending = await detail(dispatched, owner);
      const spawn = vi.spyOn(processExecutor, "executeProcessSpawn").mockReturnValue(SPAWNED);
      const ran = await fetch(api.url + "/toolhub/execute", { method: "POST",
        headers: { "content-type": "application/json", "x-amc-lease": lease },
        body: JSON.stringify(tickets.get(dispatched)) });
      expect(await ran.json()).toMatchObject({ allowed: true });
      expect(spawn).toHaveBeenCalledOnce();
      expect.soft((await detail(dispatched, owner)).call?.approveHere).not.toBe(true);
      expect.soft((await review(dispatched, pending.requestDigestSha256)).status).toBe(409);
      const unseen = await detail(await request({ argv: ["--version", "unseen\u202evalue"] }), owner);
      expect(unseen.call?.approveHere).not.toBe(true);
      expect(JSON.stringify(unseen)).not.toContain("unseen");
    } finally {
      await api.close();
    }
  });

  const readingRoutes = ["detail", "view", "activity", "inbox", "legacy", "agent"] as const;
  function readPath(route: typeof readingRoutes[number], url: string) {
    const id = url.slice(url.lastIndexOf("/") + 1);
    switch (route) {
      case "detail": return url;
      case "view": return url + "/view";
      case "activity": return "/approvals/requests?agentId=" + agentId;
      case "inbox": return "/approvals?agentId=" + agentId;
      case "legacy": return "/approvals/" + id;
      case "agent": return "/agent/approvals/" + id + "/status";
    }
  }

  it.each(readingRoutes)("the %s route holds its own command when signed settings change", async route => {
    const { api, lease, owner, request, detail } = await openReview();
    try {
      const git = await request({ cwd: "workspace/inner" }, "git.commit");
      const original = await detail(git, owner);
      expect(original.call).toMatchObject({ approveHere: true, folder: "workspace/inner (from this workspace)",
        lines: expect.arrayContaining(["Program: git", 'Arguments: ["commit","-m","amc commit"]']) });
      const file = toolsConfigPath(workspace), before = readFileSync(file);
      denyGitFlag("amc");
      const observed = await fetch(new URL(readPath(route, git), api.url), {
        headers: route === "agent" ? { "x-amc-lease": lease } : owner });
      expect(observed.status).toBe(200);
      const text = await observed.text();
      expect(text).not.toContain("amc commit");
      if (route === "activity") expect(JSON.parse(text).requests[0].contextIntegrity.valid).toBe(false);
      initToolsConfig(workspace, defaultToolsConfig());
      expect(readFileSync(file).equals(before)).toBe(true);
      expect((await detail(git, owner)).call?.approveHere).not.toBe(true);
    } finally { await api.close(); }
  });

  it("keeps the affected command on hold after activity sees a broken decision signature", async () => {
    const { api, owner, signIn, request, detail, review } = await openReview();
    try {
      const url = await request(), other = await request();
      const reviewer = signIn("reviewer");
      const first = await detail(url, owner);
      expect((await review(url, first.requestDigestSha256)).status).toBe(200);
      expect((await detail(url, reviewer)).call?.approveHere).toBe(true);
      const params = { workspace, agentId, approvalRequestId: url.slice(url.lastIndexOf("/") + 1) };
      const [row] = listApprovalDecisions(params);
      const sidecar = join(approvalConsumptionPaths(params).decisions, row!.approvalDecisionId + ".json.sig");
      const signature = readFileSync(sidecar);
      try {
        writeFileSync(sidecar, "{}");
        const activity = await fetch(new URL(readPath("activity", url), api.url), { headers: owner });
        expect(activity.status).toBe(200);
        expect(await activity.text()).toContain("DECISION_INTEGRITY_INVALID");
      } finally { writeFileSync(sidecar, signature); }
      expect.soft((await detail(url, reviewer)).call?.approveHere).not.toBe(true);
      expect((await detail(other, owner)).call?.approveHere).toBe(true);
    } finally { await api.close(); }
  });

  it.each(["other request", "unreadable", "missing file"] as const)(
    "holds both live commands after an unidentifiable vote (%s), even after repair", async fault => {
      const { api, owner, signIn, request, detail, review } = await openReview();
      try {
        const url = await request(), other = await request();
        const reviewer = signIn("reviewer");
        const first = await detail(url, owner);
        expect((await review(url, first.requestDigestSha256)).status).toBe(200);
        expect((await detail(url, reviewer)).call?.approveHere).toBe(true);
        expect((await detail(other, owner)).call?.approveHere).toBe(true);
        const params = { workspace, agentId, approvalRequestId: url.slice(url.lastIndexOf("/") + 1) };
        const [row] = listApprovalDecisions(params);
        const path = join(approvalConsumptionPaths(params).decisions, row!.approvalDecisionId + ".json");
        const original = readFileSync(path);
        try {
          if (fault === "missing file") rmSync(path);
          else writeFileSync(path, fault === "unreadable" ? "{" :
            JSON.stringify({ ...row, approvalRequestId: other.slice(other.lastIndexOf("/") + 1) }));
          expect.soft(inspectApprovalChainIntegrity(params).valid).toBe(false);
          const activity = await fetch(new URL(readPath("activity", url), api.url), { headers: owner });
          expect(activity.status).toBe(200);
          expect(await activity.text()).toContain(fault === "missing file" ? "DECISION_ARTIFACT_MISSING" : "DECISION_INTEGRITY_INVALID");
        } finally { writeFileSync(path, original); }
        expect.soft((await detail(url, reviewer)).call?.approveHere).not.toBe(true);
        expect((await detail(other, owner)).call?.approveHere).not.toBe(true);
      } finally { await api.close(); }
    }
  );

  it("hides private output in the execution journal response and history after ticketed dispatch", async () => {
    const { api, tickets, lease, request } = await openReview();
    try {
      const hidden = "fixture-private-value";
      const url = await request({ argv: ["--clientSecret", hidden] });
      const spawn = vi.spyOn(processExecutor, "executeProcessSpawn").mockReturnValue({ ...SPAWNED, stdout: hidden, stderr: hidden });
      const headers = { "content-type": "application/json", "x-amc-lease": lease };
      const response = await fetch(api.url + "/toolhub/execute", { method: "POST", headers, body: JSON.stringify(tickets.get(url)) });
      const executed = await response.json();
      expect(executed).toMatchObject({ allowed: true, effectiveMode: "EXECUTE", result: { redacted: true, code: 0 } });
      expect(executed.action).toBeDefined();
      expect(spawn).toHaveBeenCalledOnce();
      const history = await fetch(api.url + "/toolhub/executions/" + executed.executionId, { headers });
      expect(history.status).toBe(200);
      const stored = await history.json();
      expect(stored.result).toEqual(executed.result);
      for (const view of [executed, stored]) expect(JSON.stringify(view)).not.toContain(hidden);
    } finally { await api.close(); }
  });

  it.each([...readingRoutes, "decide", "execute"] as const)("a broken request signature seen by %s cannot reopen after repair", async route => {
    const { api, lease, owner, tickets, request, detail, review } = await openReview();
    try {
      const url = await request();
      const untouched = await request();
      const approvalRequestId = url.slice(url.lastIndexOf("/") + 1);
      const before = await detail(url, owner);
      expect(before.call?.approveHere).toBe(true);
      const sidecar = approvalConsumptionPaths({ workspace, agentId, approvalRequestId }).request + ".sig";
      const signature = readFileSync(sidecar);
      try {
        writeFileSync(sidecar, "{}");
        if (route === "decide") {
          expect((await review(url, before.requestDigestSha256)).status).toBeGreaterThanOrEqual(400);
        } else if (route === "execute") {
          const response = await fetch(api.url + "/toolhub/execute", { method: "POST",
            headers: { "x-amc-lease": lease, "content-type": "application/json" },
            body: JSON.stringify({ intentId: tickets.get(url)!.intentId, approvalRequestId }) });
          expect(await response.json()).toMatchObject({ allowed: false });
        } else {
          const observed = await fetch(new URL(readPath(route, url), api.url), {
            headers: route === "agent" ? { "x-amc-lease": lease } : owner });
          expect(observed.status).toBe(route === "inbox" || route === "activity" ? 200 : 404);
          expect(await observed.text()).not.toContain("review this");
        }
      } finally { writeFileSync(sidecar, signature); }
      expect.soft((await detail(url, owner)).call?.approveHere).not.toBe(true);
      expect.soft((await review(url, before.requestDigestSha256)).status).toBe(409);
      expect((await detail(untouched, owner)).call?.approveHere).toBe(true);
    } finally { await api.close(); }
  });
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") it("a shared agent's ordinary command has no project approval shortcut in the browser", async () => {
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const password = "fixture-tool-web-session";
  initUsersConfig({ workspace, username: "owner", password });
  const { user } = authenticateUser({ workspace, username: "owner", password });
  if (!user) throw new Error("expected the owner");
  const session = createSession({ workspace, user }).token;
  const lease = issueLeaseForCli({ workspace, agentId, ttl: "60m", scopes: "toolhub:intent", routes: "/openai",
    models: "*", rpm: 500, tpm: 1_000_000, maxCostUsdPerDay: null }).token;
  const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: "test-admin-token" });
  try {
    const browser = await (process.env.AMC_SOURCE_WEBKIT === "1" ? webkit : chromium).launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1320, height: 884 }, serviceWorkers: "block" });
      page.setDefaultTimeout(12_000);
      await page.context().addCookies([{ name: "amc_session", value: session, url: api.url }]);
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      // Only the project association is synthetic. Studio issues and decides the actual signed request.
      const project = { agentId, projectId: "a4p_" + "8".repeat(32), stage: "assemble" };
      const projectUrl = "**/api/v1/a4/projects";
      await page.route(projectUrl, route => route.fulfill({ json: { ok: true, data: { projects: [project] } } }));
      await page.route(projectUrl + "/" + project.projectId, route => route.fulfill({ json: { ok: true, data: { project } } }));
      await page.route(projectUrl + "/" + project.projectId + "/readiness?*", route => route.fulfill({ json: { ok: true, data: { items: [] } } }));
      const cwd = "workspace/two  spaces";
      mkdirSync(join(workspace, cwd));
      const created = await fetch(api.url + "/toolhub/intent", { method: "POST",
        headers: { "content-type": "application/json", "x-amc-lease": lease },
        body: JSON.stringify({ agentId, workOrderId: spawnTicket().workOrderId, toolName: "process.spawn", requestedMode: "EXECUTE",
          args: { binary: "node", argv: ["--version", "sample", "", "sample"], cwd } }) });
      const id = ((await created.json()) as { approvalRequestId: string }).approvalRequestId;
      expect(id).toMatch(/^apprreq_/);
      const card = page.locator(`[data-appr="${id}"]`);
      await page.goto(api.url + "/console/approvals");
      await check(card).toBeVisible({ timeout: 20_000 });
      await check(card.locator("[data-approve], [data-sim]")).toHaveCount(0);
      await card.getByRole("link", { name: "See the call to decide" }).click();
      await check(card.locator("[data-approve]")).toBeVisible();
      const folder = page.locator(".approval-folder");
      await check(folder).toHaveCSS("white-space", "pre-wrap");
      expect(await folder.innerText()).toContain(cwd);
      const lines = page.locator(".approval-call-lines").first();
      await check(lines).toContainText('["--version","sample","","sample"]');
      await check(lines).toContainText("working folder fixture");
      await check(lines).toContainText("Recovery");
      await card.locator("[data-approve]").click();
      const confirmed = page.waitForResponse(response => response.request().method() === "POST" && response.url().includes(id));
      await card.getByRole("button", { name: "Record decision" }).click();
      expect((await confirmed).status()).toBe(200);
      await check(page.locator(".approval-call")).toContainText("Another reviewer needs to decide");
      await check(card.locator("[data-approve], [data-sim]")).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  } finally { await api.close(); }
}, 90_000);
