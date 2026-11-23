import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());
import { registerAgentCommands, type AgentLoopCliIo } from "../src/cli-agent-commands.js";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { listApprovalInbox } from "../src/approvals/approvalInbox.js";
import type { AgentRunSummary } from "../src/agent/runReport.js";
import { openLedger } from "../src/ledger/ledger.js";
import { applyStarterProfile } from "../src/setup/starterProfiles.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { ToolHubService } from "../src/toolhub/toolhubServer.js";
import { installLayer, removeLayer } from "./helpers/managedLayer.js";

/**
 * HP-22: a class the organisation floor requires approval for still runs once a person approves it, on the native
 * plane: the floor makes the gate ask even where the approval mode would not (accept-edits; READ_ONLY under default),
 * and the approved call runs for real. Pattern and fixtures from tests/nativeExecuteOnApproval.test.ts.
 */
const OWNER = { username: "exec-owner", password: "exec-owner-password" };
const originalCwd = process.cwd();
let workspace: string;
let home: string;
let checkpoints: string;
let priorExitListeners: ReturnType<typeof process.listeners>;

beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "execute-on-approval-test");
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-approved-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-approved-home-")));
  checkpoints = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-approved-ckpt-")));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(checkpoints, "checkpoints"));
  initWorkspace({ workspacePath: workspace });
  applyStarterProfile(workspace, "coding", OWNER);
  priorExitListeners = process.listeners("exit");
  process.chdir(workspace);
});

afterEach(() => {
  removeLayer();
  process.chdir(originalCwd);
  for (const listener of process.listeners("exit")) {
    if (!priorExitListeners.includes(listener)) { process.removeListener("exit", listener); listener(0); }
  }
  try { lockVault(workspace); } catch { /* not unlocked */ }
  for (const dir of [workspace, home, checkpoints]) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function ownerUserId(): string {
  const text = readFileSync(join(workspace, ".amc", "users.yaml"), "utf8");
  return /userId: ([0-9a-f-]{36})\n\s+username: exec-owner/.exec(text)?.[1] ?? "";
}

/** The person: waits for the run's request and decides it as the signed-in owner. */
async function decideNext(decision: "APPROVED" | "DENIED"): Promise<void> {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const pending = listApprovalInbox({ workspace, agentId: "default", status: "PENDING" });
    if (pending.length > 0) {
      decideApprovalForIntent({ workspace, agentId: "default", approvalId: pending[0]!.request.approvalRequestId, decision, mode: "EXECUTE",
        reason: "reviewed in test", username: OWNER.username, userId: ownerUserId(), userRoles: ["OWNER"], reviewerAuthentication: "authenticated" });
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("no approval request was raised");
}

async function run(tool: object, extra: string[]): Promise<AgentRunSummary> {
  const out: string[] = [], errors: string[] = [];
  let failed = false;
  const io: AgentLoopCliIo = { log: (line) => out.push(line), error: (line) => errors.push(line), fail: () => { failed = true; } };
  const program = new Command().exitOverride();
  registerAgentCommands(program, io);
  await program.parseAsync(["agent-loop", "run", JSON.stringify(tool), "--provider", "stub", "--credentials-home", home,
    "--tools", "workspace", "--json", ...extra], { from: "user" });
  expect(failed, errors.join("\n")).toBe(false);
  return JSON.parse(out.at(-1)!) as AgentRunSummary;
}

/** Each signed TOOL_CALL_ALLOWED row's tool and effective mode, in this session. */
function recordedModes(sessionId: string): string[] {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return ledger.getAllEvents().filter((event) => event.session_id === sessionId && event.event_type === "audit").map((event) =>
      JSON.parse(event.meta_json ?? "{}") as { auditType?: string; toolName?: string; effectiveMode?: string })
      .filter((meta) => meta.auditType === "TOOL_CALL_ALLOWED").map((meta) => `${meta.toolName}:${meta.effectiveMode}`);
  } finally {
    ledger.close();
  }
}

const write = (path: string) => ({ tool: "fs.write", arguments: { path, content: "hello\n" } });

describe("a floor-required class runs after a person approves it", () => {
  it("asks about an edit under accept-edits (which asks nobody), and writes it after approval", async () => {
    // MUTATION (#18): drop the floor line from isGated and nobody is asked: the edit stays SIMULATE and no request is raised.
    installLayer({ approvals: { requiredClasses: ["WRITE_LOW"] } });
    const [summary] = await Promise.all([run(write("approved.txt"), ["--approval-mode", "accept-edits"]), decideNext("APPROVED")]);
    expect(readFileSync(join(workspace, "approved.txt"), "utf8")).toBe("hello\n");
    expect(recordedModes(summary.sessionId)).toEqual(["fs.write:EXECUTE"]);
  }, 60_000);

  it("asks about a read the default mode does not gate, and allows it after approval", async () => {
    installLayer({ approvals: { requiredClasses: ["READ_ONLY"] } });
    writeFileSync(join(workspace, "notes.txt"), "floor\n");
    const [summary] = await Promise.all([run({ tool: "fs.read", arguments: { path: "notes.txt" } }, ["--approval-mode", "default"]), decideNext("APPROVED")]);
    // MUTATION (#19): drop the floor from the pipeline's authorizationIntent and the person is asked under the gate's class: approval_action_class_mismatch.
    // Allowed once approved. Its mode is the workspace's own: this coding starter's Action Policy runs READ_ONLY as SIMULATE
    // until an observed diagnostic run exists (the same without a floor); the floor adds the person, not a mode.
    expect(recordedModes(summary.sessionId)).toEqual(["fs.read:SIMULATE"]);
  }, 60_000);

  it("denies the edit when the person denies it", async () => {
    installLayer({ approvals: { requiredClasses: ["WRITE_LOW"] } });
    const [summary] = await Promise.all([run(write("denied.txt"), ["--approval-mode", "accept-edits"]), decideNext("DENIED")]);
    expect(existsSync(join(workspace, "denied.txt"))).toBe(false);
    expect(recordedModes(summary.sessionId)).toEqual([]);
  }, 60_000);

  it("ToolHub: the floor raises an approval with at least one approver, and the approved call executes", async () => {
    // MUTATION (#20): drop the one-approver minimum in approvalCreationRule and a READ_ONLY request (0 approvers signed by the workspace) needs nobody.
    installLayer({ approvals: { requiredClasses: ["READ_ONLY"] } });
    writeFileSync(join(workspace, "notes.txt"), "floor\n");
    const service = new ToolHubService(workspace);
    const intent = service.createIntent({ initiator: "floor-test", agentId: "default", toolName: "fs.read", args: { path: "./notes.txt" }, requestedMode: "EXECUTE" });
    expect(intent.approvalRequired).toBe(true);
    expect(intent.quorum?.required).toBe(1);
    expect((await service.executeIntent({ intentId: intent.intentId })).allowed).toBe(false);
    await decideNext("APPROVED");
    const executed = await service.executeIntent({ intentId: intent.intentId, approvalRequestId: intent.approvalRequestId! });
    expect(executed.allowed, JSON.stringify(executed)).toBe(true);
  }, 60_000);
});
