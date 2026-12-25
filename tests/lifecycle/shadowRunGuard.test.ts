import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentToolset, type AgentToolset } from "../../src/agent/agentToolset.js";
import { gateToolCallsOnApproval } from "../../src/agent/approvalGate.js";
import type { AgentToolSeam, ToolCallRequest } from "../../src/agent/toolSeam.js";
import { initBudgets } from "../../src/budgets/budgets.js";
import { shadowRunFor } from "../../src/cli/agentShadowRun.js";
import type { ApprovalGateChoice } from "../../src/cli-agent-options.js";
import { saveAgentRules } from "../../src/governor/agentRulesSave.js";
import { openLedger } from "../../src/ledger/ledger.js";
import type { PreparedShadow } from "../../src/lifecycle/canaryShadow.js";
import { writeRuntimeFirewallPolicy } from "../../src/runtime/firewall.js";
import { ToolRegistry } from "../../src/tools/toolRegistry.js";
import type { ToolExecution } from "../../src/tools/toolTypes.js";
import { initWorkspace } from "../../src/workspace.js";

/**
 * HP-42 shadow guard on a real workspace toolset: every tool except the four workspace reads is refused with the fixed
 * `canary-shadow` denial before anyone is asked, the registry guard refuses the same calls for program sub-calls, and
 * the offered schemas (the version's tools digest) are unchanged.
 */
const AGENT = "shadow-agent";
const SESSION = "shadow-guard-session";
const REFUSAL = "not run: this is a shadow run of a canary candidate, which runs no tool with an effect";
const scratch: string[] = [];
const open: AgentToolset[] = [];

