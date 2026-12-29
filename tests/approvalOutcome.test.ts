import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { cliInitiator } from "../src/approvals/approvalEngine.js";
import { decideThroughApprovalsEngine } from "../src/approvals/seam/engineAnswerer.js";
import { nativeMcpToolName } from "../src/mcp/nativeMcpClient.js";
import { createNativeInteractiveApprovals } from "../src/setup/nativeInteractiveApprovals.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { answerAtTerminal } from "./helpers/terminalAnswers.js";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { registerApprovalCliCommands } from "../src/approvals/approvalCliCommands.js";
import { cancelApprovalRequestForIntent, createApprovalForIntent, decideApprovalForIntent, verifyApprovalForExecution } from "../src/approvals/approvalEngine.js";
import { getApprovalInboxItem } from "../src/approvals/approvalInbox.js";
import { afterYesFor } from "../src/approvals/afterYes.js";
import { approvalOutcome, askedByHandPayload } from "../src/approvals/approvalOutcome.js";
import { addUser, createSession, initUsersConfig, setUserRoles } from "../src/auth/authApi.js";
import type { UserRole } from "../src/auth/roles.js";
import { createFreezeIncident } from "../src/drift/freezeEngine.js";
import { defaultActionPolicy, initActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { saveAgentRules } from "../src/governor/agentRulesSave.js";
import { openLedger } from "../src/ledger/ledger.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { startingToolsConfig, withWorkingYes } from "../src/setup/startingRules.js";
import { nativeCsrfTokenForSession, NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE } from "../src/studio/nativeAdmission.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { initToolsConfig, loadVerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import type { ActionClass } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { createHostUser, createWorkspaceRecord, grantMembership, initHostDb, revokeMembershipRole } from "../src/workspaces/hostDb.js";
import { hostWorkspaceDir } from "../src/workspaces/workspacePaths.js";
import { initWorkspace } from "../src/workspace.js";
import { permitAgentActions } from "./helpers/actionPolicyFixtures.js";
import { agentCall, ALREADY_SENT, BREAKS_OFF, OWNER_ONE, OWNER_TWO, sentMessages, switchOn } from "./helpers/agentCall.js";

/** Whoever answers a question reads what the answer does, and afterwards what really happened. */
const dirs: string[] = [];
beforeAll(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", "approval-outcome"); });
afterEach(() => { vi.useRealTimers(); });
afterAll(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
/** A workspace of an earlier version whose owner once ran `amc firewall enable`. */
const oldOne = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-approval-outcome-"))); dirs.push(dir);
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" });
  switchOn(dir, ["test.send"]);
  mkdirSync(join(dir, "workspace", "output"), { recursive: true });
  return dir;
};
/** The rules every new workspace starts with, and a tool that sends messages. */
const newOne = (sensitiveReads = false): string => {
  const dir = oldOne(), policy = withWorkingYes(defaultActionPolicy());
  initActionPolicy(dir, { ...policy, actions: policy.actions.map((rule) => sensitiveReads && rule.actionClass === "READ_ONLY" ? { ...rule, sensitive: true } : rule) });
  initToolsConfig(dir, startingToolsConfig());
  switchOn(dir, ["test.send"]);
  return dir;
};
const owners = (workspace: string, ...names: readonly string[]) => names.map((username, index) => index === 0
  ? initUsersConfig({ workspace, username, password: `approval-outcome-${username}` }).owner
  : addUser({ workspace, username, password: `approval-outcome-${username}`, roles: ["OWNER"] }));
const SWITCH_OFF = "AMC only simulates it, also after a yes, because the rules of this workspace do not let a yes run it. An owner can switch that on.";
const UNCHECKED = ["unknown", "unclear", "AMC could not check its record of this run."];
const WAS_SIMULATED = "AMC only simulated it, because the rules at that time did not let it run.";

describe("through Studio and the terminal", () => {
  const ADMIN = "approval-outcome-admin";
  let dir = "", api: Awaited<ReturnType<typeof startStudioApiServer>>, sessions: ReturnType<typeof createSession>[] = [];
  const open = async (workspace: string): Promise<void> => {
    dir = workspace;
    sessions = owners(workspace, "ana", "ben").map((user) => createSession({ workspace, user }));
    api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: ADMIN });
  };
  const ask = async (method: "GET" | "POST", path: string, person = 0, body?: unknown): Promise<Record<string, unknown>> => {
    const session = sessions[person]!;
    const response = await fetch(api.url + path, { method, headers: { "content-type": "application/json", origin: api.url, cookie: `amc_session=${session.token}`,
      [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE, [NATIVE_CSRF_HEADER]: nativeCsrfTokenForSession(session.payload) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const answer = await response.json() as Record<string, unknown>;
    expect(response.status, JSON.stringify(answer)).toBe(200);
    return answer;
  };
  const said = ({ afterYes, happened, sentence }: Record<string, unknown>) => [afterYes, happened, sentence];
  const yes = async (id: string, person: number) => said(await ask("POST", `/approvals/requests/${id}/decide`, person, { decision: "APPROVE_EXECUTE", reason: "test" }));
  const read = async (id: string) => said(await ask("GET", `/approvals/requests/${id}`));
  afterEach(async () => { await api.close(); });

  it("an older workspace, 22 December: people say yes, nothing happens, and AMC says so before and after", async () => {
    await open(oldOne());
    const heard: unknown[] = [], path = "workspace/output/letter.txt";
    // The old rules bind no change to its yes, so the question carries the chat's stricter kind and asks two people.
    const write = await agentCall({ workspace: dir, tool: "fs.write", args: { path, content: "hello" }, answerWith: async (id) => {
      heard.push(await read(id), await yes(id, 0), await yes(id, 1)); } });
    expect(heard).toEqual([["simulated", "waiting", SWITCH_OFF], ["simulated", "waiting", SWITCH_OFF], ["simulated", "allowed", SWITCH_OFF]]);
    expect(existsSync(join(dir, path))).toBe(false);
    expect(await read(write.requestIds[0]!)).toEqual(["simulated", "simulated", WAS_SIMULATED]);

    heard.length = 0;
    const send = await agentCall({ workspace: dir, tool: "test.send", args: { text: "one" }, answerWith: async (id) => {
      heard.push(await yes(id, 0), await yes(id, 1)); } });
    expect(heard).toEqual([["simulated", "waiting", SWITCH_OFF], ["simulated", "allowed", SWITCH_OFF]]);
    expect(sentMessages(dir)).toEqual([]);
    expect(await read(send.requestIds[0]!)).toEqual(["simulated", "simulated", WAS_SIMULATED]);
  }, 120_000);

  it("a new workspace: after the second yes it runs, and AMC says that it ran", async () => {
    await open(newOne());
    const heard: unknown[] = [];
    const send = await agentCall({ workspace: dir, tool: "test.send", args: { text: "one" }, answerWith: async (id) => {
      heard.push(await read(id), await yes(id, 0), await yes(id, 1)); } });
    expect(heard).toEqual([["runs", "waiting", "It runs when two people say yes."], ["runs", "waiting", "It runs when the second person says yes."],
      ["runs", "allowed", "It can run now. The yes counts for 15 more minutes."]]);
    expect(sentMessages(dir)).toEqual(["one"]);
    expect(await read(send.requestIds[0]!)).toEqual(["runs", "ran", "It ran."]);
    // A list reads many questions at once, so the read that writes nothing does not carry it.
    expect(await ask("GET", `/approvals/requests/${send.requestIds[0]}/view`)).not.toHaveProperty("sentence");
  }, 120_000);

  it("a no, on both routes and in the terminal", async () => {
    await open(newOne());
    const no = [null, "ended", "It does not run, because a person said no."];
    const question = () => createApprovalForIntent({ workspace: dir, agentId: "default", intentId: `apr_${randomUUID()}`, toolName: "fs.write", actionClass: "WRITE_LOW",
      requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "medium", intentPayload: { any: "call" } }).request.approvalRequestId;
    expect(said(await ask("POST", `/approvals/${question()}/deny`, 0, { reason: "not now" }))).toEqual(no);
    expect(said(await ask("POST", `/approvals/requests/${question()}/decide`, 0, { decision: "DENY", reason: "not now" }))).toEqual(no);
    expect(said(await ask("POST", `/approvals/${question()}/approve`, 0, { decision: "APPROVE_SIMULATE", reason: "look first" })))
      .toEqual(["runs", "waiting", "A yes to a dry run does not count. It runs when one person says yes."]);

    const id = question(), printed: string[] = [], cwd = process.cwd(), log = vi.spyOn(console, "log").mockImplementation((line: string) => { printed.push(line); });
    const out = vi.spyOn(process.stdout, "write").mockImplementation((text) => { printed.push(...String(text).split("\n")); return true; });
    const amc = (...words: string[]) => { const program = new Command(); registerApprovalCliCommands(program); return program.parseAsync(["node", "amc", "approvals", ...words]); };
    try {
      process.chdir(dir);
      await amc("show", "--agent", "default", id);
      expect(JSON.parse(printed.join("\n"))).toMatchObject({ status: "PENDING", afterYes: "runs", happened: "waiting", sentence: "It runs when one person says yes." });
      await amc("deny", "--agent", "default", id, "--reason", "not now", "--username", "ana", "--roles", "OWNER");
    } finally { process.chdir(cwd); log.mockRestore(); out.mockRestore(); }
    expect(printed).toContain(no[2]);
  }, 120_000);

  it("a no on the page ends a question for two people after the first yes", async () => {
    await open(newOne());
    const { request } = createApprovalForIntent({ workspace: dir, agentId: "default", intentId: `apr_${randomUUID()}`, toolName: "test.send", actionClass: "WRITE_HIGH",
      requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high", intentPayload: { text: "the letter" } });
    const id = request.approvalRequestId;
    expect(request.requiredApprovals).toBe(2);
    vote(dir, id, sessions[1]!.payload.userId);
    expect((await read(id))[1]).toBe("waiting");
    const refused = said(await ask("POST", "/approvals/requests/" + id + "/decide", 0, { decision: "DENY", reason: "not now" }));
    expect(refused).toEqual([null, "ended", "It does not run, because a person said no."]);
    expect(await read(id)).toEqual(refused);
  });
});

interface Asking { readonly kind?: ActionClass; readonly id?: string; readonly mode?: "EXECUTE" | "SIMULATE"; readonly tool?: string; readonly payload?: Record<string, unknown>; readonly people?: number; readonly initiator?: string }
const ask = (workspace: string, { kind = "WRITE_LOW", id = `apr_${randomUUID()}`, mode = "EXECUTE", tool = kind === "WRITE_LOW" ? "fs.write" : "test.send", payload = { any: "call" }, people, initiator }: Asking = {}): string =>
  createApprovalForIntent({ workspace, agentId: "default", intentId: id, toolName: tool, actionClass: kind, requestedMode: "EXECUTE", effectiveMode: mode, riskTier: "medium", intentPayload: payload,
    ...(people === undefined ? {} : { quorumFloor: { requiredApprovals: people } }), ...(initiator === undefined ? {} : { initiator }) }).request.approvalRequestId;
const vote = (workspace: string, approvalId: string, userId: string, { mode = "EXECUTE", roles = ["OWNER"], decision = "APPROVED" }: { mode?: "EXECUTE" | "SIMULATE"; roles?: UserRole[]; decision?: "APPROVED" | "DENIED" } = {}): void => {
  decideApprovalForIntent({ workspace, agentId: "default", approvalId, decision, mode, reason: "test", userId, username: userId, userRoles: roles, reviewerAuthentication: "authenticated" });
};
const outcome = (workspace: string, approvalRequestId: string) => {
  const found = approvalOutcome(workspace, getApprovalInboxItem({ workspace, agentId: "default", approvalRequestId }));
  return found === null ? null : [found.afterYes, found.happened, found.sentence];
};

describe("a question that waits", () => {
  it("the list and detail agree in both modes while work is stopped", () => {
    const dir = newOne();
    createFreezeIncident({ workspace: dir, agentId: "default", ruleId: "test-stop", previousRunId: "first", currentRunId: "second",
      deltas: { overallDrop: 1, integrityDrop: 0, correlationDrop: 0, maxLayerDrop: 0 }, actionClasses: ["WRITE_LOW"], reason: "test" });
    const forecast = afterYesFor(dir);
    for (const prefix of ["apr_", "hook-", "intent_"]) {
      for (const mode of ["SIMULATE", "EXECUTE"] as const) {
        const approvalRequestId = ask(dir, { id: prefix + randomUUID(), mode });
        const item = getApprovalInboxItem({ workspace: dir, agentId: "default", approvalRequestId });
        const expected = prefix === "intent_" && mode === "SIMULATE" ? "simulated" : "refused";
        expect(forecast(item.request), prefix + mode).toBe(expected);
        expect(approvalOutcome(dir, item)?.afterYes, prefix + mode).toBe(expected);
      }
    }
  });

  it("a local reviewer must still have an allowed role when the tool runs", () => {
    const workspace = newOne(), agentId = "default", intentId = "apr_" + randomUUID();
    owners(workspace, "ana");
    const reviewer = addUser({ workspace, username: "reviewer", password: randomUUID(), roles: ["APPROVER"] });
    const approvalId = ask(workspace, { id: intentId });
    decideApprovalForIntent({ workspace, agentId, approvalId, decision: "APPROVED", mode: "EXECUTE", reason: "test",
      userId: reviewer.userId, username: reviewer.username, userRoles: reviewer.roles, reviewerAuthentication: "authenticated" });
    const verify = () => verifyApprovalForExecution({ workspace, approvalId, expectedAgentId: agentId,
      expectedIntentId: intentId, expectedToolName: "fs.write", expectedActionClass: "WRITE_LOW" });
    expect(verify().ok).toBe(true);
    setUserRoles({ workspace, username: reviewer.username, roles: ["VIEWER"] });
    expect(verify()).toMatchObject({ ok: false, status: "PENDING", quorum: { received: 0 } });
    expect(outcome(workspace, approvalId)?.[1]).toBe("waiting");
  });

  it("a hosted vote follows the workspace membership even after the browser closes", () => {
    const hostDir = realpathSync(mkdtempSync(join(tmpdir(), "amc-approval-host-"))), workspaceId = "team";
    dirs.push(hostDir);
    initHostDb(hostDir);
    createWorkspaceRecord({ hostDir, workspaceId, name: "Team" });
    const workspace = hostWorkspaceDir(hostDir, workspaceId);
    mkdirSync(workspace, { recursive: true });
    initWorkspace({ workspacePath: workspace, startingRules: true });
    const user = createHostUser({ hostDir, username: "reviewer", password: randomUUID() });
    const grant = { hostDir, workspaceId, username: user.username, role: "OWNER" } as const;
    grantMembership(grant);
    const intentId = "apr_" + randomUUID(), approvalId = ask(workspace, { id: intentId });
    decideApprovalForIntent({ workspace, agentId: "default", approvalId, decision: "APPROVED", mode: "EXECUTE", reason: "test",
      userId: user.userId, username: user.username, userRoles: ["OWNER"], reviewerAuthentication: "authenticated" });
    const verify = () => verifyApprovalForExecution({ workspace, approvalId, expectedAgentId: "default",
      expectedIntentId: intentId, expectedToolName: "fs.write", expectedActionClass: "WRITE_LOW" });
    expect(verify().ok).toBe(true);
    revokeMembershipRole(grant);
    expect(verify()).toMatchObject({ ok: false, status: "PENDING", quorum: { received: 0 } });
  });

  it("counts who is still needed", () => {
    const dir = newOne();
    owners(dir, "ana", "ben", "carla");
    const three = ask(dir, { kind: "WRITE_HIGH", people: 3 });
    expect(outcome(dir, three)).toEqual(["runs", "waiting", "It runs when 3 people say yes."]);
    vote(dir, three, "ana");
    expect(outcome(dir, three)).toEqual(["runs", "waiting", "It runs when 2 more people say yes."]);
    vote(dir, three, "ben");
    expect(outcome(dir, three)).toEqual(["runs", "waiting", "It runs when one more person says yes."]);
    vote(dir, three, "carla");
    expect(outcome(dir, three)).toEqual(["runs", "allowed", "It can run now. The yes counts for 15 more minutes."]);
  });

  it("says when too few people here can answer it, and what to do", () => {
    const dir = newOne(), few = "It runs when two people say yes. Too few people here may say yes, so it cannot run yet. Invite someone.";
    const [ana] = owners(dir, "ana");
    const byAna = ask(dir, { kind: "WRITE_HIGH", initiator: `LOCAL_USER:${ana!.userId}` });
    expect(outcome(dir, byAna)).toEqual(["runs", "waiting", few]);
    addUser({ workspace: dir, username: "ben", password: "approval-outcome-ben", roles: ["APPROVER"] });
    addUser({ workspace: dir, username: "vera", password: "approval-outcome-vera", roles: ["VIEWER"] });
    expect(outcome(dir, byAna)).toEqual(["runs", "waiting", few]);
    expect(outcome(dir, ask(dir, { kind: "WRITE_HIGH" }))).toEqual(["runs", "waiting", "It runs when two people say yes."]);
    // A change asks one person, and the owner at the terminal of this computer is enough.
    expect(outcome(dir, ask(dir, { initiator: `LOCAL_USER:${ana!.userId}` }))).toEqual(["runs", "waiting", "It runs when one person says yes."]);
    addUser({ workspace: dir, username: "carla", password: "approval-outcome-carla", roles: ["OWNER"] });
    expect(outcome(dir, byAna)).toEqual(["runs", "waiting", "It runs when two people say yes."]);
  });

  it("says that a yes did not count", () => {
    const dir = newOne(), one = ask(dir);
    vote(dir, one, "ana", { mode: "SIMULATE" });
    expect(outcome(dir, one)).toEqual(["runs", "waiting", "A yes to a dry run does not count. It runs when one person says yes."]);
    vote(dir, one, "audrey", { roles: ["AUDITOR"] });
    expect(outcome(dir, one)).toEqual(["runs", "waiting", "The last yes does not count under the rules of this question. It runs when one person says yes."]);
    vote(dir, one, "ben");
    expect(outcome(dir, one)).toEqual(["runs", "allowed", "It can run now. The yes counts for 60 more minutes."]);
  });

  it("says why it cannot run: the rules, no firewall, rules that changed since", () => {
    const dir = newOne(), first = ask(dir), second = ask(dir);
    vote(dir, second, "ana");
    expect(outcome(dir, ask(dir, { kind: "DEPLOY", tool: "deploy" }))).toEqual(["simulated", "waiting", "AMC only simulates it, also after a yes. A yes never runs this kind of action here. No tool of this kind is switched on here."]);
    const changed = "It does not run any more, because the rules changed after it was asked. The agent has to ask again.";
    const { config } = loadVerifiedToolsConfigSnapshot(dir);
    initToolsConfig(dir, { tools: { ...config!.tools, allowedTools: config!.tools.allowedTools.filter((tool) => tool.name !== "ls") } });
    expect(outcome(dir, first)).toEqual(["refused", "ended", changed]);
    expect(outcome(dir, second)).toEqual(["refused", "ended", changed]);
    writeFileSync(join(dir, ".amc", "action-policy.yaml"), "changed: by hand\n");
    expect(outcome(dir, first)).toEqual(["refused", "ended", "It does not run, because AMC could not check the rules. An owner has to look at them."]);
  });

  it("an owner writes stricter rules for this agent while the question waits", async () => {
    const dir = newOne(), { config } = loadVerifiedToolsConfigSnapshot(dir);
    initToolsConfig(dir, { tools: { ...config!.tools, allowedTools: [...config!.tools.allowedTools, { name: "git.status", actionClass: "READ_ONLY", requireExecTicket: false }] } });
    mkdirSync(join(dir, "letters"));
    const write = ask(dir), status = ask(dir, { kind: "READ_ONLY", tool: "git.status", people: 1 }), save = (wish: Partial<Parameters<typeof saveAgentRules>[0]["wish"]>, expected: string | null): Promise<string> =>
      saveAgentRules({ workspace: dir, ownerId: "owner-1", checkOwner: () => undefined, expected, wish: { agentId: "default", actions: {}, dailyLimits: {}, folder: null, ...wish } });
    expect([write, status].map((id) => outcome(dir, id)?.[2])).toEqual(["It runs when one person says yes.", "It runs when one person says yes."]);
    const digest = await save({ folder: "letters" }, null);
    // AMC does not know from a question alone which file the call names, so it says what holds for it.
    expect(outcome(dir, write)).toEqual(["runs", "waiting", "It runs when one person says yes. Only files in the folder letters."]);
    expect(outcome(dir, status)).toEqual(["refused", "waiting", "It does not run. This agent may only use files in the folder letters. AMC cannot hold git.status to it."]);
    vote(dir, write, "ana");
    expect(outcome(dir, write)).toEqual(["runs", "allowed", "It can run now. The yes counts for 60 more minutes. Only files in the folder letters."]);
    await save({ actions: { WRITE_LOW: "NEVER" } }, digest);
    expect(outcome(dir, write)).toEqual(["refused", "allowed", "It does not run. The rules of this agent say never."]);
  });

  it("closed without a run: taken back, too late, too few", () => {
    const dir = newOne(), late = ask(dir), half = ask(dir, { kind: "WRITE_HIGH" }), full = ask(dir), back = ask(dir);
    vote(dir, half, "ana");
    vote(dir, full, "ana");
    cancelApprovalRequestForIntent({ workspace: dir, agentId: "default", approvalId: back });
    expect(outcome(dir, back)).toEqual([null, "ended", "It did not run. The question was taken back."]);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * 3_600_000 });
    expect(outcome(dir, late)).toEqual([null, "ended", "It did not run. Nobody answered in time."]);
    expect(outcome(dir, half)).toEqual([null, "ended", "It did not run. Too few people said yes in time."]);
    expect(outcome(dir, full)).toEqual([null, "unclear", "The yes is too old now. AMC has no record that a call used it."]);
  });

  it("names the way the call came: ToolHub, another program, or no call at all", () => {
    const dir = newOne(), tool = ask(dir, { id: "intent_1", mode: "SIMULATE" }), runs = ask(dir, { id: "intent_2" }), hook = ask(dir, { id: "hook-1" });
    expect(outcome(dir, tool)).toEqual(["simulated", "waiting", "AMC only simulates it, also after a yes, because it came through ToolHub."]);
    expect(outcome(dir, runs)).toEqual(["next_step", "waiting", "It runs when one person says yes and the agent sends it again."]);
    expect(outcome(dir, hook)).toEqual(["next_step", "waiting", "When one person says yes, AMC lets this call through once. The other program has to send it again."]);
    for (const id of [tool, runs, hook]) vote(dir, id, "ana");
    expect(outcome(dir, tool)).toEqual(["simulated", "allowed", "AMC only simulates it, also after a yes, because it came through ToolHub."]);
    expect(outcome(dir, runs)).toEqual(["next_step", "allowed", "AMC allows it once. It runs when the agent sends it again."]);
    expect(outcome(dir, hook)).toEqual(["next_step", "allowed", "AMC lets it through once, when the other program sends it again."]);
    // Work that is stopped is stopped on every path.
    createFreezeIncident({ workspace: dir, agentId: "default", ruleId: "approval-outcome", previousRunId: "a", currentRunId: "b",
      deltas: { overallDrop: 1, integrityDrop: 0, correlationDrop: 0, maxLayerDrop: 1 }, actionClasses: ["WRITE_LOW"], reason: "test" });
    for (const id of [ask(dir), runs, hook]) expect(outcome(dir, id)?.[2]).toBe("It does not run now, because work is stopped.");
    // `amc approvals ask` and every question that is not about a call: a yes runs nothing, so there is nothing to say here.
    expect(outcome(dir, ask(dir, { tool: "deploy", kind: "DEPLOY", payload: askedByHandPayload("deploy", "DEPLOY") }))).toBeNull();
    expect(outcome(dir, ask(dir, { id: "resolve:exec_1" }))).toBeNull();
  });
});

describe("what became of the call", () => {
  const send = (dir: string, text: string, more: Partial<Parameters<typeof agentCall>[0]> = {}) =>
    agentCall({ workspace: dir, tool: "test.send", args: { text }, voters: [OWNER_ONE, OWNER_TWO], ...more }).then(({ requestIds }) => requestIds[0]!);
  const change = (dir: string, sql: string, ...values: string[]): void => {
    const ledger = openLedger(dir);
    try {
      for (const { name } of ledger.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]) ledger.db.exec(`DROP TRIGGER "${name}"`);
      expect(ledger.db.prepare(sql).run(...values).changes).toBeGreaterThan(0);
    } finally { ledger.close(); }
  };

  it("it changed nothing, or nobody can say", async () => {
    const dir = newOne();
    expect(outcome(dir, await send(dir, ALREADY_SENT))).toEqual(["runs", "ran", "It ran, and it changed nothing."]);
    expect(outcome(dir, await send(dir, BREAKS_OFF))).toEqual(["unknown", "unclear", "AMC does not know whether it took effect. Look at the place it should have changed."]);
  }, 60_000);

  it("AMC stopped it between the yes and the run", async () => {
    const dir = newOne();
    const id = await send(dir, "one", { answerWith: async (id) => {
      vote(dir, id, "ana"); vote(dir, id, "ben");
      writeFileSync(join(dir, ".amc", "budgets.yaml"), "changed: by hand\n");
    } });
    expect(sentMessages(dir)).toEqual([]);
    expect(outcome(dir, id)).toEqual(["refused", "ended", "It did not run. AMC refused it at the last check."]);
  }, 60_000);

  it("a read that a person allowed", async () => {
    const dir = newOne(true);
    writeFileSync(join(dir, "workspace", "note.txt"), "in the note");
    const { requestIds, content } = await agentCall({ workspace: dir, tool: "fs.read", args: { path: "workspace/note.txt" }, voters: [OWNER_ONE], approvalMode: "untrusted" });
    expect(content).toContain("in the note");
    expect(outcome(dir, requestIds[0]!)).toEqual(["runs", "ran", "It ran."]);
  }, 60_000);

  it("a change that the rules run anyway uses no yes up: the signed rows of the agent's session say how it ended", async () => {
    const dir = oldOne(), path = "workspace/output/letter.txt";
    permitAgentActions(dir, "default");
    const { requestIds, content } = await agentCall({ workspace: dir, tool: "fs.write", args: { path, content: "hello" }, voters: [OWNER_ONE, OWNER_TWO] });
    expect(existsSync(join(dir, path)), content).toBe(true);
    expect(outcome(dir, requestIds[0]!)).toEqual(["runs", "ran", "It ran."]);
    change(dir, `UPDATE evidence_events SET meta_json = replace(meta_json, '"EXECUTE"', '"SIMULATE"') WHERE meta_json LIKE '%"TOOL_CALL_ALLOWED"%'`);
    expect(outcome(dir, requestIds[0]!)).toEqual(UNCHECKED);
  }, 60_000);

  it("never says that it ran on a record somebody changed", async () => {
    const dir = oldOne(), id = await send(dir, "one");
    expect(outcome(dir, id)).toEqual(["simulated", "simulated", WAS_SIMULATED]);
    const ledger = openLedger(dir, { readonly: true }), row = ledger.getAllEvents().find(({ meta_json }) => meta_json.includes('"AUTHORIZATION_RECORD"'))!;
    ledger.close();
    const payload = readEventPayload(dir, row), forged = payload.status === "ok" ? payload.bytes.toString("utf8").replace('"mode":"SIMULATE"', '"mode":"EXECUTE"') : "";
    expect(forged).toContain('"mode":"EXECUTE"');
    change(dir, "UPDATE evidence_events SET payload_path = NULL, canonical_payload_path = NULL, payload_inline = ?, payload_sha256 = ? WHERE id = ?", forged, sha256Hex(forged), row.id);
    expect(outcome(dir, id)).toEqual(UNCHECKED);

    const other = newOne(), second = await send(other, "two");
    expect(outcome(other, second)).toEqual(["runs", "ran", "It ran."]);
    change(other, "UPDATE action_executions SET last_receipt_digest = ?", "0".repeat(64));
    expect(outcome(other, second)).toEqual(UNCHECKED);
  }, 90_000);
});

it("at the terminal an owner can refuse a step that asks two people or sign for the program and answer a fresh question", async () => {
  clearAgentMarkersForTest();
  answerAtTerminal([]);
  const workspace = newOne(), agentId = "default", toolName = nativeMcpToolName("notes", "write"), { tools } = startingToolsConfig();
  initToolsConfig(workspace, { tools: { ...tools, allowedTools: [...tools.allowedTools, { name: toolName, actionClass: "WRITE_HIGH",
    context: { kind: "mcp", server: { id: "notes", name: "notes", configSha256: "a".repeat(64) } } }] } });
  const call = { toolName, arguments: { text: "tomorrow" } };
  const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill: vi.fn(), spawnargs: [] }) as unknown as ChildProcess;
  const logs: string[] = [], answers = ["?", "n", "o", "y", "n"], raised: number[] = [];
  const helper = createNativeInteractiveApprovals({ child, workspace, entry: "unused-cli.js", question: async () => "leave it",
    answer: async () => answers.shift() ?? null, log: line => logs.push(line), error: error => logs.push(error) });
  const next = async () => {
    const approvalId = `apr_${randomUUID()}`, before = logs.length;
    return decideThroughApprovalsEngine({ workspace, agentId, approvalId, initiator: cliInitiator(), ask: {
      toolCallId: "call-notes", toolName, actionClass: "WRITE_HIGH", riskTier: "high", question: "Write a note?", intentPayload: call },
      runtime: { now: Date.now, sleep: async () => {
        await vi.waitFor(() => expect(logs.slice(before).join("\n")).toMatch(/Refused\. Recorded|AMC asks about the step again/), { timeout: 5_000 });
      } },
      onRaised: approvalRequestId => {
        raised.push(getApprovalInboxItem({ workspace, agentId, approvalRequestId }).request.requiredApprovals);
        child.emit("message", { type: "amc/native-approval-raised", v: 1, agentId, approvalId, approvalRequestId, call });
      } });
  };
  try {
    expect(await next()).toMatchObject({ answer: "deny", said: "leave it" });
    expect(logs.join("\n")).toContain("With o you sign that your own yes is enough for the tools of notes");
    const change = await next();
    expect(change).toMatchObject({ answer: "unavailable", listChanged: true });
    const again = await next();
    expect(again).toMatchObject({ answer: "deny", said: "leave it" });
    expect(again.approvalRequestId).not.toBe(change.approvalRequestId);
    expect(raised).toEqual([2, 2, 1]);
  } finally { await helper.close(); vi.restoreAllMocks(); }
});
