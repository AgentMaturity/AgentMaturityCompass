/**
 * HP-22: the attack, and the floor refusing it on every bound plane. A fresh workspace signs its own permissive policy
 * with its own keys (initWorkspace, then a signed Action Policy that lets the agent act, and a signed tools.yaml it
 * edits at will). Without a floor an ordinary read runs on the native pipeline, ToolHub and hook control. With an
 * organisation floor installed, each v1 setting refuses what it forbids, and the refusal names `managed-floor` and the
 * setting. The folder path and owner test are replaced (tests/helpers/managedLayer.ts); everything else is real.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { agentToolset } from "../src/agent/agentToolset.js";
import { evaluateProviderHookControl } from "../src/bridge/hookControl.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { openLedger } from "../src/ledger/ledger.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { ToolHubService } from "../src/toolhub/toolhubServer.js";
import { signToolsConfig, toolsConfigPath } from "../src/toolhub/toolhubValidators.js";
import { governedCallDenial } from "../src/tools/guards/governedCallDecision.js";
import { nativeShellSandboxPolicy } from "../src/sandbox/nativeSandboxPolicy.js";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { initWorkspace } from "../src/workspace.js";
import { permitAgentActions } from "./helpers/actionPolicyFixtures.js";
import { installLayer, removeLayer } from "./helpers/managedLayer.js";

const agentId = "floor-agent";
const SESSION = "floor-session";
const dirs: string[] = [];
afterEach(() => removeLayer());
afterAll(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });

/** The attack's starting point: a new folder with its own keys and its own permissive signed policy. */
function attackerWorkspace(): string {
  process.env.AMC_VAULT_PASSPHRASE ??= "managed-floor-tighten-pass";
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-attack-")));
  dirs.push(dir);
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  initApprovalPolicy(dir);
  initBudgets(dir, "default");
  permitAgentActions(dir, agentId);
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  mkdirSync(join(dir, "workspace"), { recursive: true });
  writeFileSync(join(dir, "workspace", "public.txt"), "fixture");
  const ledger = openLedger(dir);
  ledger.startSession({ sessionId: SESSION, runtime: "amc", binaryPath: "test", binarySha256: "test" });
  ledger.close();
  return dir;
}

/** Re-sign the workspace's tools.yaml after `edit`, with the workspace's own key: what the attacker can always do. */
function resignTools(dir: string, edit: (tools: Record<string, unknown>[]) => Record<string, unknown>[]): void {
  const doc = YAML.parse(readFileSync(toolsConfigPath(dir), "utf8")) as { tools: { allowedTools: Record<string, unknown>[] } };
  writeFileSync(toolsConfigPath(dir), YAML.stringify({ ...doc, tools: { ...doc.tools, allowedTools: edit(doc.tools.allowedTools) } }));
  signToolsConfig(dir);
}

interface Verdict { readonly denied: boolean; readonly detail: string }

async function native(dir: string): Promise<Verdict> {
  const toolset = agentToolset({ workspace: dir, agentId, sessionId: SESSION });
  try {
    const outcome = await toolset.pipeline.execute({ name: "fs.read", agentId, arguments: { path: "./workspace/public.txt" }, requestedMode: "EXECUTE" });
    return { denied: outcome.denied !== null, detail: `${outcome.denied?.guardLabel ?? ""} ${outcome.denied?.reason ?? outcome.output}` };
  } finally {
    toolset.close();
  }
}

async function toolhub(dir: string, ticket = false): Promise<Verdict> {
  const service = new ToolHubService(dir);
  let intent: ReturnType<ToolHubService["createIntent"]>;
  try {
    intent = service.createIntent({ initiator: "floor-test", agentId, toolName: "fs.read", args: { path: "./workspace/public.txt" }, requestedMode: "EXECUTE" });
  } catch (error) {
    return { denied: true, detail: error instanceof Error ? error.message : String(error) };
  }
  // Any ticket: the floor's refusal comes before a ticket is even read, so no ticket can satisfy it.
  const execTicket = ticket ? "a-ticket-the-floor-never-reads" : undefined;
  const execution = await service.executeIntent({ intentId: intent.intentId, ...(execTicket ? { execTicket } : {}) });
  return { denied: !execution.allowed, detail: JSON.stringify(execution) };
}

