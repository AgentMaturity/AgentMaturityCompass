import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fence } from "./helpers/mockFence.js";
import { startingKind } from "../src/mcp/mcpLook.js";
import { nativeMcpToolName } from "../src/mcp/nativeMcpClient.js";
import { rulesNow } from "../src/rules/commandsOn.js";
import { ownYesHere, programToSign, programYesOn, programYesViews } from "../src/rules/programYes.js";
import { agentCall, OWNER_ONE, OWNER_TWO, STARTED_IT, switchOn, type Voter } from "./helpers/agentCall.js";
import { everything, folder, PASSWORD as password, press, refused, removeFolders, sign, view } from "./helpers/aiRules.js";
import { callRoute } from "./helpers/routeCall.js";
import { openActionJournal } from "../src/actions/actionJournal.js";
import { requestManualResolution, resolveManually } from "../src/actions/reconcile.js";
import { handleRecordRead } from "../src/api/evidenceRecordsRouter.js";
import { houseRules } from "../src/api/houseRules.js";
import { approvalStatusPayload, createApprovalForIntent, decideApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { loadApprovalRequestRecord } from "../src/approvals/approvalChainStore.js";
import { approvalPolicySchema } from "../src/approvals/approvalPolicySchema.js";
import { loadVerifiedApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { addUser, initUsersConfig, listUsers, revokeUser } from "../src/auth/authApi.js";
import { configWeakenings } from "../src/domains/operatingProfiles/operatingProfileActivation.js";
import { openLedger } from "../src/ledger/ledger.js";
import { approvalRuleForCall } from "../src/rules/callRule.js";
import { fencedCommandTool, startingToolsConfig } from "../src/setup/startingRules.js";
import { compiledPolicyDenial } from "../src/tools/guards/compiledPolicyGuard.js";
import type { ActionClass } from "../src/types.js";

const COMMAND = { tool: "bash", args: { command: "echo hello" } };
/** One owner, whose account is the one that starts the agent, with commands on and the own yes ticked. */
async function ownYesFolder(): Promise<string> {
  const list = startingToolsConfig(), dir = folder({ tools: { ...list.tools, allowedTools: [...list.tools.allowedTools, { name: "apply_patch", actionClass: "WRITE_LOW" }] } });
  initUsersConfig({ workspace: dir, username: STARTED_IT.userId, password });
  await sign(dir, { commands: true, ownYes: true });
  return dir;
}
const run = (workspace: string, voters: readonly Voter[], call: { tool: string; args: Record<string, unknown> } = COMMAND) => agentCall({ workspace, ...call, voters });
const asked = (workspace: string, approvalRequestId: string) => loadApprovalRequestRecord({ workspace, agentId: "default", approvalRequestId });

beforeEach(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", "own-yes-test"); Object.assign(fence, { there: true, commands: [], end: {} }); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); removeFolders(); });

test("the one who asked says yes once, the command runs, and the record says that it was the same person", async () => {
  const dir = await ownYesFolder(), call = await run(dir, [STARTED_IT]);
  expect(call).toMatchObject({ outcome: "OK", content: '[amc] With the yes, the person wrote: "test answer" Take it into account.\nit ran', asked: ["bash"], refusedVotes: [] });
  expect(fence.commands).toHaveLength(1);
  const request = asked(dir, call.requestIds[0]!);
  expect(request).toMatchObject({ requiredApprovals: 1, requireDistinctUsers: false, initiator: STARTED_IT.userId });
  expect(request.expiresTs - request.createdTs).toBe(15 * 60_000);
  const ledger = openLedger(dir, { readonly: true });
  const id = ledger.getAllEvents().find((row) => row.event_type === "approval/answer" && row.meta_json.includes(call.requestIds[0]!))!.id;
  ledger.close();
  const { json } = await callRoute((path, _method, req, res, workspace) => Promise.resolve(handleRecordRead(path, req, res, workspace, new Set(["OWNER"]))), dir, "GET", `/api/v1/evidence/records/${id}`);
  expect(json!.data.facts).toContainEqual({ name: "Asked by", value: "The same person asked and said yes." });
}, 60_000);

test("the own yes is signed only with the password of the owner, and an open page alone changes nothing", async () => {
  const dir = folder();
  initUsersConfig({ workspace: dir, username: STARTED_IT.userId, password });
  await sign(dir, { commands: true, ownYes: false });
  for (const change of [{ ownYes: "on" }, { ownYes: "on", for: "web" }]) {
    const seen = (await press(dir, change)).data!, yes = { approve: seen.digest, confirmed: seen.weaker };
    expect(seen.password).toBe(true);
    const before = everything(dir).filter((line) => line.includes("approval-policy"));
    expect(refused(await press(dir, change, yes))).toEqual([403, "PASSWORD_WRONG", "Type your password to sign this. Nothing was signed."]);
    expect(refused(await press(dir, change, { ...yes, password: "not my password" }))).toEqual([403, "PASSWORD_WRONG", "That is not your password. Nothing was signed."]);
    expect(everything(dir).filter((line) => line.includes("approval-policy"))).toEqual(before);
    expect((await press(dir, change, { ...yes, password })).status).toBe(201);
  }
  // Two people again is stricter, so it asks for no password.
  const less = await press(dir, { ownYes: "two" });
  expect([less.data!.password, less.data!.words]).toEqual([undefined, ["To run a command, an agent needs a yes from two different people again."]]);
}, 60_000);

test("without the tick the same yes does not run it", async () => {
  const dir = folder();
  initUsersConfig({ workspace: dir, username: STARTED_IT.userId, password });
  await sign(dir, { commands: true, ownYes: false });
  const call = await run(dir, [STARTED_IT]);
  expect([call.outcome === "OK", call.refusedVotes.length, fence.commands]).toEqual([false, 1, []]);
  expect((await run(dir, [OWNER_ONE, OWNER_TWO])).outcome).toBe("OK");
}, 60_000);

test("everything else of this kind still needs two people", async () => {
  const dir = await ownYesFolder();
  switchOn(dir, ["test.send"]);
  const remove = { tool: "apply_patch", args: { patchText: "*** Begin Patch\n*** Delete File: old.txt\n*** End Patch" } };
  for (const call of [{ tool: "test.send", args: { text: "hello" } as Record<string, unknown> }, remove]) {
    const { outcome, requestIds } = await run(dir, [STARTED_IT], call);
    expect(outcome, call.tool).not.toBe("OK");
    for (const id of requestIds) expect(asked(dir, id), call.tool).toMatchObject({ requiredApprovals: 2, requireDistinctUsers: true });
  }
  // A hook, a tool program and an agent build raise their questions without the word of a chat, also for a command.
  const { approval } = createApprovalForIntent({ workspace: dir, agentId: "default", intentId: `hook-${randomUUID()}`, toolName: "bash", actionClass: "WRITE_HIGH",
    requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high", intentPayload: { command: "ls" } });
  expect(asked(dir, approval.approvalRequestId)).toMatchObject({ requiredApprovals: 2, requireDistinctUsers: true });
  expect(approvalStatusPayload({ workspace: dir, agentId: "default", approvalId: approval.approvalRequestId }).status).toBe("PENDING");
}, 60_000);

test("when AMC cannot say how a command ended, the owner alone says it", async () => {
  const dir = await ownYesFolder(), journal = openActionJournal(dir);
  try {
    fence.end = { exitCode: null, cancelled: true, treeExitProven: false };
    expect((await run(dir, [STARTED_IT])).outcome).toBe("TOOL_OUTCOME_UNKNOWN");
    fence.end = {};
    expect((await run(dir, [STARTED_IT])).content).toMatch(/blocked_by_unreconciled/);
    const [open] = journal.blockingExecutions({ workspaceId: journal.workspaceId, agentId: "default" });
    const said = { workspace: dir, effect: "applied" as const, externalRef: null, operatorId: STARTED_IT.userId, note: "I looked at my files." };
    const question = requestManualResolution(open!, said);
    expect(question.requiredApprovals).toBe(1);
    decideApprovalForIntent({ workspace: dir, agentId: "default", approvalId: question.approvalRequestId, decision: "APPROVED", mode: "EXECUTE", reason: "looked", userId: STARTED_IT.userId,
      username: STARTED_IT.userId, userRoles: ["OWNER"], reviewerAuthentication: "authenticated" });
    expect(resolveManually(open!, { ...said, approvalRequestId: question.approvalRequestId }).resolution).toBe("operator");
    expect((await run(dir, [STARTED_IT])).outcome).toBe("OK");
  } finally { journal.close(); }
}, 60_000);

test("without its line about the fence, a command needs two people again", async () => {
  const dir = await ownYesFolder();
  fence.there = false;
  expect((await view(dir)).rows.find(({ id }) => id === "commands")!.sentence).toMatch(/^No\. Commands need a fence/);
  fence.there = true;
  const { nativeSandbox: _fence, ...plain } = fencedCommandTool(), { initToolsConfig } = await import("../src/toolhub/toolhubValidators.js"), list = startingToolsConfig();
  initToolsConfig(dir, { tools: { ...list.tools, allowedTools: [...list.tools.allowedTools, plain] } });
  const call = await run(dir, [STARTED_IT]);
  expect(asked(dir, call.requestIds[0]!)).toMatchObject({ requiredApprovals: 2 });
  expect(fence.commands).toEqual([]);
}, 60_000);

test("a signed plan that wants two people stops the command", async () => {
  const dir = await ownYesFolder(), rule = { requiredApprovals: 2, requireDistinctUsers: true, rolesAllowed: ["OWNER", "APPROVER"], ttlMinutes: 60, controlIds: ["two"] };
  const plan = { controls: [], runtimePolicy: { toolPipeline: { visibleTools: ["bash", "test.send"], guards: [] }, approvals: { WRITE_HIGH: rule } } };
  const denial = (name: string) => compiledPolicyDenial(plan as never, dir, { name, actionClass: "WRITE_HIGH" as ActionClass, workspace: dir, agentId: "default" } as never);
  expect(denial("bash")).toMatch(/requiredApprovals 1 < 2/);
  expect(denial("test.send") ?? "").not.toMatch(/requiredApprovals/);
}, 60_000);

test("the number in the file stays, so an AMC that does not know the names asks two people", async () => {
  const dir = await ownYesFolder(), policy = loadVerifiedApprovalPolicy(dir).policy!, rule = policy.approvalPolicy.actionClasses.WRITE_HIGH!;
  expect(rule).toMatchObject({ requiredApprovals: 2, requireDistinctUsers: true, ownYesFor: ["bash"] });
  const named = (ownYesFor: string[]) => approvalPolicySchema.parse({ approvalPolicy: { ...policy.approvalPolicy, actionClasses: { ...policy.approvalPolicy.actionClasses, WRITE_HIGH: { ...rule, ownYesFor } } } });
  // Another name in the file changes nothing, and a name that comes in is less strict.
  expect(approvalRuleForCall(named(["test.send"]), { toolName: "test.send", actionClass: "WRITE_HIGH" })).toMatchObject({ requiredApprovals: 2 });
  expect(configWeakenings.approvalPolicy(named([]), policy).join()).toMatch(/ownYesFor/);
  expect(configWeakenings.approvalPolicy(policy, named([]))).toEqual([]);
}, 60_000);

test("a second person joins, and AMC asks until an owner answers", async () => {
  const dir = await ownYesFolder(), asks = async () => [(await view(dir)).commands!.ownYes.ask, (houseRules(dir).approvals as { askTwoAgain: string[] }).askTwoAgain.includes("commands")];
  expect(await asks()).toEqual([false, false]);
  expect((await press(dir, { ownYes: "keep" })).code).toBe("NOTHING_TO_CHANGE");
  addUser({ workspace: dir, username: "ben", roles: ["VIEWER"], password });
  expect(await asks(), "a person who may not say yes").toEqual([false, false]);
  addUser({ workspace: dir, username: "cleo", roles: ["APPROVER"], password });
  expect(await asks()).toEqual([true, true]);
  expect((await press(dir, { ownYes: "keep" })).status).toBe(201);
  expect(await asks()).toEqual([false, false]);
  const back = await sign(dir, { ownYes: "two" });
  expect([back.weaker, loadVerifiedApprovalPolicy(dir).policy!.approvalPolicy.actionClasses.WRITE_HIGH!.ownYesFor]).toEqual([[], undefined]);
  expect(await press(dir, { ownYes: "on" })).toMatchObject({ code: "NOT_POSSIBLE", error: "Two people work here, so two have to say yes." });
  for (const username of ["ben", "cleo"]) revokeUser({ workspace: dir, username });
  expect(listUsers(dir).filter(({ status }) => status === "ACTIVE")).toHaveLength(1);
  await sign(dir, { ownYes: "on" });
  expect((await run(dir, [STARTED_IT])).outcome).toBe("OK");
}, 90_000);

const programName = nativeMcpToolName("notes", "edit");
function withNotes(fingerprint: string) {
  const { tools } = startingToolsConfig();
  const notes = { name: programName, actionClass: "WRITE_HIGH" as const, context: { kind: "mcp" as const, server: { id: "notes", name: "notes", configSha256: fingerprint } } };
  return { tools: { ...tools, allowedTools: [...tools.allowedTools, notes] } };
}
const forNotes = { ownYes: "on", program: "notes" };
async function notesFolder() {
  const dir = folder(withNotes("a".repeat(64)));
  initUsersConfig({ workspace: dir, username: STARTED_IT.userId, password });
  expect(programToSign(dir, programName)).toEqual({ id: "notes", kind: `mcp:notes:${"a".repeat(64)}` });
  expect(ownYesHere(dir, programName)).toBe(false);
  await sign(dir, forNotes);
  expect(ownYesHere(dir, programName)).toBe(true);
  expect(programToSign(dir, programName)).toBeNull();
  return dir;
}

test("a new review of notes needs a new signature even when the tool has the same name", async () => {
  const dir = await notesFolder(), { initToolsConfig } = await import("../src/toolhub/toolhubValidators.js");
  expect((await view(dir)).programs).toEqual([{ id: "notes", on: true, refusal: null }]);
  expect((await press(dir, { ...forNotes, program: "other" })).code).toBe("NOT_POSSIBLE");
  initToolsConfig(dir, withNotes("b".repeat(64)));
  expect(ownYesHere(dir, programName)).toBe(false);
  expect((await view(dir)).programs).toEqual([{ id: "notes", on: false, refusal: null }]);
  await sign(dir, forNotes);
  expect(ownYesHere(dir, programName)).toBe(true);
  expect(loadVerifiedApprovalPolicy(dir).policy!.approvalPolicy.actionClasses.WRITE_HIGH!.ownYesFor).toEqual([`mcp:notes:${"b".repeat(64)}`]);
});

test("when a second approver joins, notes needs two people again on the page and in a chat", async () => {
  const dir = await notesFolder();
  addUser({ workspace: dir, username: "cleo", roles: ["APPROVER"], password });
  expect(ownYesHere(dir, programName)).toBe(false);
  expect((await view(dir)).programs).toEqual([{ id: "notes", on: true, refusal: "Two people work here, so two have to say yes." }]);
  await sign(dir, { ...forNotes, ownYes: "two" });
  expect(programToSign(dir, programName)).toBeNull();
  expect(await press(dir, forNotes)).toMatchObject({ code: "NOT_POSSIBLE", error: "Two people work here, so two have to say yes." });
});

test("an organisation or regulated work ends the own yes for a program", async () => {
  const dir = await notesFolder(), rules = rulesNow(dir), list = withNotes("a".repeat(64)), tool = list.tools.allowedTools.at(-1)!;
  const managed = { ...rules, organisation: { state: "refused" as const, reason: "Organisation rules could not be read." } };
  expect(programYesOn(rules, tool)).toBe(true);
  expect(programYesOn(managed, tool)).toBe(false);
  expect(programYesViews(managed, list)[0]!.refusal).toContain("Your organisation has rules here");
  mkdirSync(join(dir, "amc-control-plans", "regulated-starter"), { recursive: true });
  expect(ownYesHere(dir, programName)).toBe(false);
  expect((await view(dir)).programs[0]!.refusal).toContain("regulated work");
});

test("a tool that says it deletes starts with the careful kind even for a person working alone", () => {
  const dir = folder();
  initUsersConfig({ workspace: dir, username: STARTED_IT.userId, password });
  const starts = startingKind(dir);
  expect(starts({ annotations: null })).toBe("WRITE_LOW");
  expect(starts({ annotations: { destructiveHint: true } })).toBe("WRITE_HIGH");
  addUser({ workspace: dir, username: "cleo", roles: ["APPROVER"], password });
  expect(startingKind(dir)({ annotations: null })).toBe("WRITE_HIGH");
});
