/**
 * HL-10 step 0: can a goal run's parent run a check through the root tool seam after a round, with the approval gate on?
 * Shown against the real `agent-loop run --goal-rounds` path before any goal check exists. The goal-rounds driver is
 * wrapped only to add an `afterRound`, and the root's approval-gated tool seam is captured where runComposedTurn builds
 * it; the check runs through NativeValidationTurn on the root session and that seam, with no root turn open.
 * Finding: the gate cannot ask. The approval row needs an open turn (SessionService.recordApproval -> requireTurn), so
 * the call throws before any approval is raised or any command runs, and the check reads `unavailable`.
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { initActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { initToolsConfig, loadToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { registerAgentCommands, type AgentLoopCliIo } from "../src/cli-agent-commands.js";
import { NativeValidationTurn, type NativeValidationPlan } from "../src/agent/nativeValidation.js";
import type { AgentToolSeam } from "../src/agent/toolSeam.js";
import type { SessionService } from "../src/session/sessionService.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

const probe = vi.hoisted(() => ({ tools: null as unknown, errors: [] as string[], results: [] as string[][] }));

vi.mock("../src/agent/approvalGate.js", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/agent/approvalGate.js")>();
  return { ...actual, gateToolCallsOnApproval: (...args: Parameters<typeof actual.gateToolCallsOnApproval>) => {
    const seam = actual.gateToolCallsOnApproval(...args);
    probe.tools ??= seam; // the root's seam is gated first; children compose theirs later
    return seam;
  } };
});

vi.mock("../src/autonomy/goalRounds.js", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/autonomy/goalRounds.js")>();
  return { ...actual, runGoalRounds: (init: Parameters<typeof actual.runGoalRounds>[0]) => actual.runGoalRounds({ ...init,
    afterRound: async summary => {
      const plan: NativeValidationPlan = { configSha256: "c".repeat(64), checks: [{ id: "probe", title: "Probe check", command: "true", timeoutMs: 20_000 }] };
      const seam = probe.tools as AgentToolSeam;
      const tools: Pick<AgentToolSeam, "execute"> = { execute: async call => {
        try { return await seam.execute(call); } catch (error) { probe.errors.push(error instanceof Error ? error.message : String(error)); throw error; }
      } };
      const check = new NativeValidationTurn({ session: init.session as unknown as SessionService, tools, plan,
        turn: summary.round, signal: new AbortController().signal, abandonGraceMs: 1_000 });
      try { await check.run(1); } finally { check.finish("goal-round-ended"); }
      probe.results.push(check.results.map(result => `${result.status}:${result.reason ?? ""}`));
      return check.results[0]!.status === "passed" ? "complete" : "unavailable";
    } }) };
});

let dir = "", home = "";
const cwd = process.cwd();
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "goal-check-seam-probe");
  dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-goal-probe-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-goal-probe-home-")));
  initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
  trustFolderForTest(dir);
  initActionPolicy(dir);
  initBudgets(dir, "default");
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  const config = loadToolsConfig(dir);
  initToolsConfig(dir, { ...config, tools: { ...config.tools, allowedTools: [...config.tools.allowedTools, { name: "delegate", actionClass: "READ_ONLY" }] } });
  Object.assign(probe, { tools: null, errors: [], results: [] });
});
afterEach(() => {
  process.chdir(cwd);
  vi.unstubAllEnvs();
  for (const root of [dir, home]) rmSync(root, { recursive: true, force: true });
});

/** Two approvers answer any approval the run prints it is awaiting (the default WRITE_HIGH rule needs both). */
function approve(line: string): void {
  const id = /Awaiting native approval (apprreq_[a-f0-9]+)/.exec(line)?.[1];
  if (id === undefined) return;
  for (const who of ["ada", "grace"]) decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace: dir, agentId: "default",
    approvalId: id, decision: "APPROVED", mode: "EXECUTE", reason: `${who} reviewed it`, username: who, userId: who, userRoles: ["APPROVER"] });
}

describe("HL-10 step 0 (a): a check through the root tool seam after a goal round, approval gate on", () => {
  it("cannot be put to the gate: no turn is open, so the check is unavailable and runs nothing", async () => {
    process.chdir(dir);
    const out: string[] = [];
    const io: AgentLoopCliIo = { log: line => out.push(line), error: line => approve(String(line)), fail: () => undefined, exit: () => undefined };
    const program = new Command().exitOverride();
    registerAgentCommands(program, io);
    try {
      await program.parseAsync(["agent-loop", "run", "make the probe pass", "--provider", "stub", "--credentials-home", home,
        "--tools", "workspace", "--delegate", "--goal-rounds", "2", "--approve-tools", "WRITE_HIGH", "--no-verify-on-stop", "--json"], { from: "user" });
    } finally { process.chdir(cwd); }
    expect(probe.tools).not.toBeNull();
    expect(probe.errors).toEqual(["SessionService: no turn is open"]);
    expect(probe.results).toEqual([["unavailable:execution-unavailable"]]);
    const summary = JSON.parse(out.at(-1)!) as { goalRounds: { rounds: number; stoppedBy: string }; exitCode: number };
    expect(summary.goalRounds).toMatchObject({ rounds: 1, stoppedBy: "check-unavailable" });
    expect(summary.exitCode).toBe(1);
  }, 120_000);
});
