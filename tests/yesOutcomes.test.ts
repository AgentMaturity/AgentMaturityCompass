import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());
import { handleGovernorRoute } from "../src/api/governorRouter.js";
import { approvalPolicyPath, defaultApprovalPolicy, initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { addUser, initUsersConfig, usersConfigPath } from "../src/auth/authApi.js";
import type { UserRole } from "../src/auth/roles.js";
import { budgetsPath } from "../src/budgets/budgets.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { actionPolicyPath, defaultActionPolicy, initActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { countHookCall } from "../src/governor/agentDailyLimit.js";
import { agentRulesPath } from "../src/governor/agentRules.js";
import { saveAgentRules } from "../src/governor/agentRulesSave.js";
import { buildGovernorReport, runGovernorCheck } from "../src/governor/governorCli.js";
import { governorOutcomes, kindOutcomes, rulesInForce } from "../src/governor/yesOutcomes.js";
import { openLedger } from "../src/ledger/ledger.js";
import { inspectRuntimeFirewallPolicy, writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { startingToolsConfig, withWorkingYes } from "../src/setup/startingRules.js";
import { initToolsConfig, loadVerifiedToolsConfigSnapshot, toolsConfigPath } from "../src/toolhub/toolhubValidators.js";
import type { ActionClass } from "../src/types.js";
import { initWorkspace } from "../src/workspace.js";
import { A4Project } from "./a4/a4Harness.js";
import { initWorkspaceWithoutActionPolicy, observedRunReport } from "./helpers/actionPolicyFixtures.js";
import { installLayer, removeLayer } from "./helpers/managedLayer.js";
import { callRoute } from "./helpers/routeCall.js";
import { writeAnchoredRun } from "./helpers/sealedRun.js";

/** One answer says, for each kind of action, what a yes does here and why, in a sentence a person can read. */
const dirs: string[] = [];
beforeAll(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", "yes-outcomes"); });
afterEach(() => removeLayer());
afterAll(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const scratch = (): string => { const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-yes-outcomes-"))); dirs.push(dir); return dir; };
/** A workspace of an earlier version, and one whose owner once ran `amc firewall enable`. */
const closedOne = (): string => { const dir = scratch(); initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" }); return dir; };
const oldOne = (): string => { const dir = closedOne(); writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" }); return dir; };
/** The rules every new workspace starts with. tests/startingRules.test.ts shows that each set-up signs them. */
const newOne = (): string => { const dir = oldOne(); initActionPolicy(dir, withWorkingYes(defaultActionPolicy())); initToolsConfig(dir, startingToolsConfig()); return dir; };
const people = (dir: string, ...roles: UserRole[][]): void => {
  roles.forEach((own, index) => index === 0
    ? initUsersConfig({ workspace: dir, username: "person0", password: `yes-outcomes-${index}` })
    : addUser({ workspace: dir, username: `person${index}`, roles: own, password: `yes-outcomes-${index}` }));
};
const spoil = (path: string): void => appendFileSync(path, "# changed after signing\n");

interface Row { actionClass: ActionClass; outcome: string; reasons: string[]; afterYes: string; peopleNeeded: number | null; peopleHere: number | null; tools: string[]; sentence: string }
async function answer(dir: string): Promise<{ agentId: string; policy: string; canSwitchOn: boolean; agentRules: string; row: (kind: ActionClass) => Row; outcomes: Row[] }> {
  const { status, json } = await callRoute(handleGovernorRoute, dir, "GET", "/api/v1/governor/outcomes?agentId=default");
  expect(status).toBe(200);
  return { ...json!.data, row: (kind) => json!.data.outcomes.find((row: Row) => row.actionClass === kind) };
}
const NO_TOOL = " No tool of this kind is switched on here.";
const TWO = "It asks first. Two people say yes, then it runs. A person who started the agent while signed in does not count.";
const BAD_FILE = "It does not run, because AMC could not check the rules. An owner has to look at them.";

describe("what a yes does here", () => {
  it("a new workspace: reading runs, a change asks one person, sending asks two, everything else is only simulated", async () => {
    const { canSwitchOn, agentRules, policy, row } = await answer(newOne());
    expect({ canSwitchOn, agentRules, policy }).toEqual({ canSwitchOn: false, agentRules: "none", policy: "signed" });
    expect(row("READ_ONLY")).toMatchObject({ outcome: "runs", afterYes: "runs", peopleNeeded: 0, tools: ["fs.read", "ls", "glob", "grep", "todo", "plan", "plan_exit", "ask_user", "amc_look", "skill.load", "delegate"], sentence: "It runs on its own." });
    expect(row("WRITE_LOW")).toMatchObject({ outcome: "asks a person", afterYes: "runs", peopleNeeded: 1, peopleHere: 0, tools: ["fs.write", "fs.edit"],
      sentence: "It asks first. One person says yes, then it runs." });
    expect(row("WRITE_HIGH")).toMatchObject({ outcome: "asks a person", afterYes: "runs", peopleNeeded: 2, peopleHere: 0, tools: [],
      sentence: `${TWO} Too few people here may say yes, so it cannot run yet. Invite someone.${NO_TOOL}` });
    for (const kind of ["DEPLOY", "SECURITY", "FINANCIAL", "NETWORK_EXTERNAL", "DATA_EXPORT", "IDENTITY"] as const) {
      expect(row(kind), kind).toMatchObject({ outcome: "dry run", afterYes: "simulated", sentence: `AMC only simulates it, also after a yes. A yes never runs this kind of action here.${NO_TOOL}` });
    }
  });

  it("counts the people who may say yes: not those who only read, and not an account that is switched off", async () => {
    const dir = newOne();
    people(dir, ["OWNER"]);
    expect((await answer(dir)).row("WRITE_HIGH")).toMatchObject({ peopleHere: 1, sentence: `${TWO} Too few people here may say yes, so it cannot run yet. Invite someone.${NO_TOOL}` });
    addUser({ workspace: dir, username: "reader", roles: ["VIEWER"], password: "yes-outcomes-reader" });
    expect((await answer(dir)).row("WRITE_HIGH")).toMatchObject({ peopleHere: 1 });
    addUser({ workspace: dir, username: "second", roles: ["APPROVER"], password: "yes-outcomes-second" });
    expect((await answer(dir)).row("WRITE_HIGH")).toMatchObject({ peopleHere: 2, sentence: `${TWO} When one of them starts the agent, you need one more.${NO_TOOL}` });
    addUser({ workspace: dir, username: "third", roles: ["OWNER"], password: "yes-outcomes-third" });
    expect((await answer(dir)).row("WRITE_HIGH")).toMatchObject({ peopleHere: 3, sentence: `${TWO}${NO_TOOL}` });
    spoil(usersConfigPath(dir));
    expect((await answer(dir)).row("WRITE_HIGH")).toMatchObject({ peopleHere: null, sentence: `${TWO}${NO_TOOL}` });
  });

  it("the number of people comes from the signed approval rules", async () => {
    const dir = newOne(), { approvalPolicy } = defaultApprovalPolicy();
    initApprovalPolicy(dir, { approvalPolicy: { ...approvalPolicy, actionClasses: { ...approvalPolicy.actionClasses,
      WRITE_LOW: { ...approvalPolicy.actionClasses.WRITE_LOW!, requiredApprovals: 0 },
      WRITE_HIGH: { ...approvalPolicy.actionClasses.WRITE_HIGH!, requiredApprovals: 2, requireDistinctUsers: false } } } });
    const { row } = await answer(dir);
    expect(row("WRITE_LOW")).toMatchObject({ peopleNeeded: 0, sentence: "Nobody is asked, so nothing changes. An owner has to set one yes here." });
    expect(row("WRITE_HIGH")).toMatchObject({ peopleNeeded: 2,
      sentence: `It asks first. Two people say yes, then it runs. The same person may say yes more than once. Too few people here may say yes, so it cannot run yet. Invite someone.${NO_TOOL}` });
  });

  it("an old workspace without a firewall: nothing runs until an owner switches the working rules on", async () => {
    const { canSwitchOn, outcomes, row } = await answer(closedOne());
    expect(canSwitchOn).toBe(true);
    expect(row("READ_ONLY")).toMatchObject({ outcome: "runs", afterYes: "refused", sentence: "It does not run. No tool works here until an owner switches the working rules on." });
    expect(new Set(outcomes.map((one) => one.afterYes))).toEqual(new Set(["refused"]));
  });

  it("an old workspace with a firewall: a yes only simulates, and the answer says who can change that", async () => {
    const { canSwitchOn, row } = await answer(oldOne());
    expect(canSwitchOn).toBe(true);
    expect(row("READ_ONLY")).toMatchObject({ afterYes: "runs", sentence: "It runs on its own." });
    for (const kind of ["WRITE_LOW", "WRITE_HIGH"] as const) expect(row(kind)).toMatchObject({ outcome: "dry run", afterYes: "simulated",
      sentence: "AMC only simulates it, also after a yes, because the rules of this workspace do not let a yes run it. An owner can switch that on." });
    expect(row("DEPLOY").sentence).toMatch(/^AMC only simulates it, also after a yes\. A yes never runs this kind of action here\./);
  });

  it("the switch leaves sending alone where the approval rules ask fewer than two different people", async () => {
    const dir = oldOne(), { approvalPolicy } = defaultApprovalPolicy();
    initApprovalPolicy(dir, { approvalPolicy: { ...approvalPolicy, actionClasses: { ...approvalPolicy.actionClasses, WRITE_HIGH: { ...approvalPolicy.actionClasses.WRITE_HIGH!, requiredApprovals: 1 } } } });
    const { row } = await answer(dir);
    expect(row("WRITE_LOW").sentence).toContain("An owner can switch that on.");
    expect(row("WRITE_HIGH").sentence).toBe("AMC only simulates it, also after a yes. A yes never runs this kind of action here.");
  });

  it("a last score run that does not verify is named, where a yes would run the call without it", async () => {
    const dir = newOne();
    writeAnchoredRun(dir, getAgentPaths(dir, "default").runsDir, { ...observedRunReport("default"), runId: "run_bad", status: "INVALID", verificationPassed: false });
    const { row } = await answer(dir);
    expect(row("WRITE_LOW")).toMatchObject({ outcome: "dry run", afterYes: "simulated", sentence: "AMC only simulates it, also after a yes, because the last score of this agent could not be checked. "
      + "Run the score again. If that does not help, run amc verify all." });
    expect(row("DEPLOY").sentence).toContain("A yes never runs this kind of action here.");
  });

  it.each([["the action policy", actionPolicyPath], ["the tool list", toolsConfigPath], ["the limits", budgetsPath], ["the firewall", (dir: string) => inspectRuntimeFirewallPolicy(dir).journalPath!]] as const)("a change after signing in %s: nothing runs", async (_name, path) => {
    const dir = newOne();
    spoil(path(dir));
    const { canSwitchOn, outcomes } = await answer(dir);
    expect(canSwitchOn).toBe(false);
    expect(outcomes.map((one) => [one.afterYes, one.sentence.startsWith(BAD_FILE)])).toEqual(outcomes.map(() => ["refused", true]));
  });

  it("approval rules that were changed after signing stop only what has to ask", async () => {
    const dir = newOne();
    initApprovalPolicy(dir);
    spoil(approvalPolicyPath(dir));
    const { row } = await answer(dir);
    expect(row("READ_ONLY")).toMatchObject({ afterYes: "runs", peopleNeeded: null });
    expect(row("WRITE_LOW")).toMatchObject({ afterYes: "refused", peopleNeeded: null, sentence: BAD_FILE });
  });

  it("a workspace without signed rules: AMC says that it cannot say", async () => {
    const dir = scratch();
    initWorkspaceWithoutActionPolicy({ workspacePath: dir, trustBoundaryMode: "isolated" });
    writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" });
    const { canSwitchOn, row } = await answer(dir);
    expect(canSwitchOn).toBe(false);
    expect(row("WRITE_LOW")).toMatchObject({ outcome: "no signed policy", afterYes: "unknown", sentence: "AMC cannot say what happens. This workspace has no signed rules." });
  });

  it("a kind without a rule, and reading that a person has to allow", async () => {
    const dir = newOne(), policy = defaultActionPolicy();
    initActionPolicy(dir, { ...policy, actions: policy.actions.filter((rule) => rule.actionClass !== "DEPLOY").map((rule) => rule.actionClass === "READ_ONLY" ? { ...rule, sensitive: true } : rule) });
    const { row } = await answer(dir);
    expect(row("DEPLOY")).toMatchObject({ outcome: "blocked", afterYes: "refused", sentence: `It does not run. The rules of this workspace do not allow this kind of action.${NO_TOOL}` });
    expect(row("READ_ONLY")).toMatchObject({ outcome: "asks a person", afterYes: "runs", peopleNeeded: 1, sentence: "It asks first. One person says yes, then it runs." });
  });

  it("the organisation's own rules on this computer count too", async () => {
    const dir = newOne();
    installLayer({ execute: { denyClasses: ["WRITE_HIGH"] }, approvals: { requiredClasses: ["READ_ONLY"] }, tools: { deny: ["fs.edit"] } });
    const { row } = await answer(dir);
    expect(row("READ_ONLY")).toMatchObject({ outcome: "asks a person", afterYes: "runs", peopleNeeded: 1, sentence: "It asks first. One person says yes, then it runs." });
    expect(row("WRITE_LOW")).toMatchObject({ afterYes: "runs", tools: ["fs.write"] });
    expect(row("WRITE_HIGH")).toMatchObject({ outcome: "blocked", afterYes: "refused", sentence: `It does not run. Your organisation does not allow this kind of action on this computer.${NO_TOOL}` });
  });

  it("the stricter rules of one agent count for this agent, everywhere somebody asks beforehand", async () => {
    const dir = newOne(), check = (actionClass: ActionClass, more: { approvedByPerson?: true; agentId?: string } = {}) =>
      runGovernorCheck({ workspace: dir, agentId: "default", actionClass, riskTier: "med", mode: "EXECUTE", ...more });
    const house = { read: check("READ_ONLY"), write: check("WRITE_LOW") }, asksFirst = "The rules of this agent ask a person before each action of this kind (READ_ONLY).";
    await saveAgentRules({ workspace: dir, ownerId: "owner-1", checkOwner: () => undefined, expected: null,
      wish: { agentId: "default", actions: { READ_ONLY: "ASK_FIRST", WRITE_LOW: "NEVER", DEPLOY: "ASK_FIRST" }, dailyLimits: {}, folder: null } });
    const { agentRules, row } = await answer(dir), never = "It does not run. The rules of this agent say never.";
    expect(agentRules).toBe("signed");
    expect(row("READ_ONLY")).toMatchObject({ outcome: "asks a person", afterYes: "runs", peopleNeeded: 1, sentence: "It asks first. One person says yes, then it runs." });
    expect(row("WRITE_LOW")).toMatchObject({ outcome: "blocked", afterYes: "refused", reasons: [never], sentence: never });
    expect(row("WRITE_HIGH")).toMatchObject({ outcome: "asks a person", afterYes: "runs", peopleNeeded: 2 });
    expect(row("DEPLOY")).toMatchObject({ outcome: "dry run", afterYes: "simulated", sentence: `AMC only simulates it, also after a yes. A yes never runs this kind of action here.${NO_TOOL}` });
    expect(check("READ_ONLY")).toEqual({ ...house.read, effectiveMode: "SIMULATE", reasons: [asksFirst, ...house.read.reasons], requiredApprovals: [asksFirst, ...house.read.requiredApprovals] });
    expect(check("READ_ONLY", { approvedByPerson: true })).toEqual(house.read);
    expect(check("WRITE_LOW", { approvedByPerson: true })).toMatchObject({ allowed: false, effectiveMode: "SIMULATE", reasons: ["The rules of this agent say never to this kind of action (WRITE_LOW)."] });
    expect(buildGovernorReport({ workspace: dir, agentId: "default" }).markdown).toContain("| WRITE_LOW | no | no | The rules of this agent say never to this kind of action (WRITE_LOW). |");

    expect(governorOutcomes(dir, "another")).toMatchObject({ agentRules: "none", outcomes: expect.arrayContaining([expect.objectContaining({ actionClass: "READ_ONLY", sentence: "It runs on its own." })]) });
    expect(check("WRITE_LOW", { agentId: "another" })).toMatchObject({ allowed: true, reasons: [house.write.reasons[0], ...house.write.reasons.slice(1).map(() => expect.any(String))] });

    spoil(agentRulesPath(dir, "default"));
    const damaged = await answer(dir), nothing = "Nothing runs for this agent. AMC could not check the rules of this agent: the file was changed after an owner signed it. An owner has to save them again.";
    expect(damaged.agentRules).toBe("refused");
    expect(damaged.outcomes.map((one) => [one.outcome, one.afterYes, one.sentence.replace(NO_TOOL, "")])).toEqual(damaged.outcomes.map(() => ["blocked", "refused", nothing]));
    expect(check("READ_ONLY")).toMatchObject({ allowed: false });
  });

  it("a folder for one agent: the tools that keep to it, the kinds that lose every tool, and a program AMC cannot hold", async () => {
    const dir = oldOne(), rules = (wish: Partial<Parameters<typeof saveAgentRules>[0]["wish"]>, expected: string | null): Promise<string> =>
      saveAgentRules({ workspace: dir, ownerId: "owner-1", checkOwner: () => undefined, expected, wish: { agentId: "default", actions: {}, dailyLimits: {}, folder: null, ...wish } });
    initActionPolicy(dir, withWorkingYes(defaultActionPolicy()));
    const { config } = loadVerifiedToolsConfigSnapshot(dir);
    initToolsConfig(dir, { tools: { ...config!.tools, allowedTools: [...config!.tools.allowedTools, { name: "acp_delegate", actionClass: "DATA_EXPORT", requireExecTicket: false }] } });
    mkdirSync(join(dir, "letters"));
    const before = await answer(dir), only = "This agent may only use files in the folder letters.";
    expect([before.row("READ_ONLY").tools, before.row("DATA_EXPORT").tools]).toEqual([expect.arrayContaining(["fs.read", "git.status"]), ["acp_delegate"]]);
    const digest = await rules({ folder: "letters" }, null), { row } = await answer(dir);
    expect(row("READ_ONLY")).toMatchObject({ outcome: "runs", afterYes: "runs", sentence: "It runs on its own. Only files in the folder letters." });
    expect(row("READ_ONLY").tools.sort()).toEqual(["fs.read", "glob", "grep", "ls"]);
    expect(row("WRITE_LOW")).toMatchObject({ outcome: "asks a person", afterYes: "runs", sentence: "It asks first. One person says yes, then it runs. Only files in the folder letters." });
    expect(row("WRITE_LOW").tools.sort()).toEqual(["apply_patch", "fs.edit", "fs.write"]);
    const lost = `It does not run. ${only} AMC cannot hold ${before.row("WRITE_HIGH").tools[0]} to it.`;
    expect(row("WRITE_HIGH")).toMatchObject({ outcome: "blocked", afterYes: "refused", reasons: [lost], tools: [], sentence: lost });
    expect(row("NETWORK_EXTERNAL")).toMatchObject({ tools: ["http.fetch"], sentence: before.row("NETWORK_EXTERNAL").sentence });
    const program = "It does not run. This agent has rules of its own, and AMC cannot hold the program that acp_delegate starts to them.";
    expect(row("DATA_EXPORT")).toMatchObject({ outcome: "blocked", afterYes: "refused", sentence: program });

    rmSync(join(dir, "letters"), { recursive: true });
    symlinkSync(tmpdir(), join(dir, "letters"));
    expect((await answer(dir)).row("READ_ONLY")).toMatchObject({ outcome: "blocked", sentence: `It does not run. ${only} Something else is in its place now, so an owner has to look at it.` });
    await rules({}, digest);
    expect((await answer(dir)).outcomes, "taken out again").toEqual(before.outcomes);
  });

  const USED_UP = "It does not run any more today, because the limit for today is used up.";
  it("a lower number a day for one agent: when it is exactly used up, the next one does not run, and everybody who asks beforehand reads so", async () => {
    const dir = newOne(), check = (agentId: string) => runGovernorCheck({ workspace: dir, agentId, actionClass: "WRITE_LOW", riskTier: "med", mode: "EXECUTE", approvedByPerson: true });
    await saveAgentRules({ workspace: dir, ownerId: "owner-1", checkOwner: () => undefined, expected: null, wish: { agentId: "default", actions: {}, dailyLimits: { WRITE_LOW: 1 }, folder: null } });
    expect((await answer(dir)).row("WRITE_LOW")).toMatchObject({ outcome: "asks a person", afterYes: "runs", sentence: "It asks first. One person says yes, then it runs." });
    expect(check("default")).toMatchObject({ allowed: true, effectiveMode: "EXECUTE" });
    const ledger = openLedger(dir);
    try { countHookCall(ledger, { workspace: dir, agentId: "default", actionId: "one", kinds: ["WRITE_LOW"] }); } finally { ledger.close(); }
    expect((await answer(dir)).row("WRITE_LOW")).toMatchObject({ outcome: "blocked", afterYes: "refused", reasons: [USED_UP], sentence: USED_UP });
    const reason = "The rules of this agent allow 1 of these a day (WRITE_LOW), and they are used up for today.";
    expect(check("default")).toMatchObject({ allowed: false, effectiveMode: "SIMULATE", reasons: [reason] });
    expect(buildGovernorReport({ workspace: dir, agentId: "default" }).markdown).toContain(`| WRITE_LOW | yes | no | ${reason} |`);
    expect(governorOutcomes(dir, "another").outcomes.find((row) => row.actionClass === "WRITE_LOW")).toMatchObject({ afterYes: "runs" });
    expect(check("another")).toMatchObject({ allowed: true, effectiveMode: "EXECUTE" });
  });

  it("work that is stopped, and the number of the workspace: passed, exactly used up, and zero", () => {
    const rules = rulesInForce(newOne(), "default"), inputs = rules.governor();
    const told = (governor: typeof inputs) => { const { outcome, afterYes, sentence } = kindOutcomes({ ...rules, governor: () => governor }).find((row) => row.actionClass === "WRITE_LOW")!; return [outcome, afterYes, sentence]; };
    const passed = { ...inputs, budget: { ...inputs.budget, ok: false, exceededActionClasses: ["WRITE_LOW" as const] } };
    const zero = { ...inputs, budget: { ...inputs.budget, usedUpActionClasses: ["WRITE_LOW" as const] } };
    const { usage } = zero.budget, exactly = { ...zero, budget: { ...zero.budget, usage: { ...usage, daily: { ...usage.daily, toolExecutes: { ...usage.daily.toolExecutes, WRITE_LOW: 50 } } } } };
    expect(told(passed)[2]).toBe(USED_UP);
    expect(told(exactly)).toEqual(["blocked", "refused", USED_UP]);
    expect(told(zero)).toEqual(["blocked", "refused", "It does not run. The limit of this workspace for this kind of action is 0 a day."]);
    expect(told({ ...passed, freeze: { active: true, actionClasses: ["WRITE_LOW"], incidentIds: ["incident_1"], incidents: [], integrityProblems: [] } })[2]).toBe("It does not run now, because work is stopped.");
  });

  it("a plan that does not check out names the plan and stops the tools of that agent alone", async () => {
    const dir = newOne();
    vi.stubEnv("AMC_A4_PREVIEW", "1");
    initApprovalPolicy(dir, defaultApprovalPolicy());
    const { owner } = initUsersConfig({ workspace: dir, username: "person0", password: "yes-outcomes-0" });
    const { projectId } = await A4Project.create(dir, owner, "Visit helper", "default");
    const read = (id: string) => callRoute(handleGovernorRoute, dir, "GET", "/api/v1/governor/outcomes?agentId=" + id);
    expect(await read("default")).toMatchObject({ status: 200, json: { data: { planned: null } } });
    const ledger = openLedger(dir);
    try {
      expect(ledger.db.prepare("UPDATE a4_projects SET head_digest = 'damaged' WHERE project_id = ?").run(projectId).changes).toBe(1);
    } finally { ledger.close(); }
    const reply = await read("default");
    expect(reply.status).toBe(409);
    expect(reply.json).toMatchObject({ ok: false, code: "PLAN_UNCHECKED",
      error: `AMC could not check the plan of this agent, so it gets no tools now. In a terminal, amc a4 verify ${projectId} says what is wrong.` });
    expect(reply.json).not.toHaveProperty("data");
    expect(reply.body).not.toContain("damaged");
    expect(await read("another")).toMatchObject({ status: 200, json: { data: { agentId: "another", planned: null } } });
  });
});
