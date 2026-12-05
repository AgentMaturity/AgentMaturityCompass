/**
 * HL-10 step 0b: the root opens a turn of its own around each goal check, with the session's existing public turn
 * methods (startTurn, endTurn, sealTurn: the ones the driver uses), and runs the check through NativeValidationTurn on
 * the root session and the root tool seam inside that turn. Shown on the real `agent-loop run --goal-rounds` path; the
 * goal-rounds driver is wrapped only to add an `afterRound`, and the root seam is captured where it is composed.
 */
import { appendFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { permitAgentActions } from "./helpers/actionPolicyFixtures.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { initToolsConfig, loadToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { listApprovalRequests } from "../src/approvals/approvalChainStore.js";
import { registerAgentCommands, type AgentLoopCliIo } from "../src/cli-agent-commands.js";
import { NativeValidationTurn, type NativeValidationPlan } from "../src/agent/nativeValidation.js";
import { verifyAgentRun } from "../src/agent/runReport.js";
import { projectTurnChecks } from "../src/agent/turnVerification.js";
import { sessionReceipts } from "../src/execution/executionStatus.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import type { AgentToolSeam } from "../src/agent/toolSeam.js";
import type { SessionService } from "../src/session/sessionService.js";
import type { EvidenceEvent } from "../src/types.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

const probe = vi.hoisted(() => ({
  gated: null as unknown, ungated: null as unknown, command: "true", decision: "APPROVED" as "APPROVED" | "DENIED",
  between: null as null | ((round: number) => void), results: [] as string[][], errors: [] as string[]
}));

vi.mock("../src/agent/approvalGate.js", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/agent/approvalGate.js")>();
  return { ...actual, gateToolCallsOnApproval: (...args: Parameters<typeof actual.gateToolCallsOnApproval>) => {
    const seam = actual.gateToolCallsOnApproval(...args);
    probe.gated ??= seam; // the root's seam is gated first; children compose theirs later
    return seam;
  } };
});

vi.mock("../src/kernel/agentLoopRunner.js", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/kernel/agentLoopRunner.js")>();
  return { ...actual, runComposedTurn: (options: Parameters<typeof actual.runComposedTurn>[0]) => {
    probe.ungated = options.tools ?? null;
    return actual.runComposedTurn(options);
  } };
});

vi.mock("../src/autonomy/goalRounds.js", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/autonomy/goalRounds.js")>();
  return { ...actual, runGoalRounds: (init: Parameters<typeof actual.runGoalRounds>[0]) => actual.runGoalRounds({ ...init,
    afterRound: async summary => {
      const session = init.session as unknown as SessionService;
      const seam = (probe.gated ?? probe.ungated) as AgentToolSeam;
      const tools: Pick<AgentToolSeam, "execute"> = { execute: async call => {
        try { return await seam.execute(call); } catch (error) { probe.errors.push(error instanceof Error ? error.message : String(error)); throw error; }
      } };
      const plan: NativeValidationPlan = { configSha256: "c".repeat(64), checks: [{ id: "probe", title: "Probe check", command: probe.command, timeoutMs: 20_000 }] };
      const { turn } = session.startTurn({ trigger: "followup" });
      let check: NativeValidationTurn;
      try {
        check = new NativeValidationTurn({ session, tools, plan, turn, signal: new AbortController().signal, abandonGraceMs: 1_000 });
        try { await check.run(1); } finally { check.finish("goal-round-ended"); }
      } finally { session.endTurn({ reason: "complete" }); session.sealTurn(); }
      probe.results.push(check.results.map(result => `${result.status}:${result.reason ?? ""}`));
      probe.between?.(summary.round);
      const status = check.results[0]!.status;
      return status === "passed" ? "complete" : status === "failed" ? "continue" : "unavailable";
    } }) };
});

let dir = "", home = "";
const cwd = process.cwd();
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "goal-check-turn-probe");
  dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-goal-turn-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-goal-turn-home-")));
  initWorkspace({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" });
  // A signed policy that lets the agent EXECUTE WRITE_HIGH: under the shipped policy the check's bash call runs as
  // SIMULATE, which has no exit code, so the check reads unavailable. Approval decisions need a signed policy too.
  permitAgentActions(dir, "default");
  trustFolderForTest(dir);
  initBudgets(dir, "default");
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  const config = loadToolsConfig(dir);
  initToolsConfig(dir, { ...config, tools: { ...config.tools, allowedTools: [...config.tools.allowedTools, { name: "delegate", actionClass: "READ_ONLY" }] } });
  Object.assign(probe, { gated: null, ungated: null, command: "true", decision: "APPROVED", between: null, results: [], errors: [] });
});
afterEach(() => {
  process.chdir(cwd);
  vi.unstubAllEnvs();
  for (const root of [dir, home]) rmSync(root, { recursive: true, force: true });
});