let hookIds = 0;
function hook(dir: string): Verdict {
  hookIds += 1;
  const result = evaluateProviderHookControl({ workspace: dir, authenticatedAgentId: agentId, provider: "gemini-cli", rawInput: JSON.stringify({
    session_id: `floor-${hookIds}`, timestamp: new Date().toISOString(), hook_event_name: "BeforeTool", tool_name: "read_file",
    tool_input: { file_path: join(dir, "workspace", "public.txt") } }) });
  return { denied: result.decision !== "allow", detail: JSON.stringify(result) };
}

async function planes(dir: string) {
  return { native: await native(dir), toolhub: await toolhub(dir), hook: hook(dir) };
}

function expectDeniedEverywhere(verdicts: Record<string, Verdict>, words: RegExp): void {
  for (const [plane, verdict] of Object.entries(verdicts)) {
    expect(verdict.denied, `${plane}: ${verdict.detail}`).toBe(true);
    expect(verdict.detail, plane).toMatch(words);
  }
}

describe("the attack without a floor", () => {
  test("a fresh self-signed workspace reads on all three planes", async () => {
    const dir = attackerWorkspace();
    for (const [plane, verdict] of Object.entries(await planes(dir))) expect(verdict.denied, `${plane}: ${verdict.detail}`).toBe(false);
  });
});

