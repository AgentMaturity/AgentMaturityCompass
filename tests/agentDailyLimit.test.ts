import { appendFileSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import YAML from "yaml";
import { clearPiDigestCache } from "../src/adapters/pi/piInstall.js";
import { projectNativeRunDiagnostics } from "../src/agent/nativeFailureGuidance.js";
import { listApprovalRequests } from "../src/approvals/approvalChainStore.js";
import { decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { defaultApprovalPolicy, initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { budgetsPath, evaluateBudgetStatus, loadBudgetsConfig, signBudgetsConfig } from "../src/budgets/budgets.js";
import { AGENT_ACTION_COUNTED } from "../src/budgets/nativeBudgetUsage.js";
import { countHookCall } from "../src/governor/agentDailyLimit.js";
import { agentRulesPath } from "../src/governor/agentRules.js";
import { saveAgentRules } from "../src/governor/agentRulesSave.js";
import { openLedger } from "../src/ledger/ledger.js";
import { STORE_RECOVERY } from "../src/session/acceptHeadCommand.js";
import { nativeTurnFailureWords } from "../src/studio/nativeResidency.js";
import { AMCNativeRefusedError } from "../src/sdk/nativeAgentErrors.js";
import { ToolHubService } from "../src/toolhub/toolhubServer.js";
import type { ActionClass, EvidenceEvent } from "../src/types.js";
import { agentCall, OWNER_ONE } from "./helpers/agentCall.js";
import { agentId } from "./helpers/claudeCodeHookFixtures.js";
import { HOOK_PROGRAMS } from "./helpers/hookPrograms.js";
import { controlledWorkspace, removeFixtureWorkspaces } from "./helpers/piHookFixtures.js";

/**
 * How many actions of a kind an agent has left today: by its own rules, which count every way it takes, and by the number
 * of the workspace. A question is not asked when none is left, and two calls in the same moment never share the last one.
 */
afterEach(() => { removeFixtureWorkspaces(); clearPiDigestCache(); });

const prepared = (workspace: string): string => {
  const dir = realpathSync.native(workspace);
  mkdirSync(join(dir, ".amc", "agents", agentId), { recursive: true });
  mkdirSync(join(dir, "workspace", "output"), { recursive: true });
  return dir;
};
const allow = (workspace: string, number: number): Promise<string> => saveAgentRules({ workspace, ownerId: "owner-1", checkOwner: () => undefined, expected: null,
  wish: { agentId, actions: {}, dailyLimits: { WRITE_LOW: number }, folder: null } });
/** The number of the workspace for small changes, for every agent. */
function houseNumber(workspace: string, number: number): void {
  const config = loadBudgetsConfig(workspace);
  config.budgets.perAgent.default!.daily.maxToolExecutes.WRITE_LOW = number;
  writeFileSync(budgetsPath(workspace), YAML.stringify(config));
  signBudgetsConfig(workspace);
}
/** Signed approval rules under which `people` say yes to a small change. */
function peopleForSmallChanges(workspace: string, people: number): void {
  const rules = defaultApprovalPolicy(), classes = rules.approvalPolicy.actionClasses;
  initApprovalPolicy(workspace, { approvalPolicy: { ...rules.approvalPolicy, actionClasses: { ...classes, WRITE_LOW: { ...classes.WRITE_LOW!, requiredApprovals: people } } } });
}
const sayYes = (workspace: string, approvalId: string): void => {
  decideApprovalForIntent({ workspace, agentId, approvalId, decision: "APPROVED", mode: "EXECUTE", reason: "test answer", userId: OWNER_ONE.userId,
    username: OWNER_ONE.userId, userRoles: [...OWNER_ONE.roles], reviewerAuthentication: "authenticated" });
};
const rows = (workspace: string): EvidenceEvent[] => {
  const ledger = openLedger(workspace, { readonly: true });
  try { return ledger.getAllEvents(); } finally { ledger.close(); }
};
const counted = (workspace: string): number => rows(workspace).filter((row) => (JSON.parse(row.meta_json) as { auditType?: string }).auditType === AGENT_ACTION_COUNTED).length;
const USED_UP = "The rules of this agent allow 1 of these a day (WRITE_LOW), and they are used up for today.";

const exec = Database.prototype.exec;
afterEach(() => { Database.prototype.exec = exec; });
/** Another AMC process takes one of this kind, right before the next change of the records gets its lock. */
function meanwhileOneIsTaken(workspace: string): void {
  let open = true;
  Database.prototype.exec = function (this: Database.Database, sql: string) {
    if (open && sql === "BEGIN IMMEDIATE") {
      open = false;
      const ledger = openLedger(workspace);
      try { expect(countHookCall(ledger, { workspace, agentId, actionId: "another-process", kinds: ["WRITE_LOW"] }), "the other process got one").toBeNull(); } finally { ledger.close(); }
    }
    return exec.call(this, sql);
  };
}

describe("two calls in the same moment, and one left", () => {
  it("through hooks: a person said yes to the late one, and it is refused all the same, also when it is tried again", async () => {
    const { workspace, write, ask } = HOOK_PROGRAMS["Claude Code"], dir = prepared(workspace()), late = write(join(dir, "workspace", "output", "late.txt"), "late");
    await allow(dir, 1);
    expect(ask(dir, late, "late").decision).toBe("deny");
    sayYes(dir, listApprovalRequests({ workspace: dir, agentId })[0]!.approvalRequestId);
    meanwhileOneIsTaken(dir);
    expect(ask(dir, late, "late")).toMatchObject({ decision: "deny", reason: expect.stringContaining(USED_UP) });
    expect(ask(dir, late, "late").decision).toBe("deny");
    expect(counted(dir), "only the other one counts").toBe(1);
  }, 120_000);

  it.each([["with a yes", 1], ["when nobody has to say yes", 0]] as const)("ToolHub, %s: the late one does not run", async (_when, people) => {
    const dir = prepared(controlledWorkspace(agentId)), file = join(dir, "workspace", "output", "late.txt");
    peopleForSmallChanges(dir, people);
    await allow(dir, 1);
    const service = new ToolHubService(dir), intent = service.createIntent({ initiator: "test", agentId, toolName: "fs.write", args: { path: "./workspace/output/late.txt", content: "late" }, requestedMode: "EXECUTE" });
    if (intent.approvalRequestId) sayYes(dir, intent.approvalRequestId);
    meanwhileOneIsTaken(dir);
    const late = await service.executeIntent({ intentId: intent.intentId, ...(intent.approvalRequestId ? { approvalRequestId: intent.approvalRequestId } : {}) });
    expect(late).toMatchObject({ allowed: false, reasons: [expect.stringContaining(USED_UP)] });
    expect(existsSync(file)).toBe(false);
    expect(rows(dir).filter((row) => row.event_type === "tool_action" && (JSON.parse(row.meta_json) as { effectiveMode?: string }).effectiveMode === "EXECUTE")).toEqual([]);
  }, 120_000);
});

it("the same call through hooks counts once, however often the program sends it", async () => {
  const { workspace, write, ask } = HOOK_PROGRAMS.Pi, dir = prepared(workspace()), call = write(join(dir, "workspace", "output", "one.txt"), "one");
  peopleForSmallChanges(dir, 0);
  await allow(dir, 1);
  expect([ask(dir, call, "one").decision, ask(dir, call, "one").decision, counted(dir)]).toEqual(["allow", "allow", 1]);
  expect(ask(dir, call, "two").reason).toContain(USED_UP);
}, 120_000);

describe("the number of the workspace on ToolHub", () => {
  const write = async (dir: string, name: string, beforeItRuns: () => void = () => undefined) => {
    const service = new ToolHubService(dir), intent = service.createIntent({ initiator: "test", agentId, toolName: "fs.write", args: { path: `./workspace/output/${name}`, content: name }, requestedMode: "EXECUTE" });
    if (intent.approvalRequestId) sayYes(dir, intent.approvalRequestId);
    beforeItRuns();
    const done = await service.executeIntent({ intentId: intent.intentId, ...(intent.approvalRequestId ? { approvalRequestId: intent.approvalRequestId } : {}) });
    return { asked: intent.approvalRequestId !== undefined, ran: existsSync(join(dir, "workspace", "output", name)), code: done.result.auditType, words: done.reasons.join(" ") };
  };
  const REFUSED = { asked: false, ran: false, code: "BUDGET_EXCEEDED", words: "daily tool budget exhausted for WRITE_LOW" };

  it("lets that many run, as AMC's own agent does, and asks nobody about one more", async () => {
    const dir = prepared(controlledWorkspace(agentId));
    houseNumber(dir, 2);
    for (const name of ["a.txt", "b.txt"]) expect(await write(dir, name), name).toMatchObject({ asked: true, ran: true });
    expect(evaluateBudgetStatus(dir, agentId)).toMatchObject({ ok: true, exceededActionClasses: [], usedUpActionClasses: expect.arrayContaining<ActionClass>(["WRITE_LOW", "SECURITY", "FINANCIAL"]) });
    expect(await write(dir, "c.txt")).toEqual(REFUSED);
    houseNumber(dir, 0);
    expect(await write(dir, "d.txt")).toEqual(REFUSED);
  }, 120_000);

  it.each([["with a yes", 1, "ACTION_DISPATCH_DENIED"], ["when nobody has to say yes", 0, "BUDGET_EXCEEDED"]] as const)("two calls in the same moment and one left, %s: the late one does not run", async (_when, people, code) => {
    const dir = prepared(controlledWorkspace(agentId));
    peopleForSmallChanges(dir, people);
    await allow(dir, 5); // the other process counts only for an agent with a number of its own
    houseNumber(dir, 1); // since then the smaller one
    expect(await write(dir, "late.txt", () => meanwhileOneIsTaken(dir))).toEqual({ asked: people === 1, ran: false, code, words: expect.stringContaining(REFUSED.words) });
  }, 120_000);
});

describe("an agent whose own rules AMC cannot check", () => {
  it("asks no AI company either, and a person reads what to do", async () => {
    const dir = prepared(controlledWorkspace(agentId));
    await allow(dir, 1);
    appendFileSync(agentRulesPath(dir, agentId), "# changed\n");
    const call = await agentCall({ workspace: dir, agentId, tool: "fs.read", args: { path: "workspace/one.txt" } });
    expect(call).toMatchObject({ outcome: null, asked: [], content: "Nothing runs for this agent. AMC could not check the rules of this agent: the file was changed after an owner signed it. An owner has to save them again." });
    const failed = rows(dir).find((row) => row.event_type === "request/failure")!;
    const [{ guidance }] = projectNativeRunDiagnostics(rows(dir), failed.session_id) as [ReturnType<typeof projectNativeRunDiagnostics>[number]];
    const words = `AMC could not check the rules of this agent, so nothing runs for it. No question was sent to an AI company. Run amc verify all. ${STORE_RECOVERY} If the agent is still refused, an owner must check and save its rules again.`;
    expect([guidance.code, `${guidance.summary} ${guidance.nextAction}`]).toEqual(["AMC_AGENT_RULES_REFUSED", words]);
    expect(nativeTurnFailureWords(new AMCNativeRefusedError(-32603, "refused", { failureCodes: ["AMC_AGENT_RULES_REFUSED"] })), "the same words in the Chat").toContain(words);
  }, 120_000);
});