/** The test's approvers answer every pending approval request (two distinct approvers, or one denial). */
function answerPending(): void {
  for (const request of listApprovalRequests({ workspace: dir, agentId: "default" })) {
    if (request.status !== "PENDING") continue;
    for (const who of ["ada", "grace"].slice(0, probe.decision === "DENIED" ? 1 : Math.max(1, request.requiredApprovals))) {
      decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace: dir, agentId: "default", approvalId: request.approvalRequestId,
        decision: probe.decision, mode: "EXECUTE", reason: `${who} reviewed it`, username: who, userId: who, userRoles: ["APPROVER"] });
    }
  }
}

async function goalRun(rounds: string, gate: boolean) {
  process.chdir(dir);
  const out: string[] = [], errors: string[] = [];
  const io: AgentLoopCliIo = { log: line => out.push(line), error: line => errors.push(String(line)), fail: () => undefined, exit: () => undefined };
  const program = new Command().exitOverride();
  registerAgentCommands(program, io);
  const poller = setInterval(() => { try { answerPending(); } catch (error) { facts("ANSWER-FAILED", error instanceof Error ? error.message : String(error)); } }, 50);
  try {
    await program.parseAsync(["agent-loop", "run", "make the probe pass", "--provider", "stub", "--credentials-home", home,
      "--tools", "workspace", "--delegate", "--goal-rounds", rounds, ...(gate ? ["--approve-tools", "WRITE_HIGH"] : []), "--no-verify-on-stop", "--json"], { from: "user" });
  } finally { clearInterval(poller); process.chdir(cwd); }
  const json = JSON.parse(out.at(-1)!) as { sessionId: string; goalRounds: { rounds: number; stoppedBy: string }; goalReceiptStates: string[]; exitCode: number };
  const rows = readNativeSessionEvents(dir, json.sessionId);
  return { json, rows, errors };
}

/** Optional: write what a case observed to PROBE_FACTS (a file), for the lane report. */
function facts(label: string, value: string): void { if (process.env.PROBE_FACTS) appendFileSync(process.env.PROBE_FACTS, `${label} ${value}\n`); }
const metaOf = (row: EvidenceEvent): Record<string, unknown> => JSON.parse(row.meta_json);
/** The root session's turn rows and delegation rows, in order, as short labels. */
function shape(rows: readonly EvidenceEvent[]): string[] {
  return rows.flatMap(row => {
    const meta = metaOf(row);
    if (row.event_type.startsWith("turn/")) return [`${row.event_type}:${String(meta.turn)}`];
    if (row.event_type.startsWith("agent_delegation_")) return [row.event_type];
    if (meta.kind === "native-validation") return [`check:${String(meta.phase)}:${String(meta.turn)}`];
    if (row.event_type.startsWith("approval")) return [row.event_type];
    return [];
  });
}