afterEach(() => {
  for (const toolset of open.splice(0)) toolset.close();
  vi.unstubAllEnvs();
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-shadow-guard-")));
  scratch.push(root);
  const home = join(root, "home");
  mkdirSync(home, { mode: 0o700 });
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  const workspace = join(root, "ws");
  initWorkspace({ workspacePath: workspace, agentId: AGENT, trustBoundaryMode: "isolated" });
  const ledger = openLedger(workspace);
  ledger.startSession({ sessionId: SESSION, runtime: "amc", binaryPath: "test", binarySha256: "test" });
  ledger.close();
  initBudgets(workspace, AGENT);
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  mkdirSync(join(workspace, "workspace"));
  writeFileSync(join(workspace, "workspace", "notes.txt"), "shadow fixture text\n");
  const toolset = agentToolset({ workspace, agentId: AGENT, sessionId: SESSION });
  open.push(toolset);
  return { workspace, home, toolset };
}

function prepared(): PreparedShadow {
  return { agentId: AGENT, input: "x", shadowSessionId: randomUUID(), plan: { planId: "p", candidateVersionDigest: "d", shadow: { enabled: true, maxRuns: 1, maxTokens: 1 } } } as unknown as PreparedShadow;
}

let calls = 0;
function request(toolName: string, args: Record<string, unknown>, parentToken: string | null = null): ToolCallRequest {
  calls += 1;
  return { callId: `call-${calls}`, toolName, rawArguments: JSON.stringify(args), sessionId: SESSION, turn: 1, step: 1, parentToken,
    dispatch: "native", signal: new AbortController().signal };
}

const READ_GATE: ApprovalGateChoice = { actionClass: "READ_ONLY", riskTier: "high", answerers: [] };

describe("the shadow guard on the workspace toolset", () => {
  it("refuses a write with the canary-shadow guard denial and leaves the file unwritten", async () => {
    const { workspace, toolset } = fixture();
    const seam = shadowRunFor(prepared()).guardTools("workspace", toolset, toolset.seam, undefined)!;
    const outcome = await seam.execute(request("fs.write", { path: "out.txt", content: "effect" }));
    expect(outcome.denied).toBe(true);
    expect(String(outcome.content)).toContain(REFUSAL);
    expect(existsSync(join(workspace, "out.txt"))).toBe(false);
    const ledger = openLedger(workspace);
    const rows = (ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE event_type = 'audit'").pluck().all() as string[])
      .map(row => JSON.parse(row) as Record<string, unknown>).filter(meta => meta.auditType === "TOOL_CALL_DENIED");
    ledger.close();
    expect(rows.map(meta => [meta.toolName, meta.denialStage, meta.denialGuard, meta.denialReason])).toEqual([["fs.write", "guard", "canary-shadow", REFUSAL]]);
    expect(await seam.denialBeforeApproval!(request("fs.write", { path: "out.txt", content: "effect" })))
      .toEqual({ stage: "guard", guardLabel: "canary-shadow", reason: REFUSAL });
  });

  it("denies every offered tool except the four workspace reads, and the reads run", async () => {
    const { toolset } = fixture();
    const seam = shadowRunFor(prepared()).guardTools("workspace", toolset, toolset.seam, undefined)!;
    const offered = (toolset.seam.schemas() ?? []).map(schema => schema.name).sort();
    expect(offered).toContain("fs.write");
    const allowed: string[] = [];
    for (const name of offered) if ((await seam.denialBeforeApproval!(request(name, {}))) === null) allowed.push(name);
    expect(allowed.sort()).toEqual(["fs.read", "glob", "grep", "ls"].filter(name => offered.includes(name)));
    const read = await seam.execute(request("fs.read", { path: "workspace/notes.txt" }));
    expect(read.denied).toBe(false);
    expect(String(read.content)).toContain("shadow fixture text");
  });

  it("denies an allowed name whose class is not READ_ONLY, and reads an approval gate would ask about", async () => {
    const { toolset } = fixture();
    const relabelled: AgentToolSeam = { ...toolset.seam, actionClassOf: () => "WRITE_LOW" };
    const seam = shadowRunFor(prepared()).guardTools("workspace", toolset, relabelled, undefined)!;
    expect(await seam.denialBeforeApproval!(request("fs.read", { path: "workspace/notes.txt" })))
      .toEqual({ stage: "guard", guardLabel: "canary-shadow", reason: REFUSAL });
    const gated = shadowRunFor(prepared()).guardTools("workspace", toolset, toolset.seam, READ_GATE)!;
    expect(await gated.denialBeforeApproval!(request("fs.read", { path: "workspace/notes.txt" })))
      .toEqual({ stage: "guard", guardLabel: "canary-shadow", reason: REFUSAL });
  });

  it("denies a read that the agent's own rules put to a person", async () => {
    const { workspace, toolset } = fixture();
    const seam = shadowRunFor(prepared()).guardTools("workspace", toolset, toolset.seam, undefined)!, read = request("fs.read", { path: "workspace/notes.txt" });
    expect(await seam.denialBeforeApproval!(read)).toBeNull();
    await saveAgentRules({ workspace, ownerId: "owner-1", checkOwner: () => undefined, expected: null,
      wish: { agentId: AGENT, actions: { READ_ONLY: "ASK_FIRST" }, dailyLimits: {}, folder: null } });
    expect(await seam.denialBeforeApproval!(read)).toEqual({ stage: "guard", guardLabel: "canary-shadow", reason: REFUSAL });
  });

  it("asks nobody: under an approval gate a denied call is refused without a question", async () => {
    const { toolset } = fixture();
    const seam = shadowRunFor(prepared()).guardTools("workspace", toolset, toolset.seam, READ_GATE)!;
    const asked = vi.fn(async () => ({ proceed: true, approvalRequestId: null }) as never);
    const gate = gateToolCallsOnApproval(seam, { request: asked }, { actionClass: "READ_ONLY", riskTier: "high" });
    for (const [name, args] of [["fs.write", { path: "a.txt", content: "x" }], ["fs.read", { path: "workspace/notes.txt" }]] as const) {
      const outcome = await gate.execute(request(name, args));
      expect(outcome.denied).toBe(true);
      expect(String(outcome.content)).toContain(REFUSAL);
    }
    expect(asked).not.toHaveBeenCalled();
  });

  it("guards the registry for program sub-calls that never pass through the seam wrapper", () => {
    const { workspace, toolset } = fixture();
    const execution = (name: string, actionClass: ToolExecution["actionClass"]) =>
      ({ name, actionClass, agentId: AGENT, workspace, arguments: {}, callId: "c", token: "t", rootCallId: "c", parentToken: "parent",
        requestedMode: "SIMULATE", effectiveMode: "SIMULATE" }) as unknown as ToolExecution;
    expect(toolset.registry.guardLabelsFor({ agentId: AGENT })).not.toContain("canary-shadow");
    shadowRunFor(prepared()).guardTools("workspace", toolset, toolset.seam, undefined);
    expect(toolset.registry.guardLabelsFor({ agentId: AGENT })).toContain("canary-shadow");
    // The shadow guard alone, on a registry with no other guard, so its own decision is what is read.
    const registry = new ToolRegistry();
    shadowRunFor(prepared()).guardTools("workspace", { registry } as unknown as AgentToolset, toolset.seam, undefined);
    expect(registry.guardReason(execution("fs.write", "WRITE_LOW"))).toEqual({ label: "canary-shadow", reason: REFUSAL });
    expect(registry.guardReason(execution("fs.read", "WRITE_LOW"))).toEqual({ label: "canary-shadow", reason: REFUSAL });
    expect(registry.guardReason(execution("delegate", "READ_ONLY"))).toEqual({ label: "canary-shadow", reason: REFUSAL });
    expect(registry.guardReason(execution("run_code", "READ_ONLY"))).toEqual({ label: "canary-shadow", reason: REFUSAL });
    expect(registry.guardReason(execution("fs.read", "READ_ONLY"))).toBeUndefined();
  });

  it("leaves the offered schemas, and so the version's tools digest, unchanged", () => {
    const { toolset } = fixture();
    const before = JSON.stringify(toolset.seam.schemas());
    const seam = shadowRunFor(prepared()).guardTools("workspace", toolset, toolset.seam, undefined)!;
    expect(JSON.stringify(seam.schemas())).toBe(before);
    expect(JSON.stringify(toolset.seam.schemas())).toBe(before);
  });

  it("the four reads change no file in the workspace or AMC home outside the evidence store", async () => {
    const { workspace, home, toolset } = fixture();
    const seam = shadowRunFor(prepared()).guardTools("workspace", toolset, toolset.seam, undefined)!;
    const before = { workspace: tree(workspace), home: tree(home) };
    for (const [name, args] of [["fs.read", { path: "workspace/notes.txt" }], ["ls", { path: "workspace" }], ["glob", { pattern: "workspace/*.txt" }],
      ["grep", { pattern: "fixture", path: "workspace" }]] as const) {
      expect((await seam.execute(request(name, args))).denied, name).toBe(false);
    }
    expect(tree(workspace)).toEqual(before.workspace);
    expect(tree(home)).toEqual(before.home);
  });
});

/** Every file's digest, leaving out AMC's own signed records that every governed call writes (ledger, blob keys and
 * vault, effective-policy records): they are evidence of the call, not an effect of the read. */
function tree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name), rel = relative(root, path);
      if (/^\.amc\/(evidence|blobs|blob-keys|effective-policy|sessions|spill|ledger|vault\.amcvault)/.test(rel) || /\.sqlite(-wal|-shm)?$/.test(name)) continue;
      if (statSync(path).isDirectory()) walk(path);
      else out[rel] = createHash("sha256").update(readFileSync(path)).digest("hex");
    }
  };
  walk(root);
  return out;
}