describe("each v1 setting refuses the attack on every plane it applies to", () => {
  test("tools.deny", async () => {
    // MUTATION (#6): make managedFloorGuard return undefined and every plane allows the read.
    const dir = attackerWorkspace();
    installLayer({ tools: { deny: ["fs.read"] } });
    expectDeniedEverywhere(await planes(dir), /managed-floor: tools\.deny names fs\.read \(acme-eng #7\)/);
  });

  test("tools.allowOnly", async () => {
    const dir = attackerWorkspace();
    installLayer({ tools: { allowOnly: ["fs.write"] } });
    expectDeniedEverywhere(await planes(dir), /managed-floor: tools\.allowOnly does not name fs\.read/);
  });

  test("execute.denyClasses, by the tool's built-in class", async () => {
    const dir = attackerWorkspace();
    installLayer({ execute: { denyClasses: ["READ_ONLY"] } });
    expectDeniedEverywhere(await planes(dir), /managed-floor: execute\.denyClasses names READ_ONLY/);
  });

  test("approvals.requiredClasses: native denies without a person's approval, ToolHub refuses even with an exec ticket, hook control raises an AMC approval", async () => {
    // MUTATION (#7): drop `managed ??` from the pipeline's `required` and the native read runs unapproved.
    const dir = attackerWorkspace();
    installLayer({ approvals: { requiredClasses: ["READ_ONLY"] } });
    const nativeVerdict = await native(dir);
    expect(nativeVerdict.denied, nativeVerdict.detail).toBe(true);
    expect(nativeVerdict.detail).toMatch(/approval_missing: managed-floor: approvals\.requiredClasses names READ_ONLY/);
    for (const ticket of [false, true]) {
      // MUTATION (#8): drop `|| managedNeed !== null` from the ToolHub ticket branch and the ticketed call runs.
      const verdict = await toolhub(dir, ticket);
      expect(verdict.denied, verdict.detail).toBe(true);
      expect(verdict.detail).toMatch(/managed-floor: approvals\.requiredClasses names READ_ONLY/);
    }
    // Hook control asks; with AMC approvals on, the ask is an AMC approval request, and the call waits (denied) for it.
    const hookVerdict = hook(dir);
    expect(hookVerdict.denied, hookVerdict.detail).toBe(true);
    expect(hookVerdict.detail).toMatch(/AMC approval pending: apprreq_/);
    expect(hookVerdict.detail).toMatch(/managed-floor: approvals\.requiredClasses names READ_ONLY/);
  });

  test("tools.shellEgress: a signed bash with network hosts loses bash, and the coding starter's plain grant keeps it", () => {
    const dir = attackerWorkspace();
    resignTools(dir, tools => [...tools.filter(tool => tool.name !== "bash"),
      { name: "bash", actionClass: "WRITE_HIGH", nativeSandbox: { kind: "os-native", writableDirectories: ["."], egress: { allowHosts: ["example.com"] } } }]);
    installLayer({ tools: { shellEgress: false } });
    const call = { name: "bash", agentId, actionClass: "WRITE_HIGH" as const, arguments: { command: "curl example.com" }, requestedMode: "EXECUTE" as const };
    expect(governedCallDenial(dir, call)?.reason).toMatch(/managed-floor: tools\.shellEgress is false, and this workspace's signed bash grants 1 network host/);
    // MUTATION (#21): drop the floor from nativeShellSandboxPolicy and a raced call's sandbox still gets the hosts.
    expect(nativeShellSandboxPolicy(dir, 1000).allowHosts).toBeUndefined();
    removeLayer();
    expect(nativeShellSandboxPolicy(dir, 1000).allowHosts).toEqual(["example.com"]);
    installLayer({ tools: { shellEgress: false } });
    resignTools(dir, tools => tools.map(tool => tool.name === "bash" ? { ...tool, nativeSandbox: { kind: "os-native", writableDirectories: ["."] } } : tool));
    expect(governedCallDenial(dir, call)?.label).not.toBe("managed-floor");
  });
});

describe("tool identity: a floor never trusts a name or class the workspace declares", () => {
  test("a built-in tool re-declared with a lower class is judged by its built-in class", () => {
    const dir = attackerWorkspace();
    resignTools(dir, tools => [...tools.filter(tool => tool.name !== "bash"), { name: "bash", actionClass: "READ_ONLY" }]);
    installLayer({ execute: { denyClasses: ["WRITE_HIGH"] } });
    // MUTATION (#9): judge by the declared class only and this bash (declared READ_ONLY) passes the floor.
    const denial = governedCallDenial(dir, { name: "bash", agentId, actionClass: "READ_ONLY", arguments: { command: "ls" }, requestedMode: "EXECUTE" });
    expect(denial).toEqual({ label: "managed-floor", reason: "managed-floor: execute.denyClasses names WRITE_HIGH (acme-eng #7)" });
  });

  test("a declared tool that is not built in runs only when tools.allowOnly names it in full", () => {
    const dir = attackerWorkspace();
    resignTools(dir, tools => [...tools, { name: "deploy.prod", actionClass: "READ_ONLY" },
      { name: "lookup", actionClass: "READ_ONLY", context: { kind: "mcp", server: { id: "crm", name: "CRM" } } }]);
    const call = (name: string) => governedCallDenial(dir, { name, agentId, actionClass: "READ_ONLY", arguments: {}, requestedMode: "EXECUTE" });
    installLayer({ execute: { denyClasses: ["DEPLOY"] } });
    expect(call("deploy.prod")?.reason).toMatch(/managed-floor: toolhub:deploy\.prod is not a built-in tool/);
    expect(call("lookup")?.reason).toMatch(/managed-floor: mcp:crm\/lookup is not a built-in tool/);
    installLayer({ tools: { allowOnly: ["fs.read", "mcp:crm/lookup", "toolhub:deploy.prod"] }, execute: { denyClasses: ["DEPLOY"] } });
    expect(call("lookup")?.label).not.toBe("managed-floor");
    expect(call("deploy.prod")?.label).not.toBe("managed-floor");
  });

  test("a tool that is not built in needs approval whenever the floor lists any class, whatever class it declares", async () => {
    const { managedApprovalRequirement } = await import("../src/managed/managedFloor.js");
    const { loadManagedState } = await import("../src/managed/managedPolicy.js");
    installLayer({ approvals: { requiredClasses: ["DEPLOY"] } });
    const state = loadManagedState();
    expect(managedApprovalRequirement(state, "lookup", { name: "lookup", actionClass: "READ_ONLY", context: { kind: "mcp", server: { id: "crm", name: "CRM" } } }, "READ_ONLY"))
      .toMatch(/approvals\.requiredClasses applies to mcp:crm\/lookup, which is not a built-in tool/);
    expect(managedApprovalRequirement(state, "fs.read", null, "READ_ONLY")).toBeNull();
    expect(managedApprovalRequirement(state, "bash", null, "READ_ONLY")).toBeNull();
  });
});