describe("HL-10 step 0b: a root turn around each goal check", () => {
  it("1. gate on, approved: the check runs inside the root's own turn, the turn closes, done exits 0, verify passes", async () => {
    const run = await goalRun("2", true);
    expect(probe.gated).not.toBeNull();
    expect(probe.errors).toEqual([]);
    expect(probe.results).toEqual([["passed:"]]);
    expect(run.json.goalRounds).toMatchObject({ rounds: 1, stoppedBy: "done" });
    const labels = shape(run.rows);
    const start = labels.indexOf("turn/start:1");
    expect(labels.slice(start)).toEqual(expect.arrayContaining(["check:check-start:1", "check:check-result:1", "check:finished:1", "turn/end:1", "turn/seal:1"]));
    expect(labels.indexOf("turn/seal:1")).toBeGreaterThan(labels.indexOf("check:finished:1"));
    expect(labels.slice(start).some(label => label.startsWith("approval"))).toBe(true);
    expect(run.json.exitCode).toBe(0);
    expect((await verifyAgentRun(dir, run.json.sessionId)).integrityOk).toBe(true);
    facts("STEP0B-1", JSON.stringify({ labels, rootReceipts: sessionReceipts(dir, run.json.sessionId).states, goalReceiptStates: run.json.goalReceiptStates }));
  }, 120_000);

  it("2. gate on, denied: the run stops unavailable with exit 1, the turn closes, verify passes", async () => {
    probe.decision = "DENIED";
    const run = await goalRun("2", true);
    expect(probe.results).toEqual([["unavailable:execution-denied"]]);
    expect(run.json.goalRounds).toMatchObject({ rounds: 1, stoppedBy: "check-unavailable" });
    expect(run.json.exitCode).toBe(1);
    const labels = shape(run.rows);
    expect(labels.at(-1)).toBe("turn/seal:1");
    expect((await verifyAgentRun(dir, run.json.sessionId)).integrityOk).toBe(true);
    facts("STEP0B-2", JSON.stringify({ labels, rootReceipts: sessionReceipts(dir, run.json.sessionId).states, goalReceiptStates: run.json.goalReceiptStates }));
  }, 120_000);

  it("3. no gate: as 1", async () => {
    const run = await goalRun("2", false);
    expect(probe.gated).toBeNull();
    expect(probe.ungated).not.toBeNull();
    expect(probe.results).toEqual([["passed:"]]);
    expect(run.json.goalRounds).toMatchObject({ rounds: 1, stoppedBy: "done" });
    expect(run.json.exitCode).toBe(0);
    expect(shape(run.rows).filter(label => label.startsWith("turn/"))).toEqual(["turn/start:1", "turn/end:1", "turn/seal:1"]);
    expect((await verifyAgentRun(dir, run.json.sessionId)).integrityOk).toBe(true);
    facts("STEP0B-3", JSON.stringify({ rootReceipts: sessionReceipts(dir, run.json.sessionId).states, goalReceiptStates: run.json.goalReceiptStates }));
  }, 120_000);

  it("4. the check turn records no status row and runs no verify-on-stop or baseline check; a failed check before a passing one still exits 0", async () => {
    probe.command = "test -f marker.txt";
    probe.between = round => { if (round === 1) writeFileSync(join(dir, "marker.txt"), "x"); };
    const run = await goalRun("3", true);
    expect(probe.results).toEqual([["failed:nonzero-exit"], ["passed:"]]);
    expect(run.json.goalRounds).toMatchObject({ rounds: 2, stoppedBy: "done" });
    const turnStarts = run.rows.filter(row => row.event_type === "turn/start").map(metaOf);
    expect(turnStarts.every(meta => meta.verifyOnStop === undefined)).toBe(true);
    expect(projectTurnChecks(run.rows)).toEqual([]);
    const kinds = new Set(run.rows.map(metaOf).map(meta => meta.kind).filter(kind => typeof kind === "string"));
    expect(kinds.has("native-verify-on-stop") || kinds.has("native-verify-baseline") || kinds.has("native-turn-verification")).toBe(false);
    expect(run.rows.some(row => row.event_type === "step/start" || row.event_type === "tool/call")).toBe(false);
    facts("STEP0B-4", JSON.stringify({ rootReceipts: sessionReceipts(dir, run.json.sessionId).states, goalReceiptStates: run.json.goalReceiptStates, exitCode: run.json.exitCode }));
    expect(run.json.exitCode).toBe(0);
    expect((await verifyAgentRun(dir, run.json.sessionId)).integrityOk).toBe(true);
  }, 120_000);

  it("5. children run between check turns; no check turn is open while a round's child runs", async () => {
    probe.command = "test -f marker.txt";
    probe.between = round => { if (round === 2) writeFileSync(join(dir, "marker.txt"), "x"); };
    const run = await goalRun("4", false);
    expect(run.json.goalRounds).toMatchObject({ rounds: 3, stoppedBy: "done" });
    const labels = shape(run.rows).filter(label => label.startsWith("turn/") || label.startsWith("agent_delegation_started"));
    expect(labels).toEqual([
      "agent_delegation_started", "turn/start:1", "turn/end:1", "turn/seal:1",
      "agent_delegation_started", "turn/start:2", "turn/end:2", "turn/seal:2",
      "agent_delegation_started", "turn/start:3", "turn/end:3", "turn/seal:3"
    ]);
    const delegationRows = run.rows.filter(row => row.event_type.startsWith("agent_delegation_"));
    expect(delegationRows.every(row => metaOf(row).turn === undefined || metaOf(row).turn === null)).toBe(true);
  }, 120_000);
});
