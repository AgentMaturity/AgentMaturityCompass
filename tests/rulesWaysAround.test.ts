import { liveNativeFailureGuidance } from "../src/agent/nativeFailureGuidance.js";
import { turnFailureWords } from "../src/studio/nativeResidency.js";
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { clearPiDigestCache } from "../src/adapters/pi/piInstall.js";
import { agentToolset } from "../src/agent/agentToolset.js";
import { defaultActionPolicy, initActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { openLedger } from "../src/ledger/ledger.js";
import { withWorkingYes } from "../src/setup/startingRules.js";
import { initWorkspace } from "../src/workspace.js";
import { agentCall, OWNER_ONE, OWNER_TWO, sentMessages, switchOn, type Voter } from "./helpers/agentCall.js";
import { prepared, save, WAYS, YES, type Tried } from "./helpers/agentWays.js";
import { agentId } from "./helpers/claudeCodeHookFixtures.js";
import { controlledWorkspace, removeFixtureWorkspaces } from "./helpers/piHookFixtures.js";

/** Somebody tries to get around the rules: by touching files after they were signed, or by a yes that belongs to something else. */
afterEach(() => { removeFixtureWorkspaces(); clearPiDigestCache(); });

/** Takes files out of `.amc`, as somebody would who wants AMC to forget what an owner signed. */
const moveAway = (dir: string, which: (name: string) => boolean): void => {
  const amc = join(dir, ".amc"), away = join(dir, "moved-away");
  mkdirSync(away, { recursive: true });
  for (const name of readdirSync(amc).filter(which)) renameSync(join(amc, name), join(away, name));
};
const records = (name: string): boolean => name.startsWith("evidence.sqlite");
/** Some ways stop with an error of their own before AMC judges the call. */
const happens = (tried: Promise<Tried>): Promise<boolean> => tried.then((one) => one.happened, () => false);

describe.each(Object.entries(WAYS))("%s", (_name, way) => {
  const make = (): string => prepared(way.workspace());

  it("the signed records are gone, with or without the rules of the agent: nothing runs under the wider rules", async () => {
    const dir = make(), never = { actions: { READ_ONLY: "NEVER" } } as const;
    await save(dir, never, null);
    moveAway(dir, records);
    expect(await happens(way.read(dir, "one.txt", YES)), "the records").toBe(false);
    moveAway(dir, (name) => name === "agent-rules");
    expect(await happens(way.read(dir, "one.txt", YES)), "the records and the rules").toBe(false);
  }, 120_000);

  it.each(["tools.yaml", "action-policy.yaml"])("somebody changes %s after it was signed", async (file) => {
    const dir = make();
    expect(await way.read(dir, "one.txt")).toMatchObject({ happened: true });
    appendFileSync(join(dir, ".amc", file), "# changed\n");
    expect((await way.read(dir, "one.txt", YES)).happened).toBe(false);
  }, 120_000);

  if (way.asksPeople) it("a yes does not outlast the rules it was given under", async () => {
    const dir = make(), first = await save(dir, { actions: { READ_ONLY: "ASK_FIRST" } }, null);
    expect(await way.read(dir, "one.txt", YES)).toMatchObject({ happened: true, asked: 1 });
    expect(await way.read(dir, "two.txt", { yes: true, between: async () => { await save(dir, { actions: { READ_ONLY: "NEVER" } }, first); } }), "never, before the call used the yes")
      .toMatchObject({ happened: false, asked: 1 });
    expect(await way.write(dir, "note.txt", { yes: true, between: () => { appendFileSync(join(dir, ".amc", "tools.yaml"), "# changed\n"); } }), "the tool list changed before the call used the yes")
      .toMatchObject({ happened: false });
    expect(existsSync(join(dir, "workspace", "output", "note.txt"))).toBe(false);
  }, 180_000);
});

it("the records are gone while a program uses AMC's tools without a chat: the agent's own rules still stop it, with or without their file", async () => {
  const dir = realpathSync(controlledWorkspace(agentId));
  initWorkspace({ workspacePath: dir, startingRules: true });
  prepared(dir);
  const ledger = openLedger(dir);
  try { ledger.startSession({ sessionId: "no-chat", runtime: "amc", binaryPath: "test", binarySha256: "0".repeat(64) }); } finally { ledger.close(); }
  const toolset = agentToolset({ workspace: dir, agentId, sessionId: "no-chat" });
  const read = () => toolset.pipeline.execute({ name: "fs.read", agentId, arguments: { path: "workspace/one.txt" }, requestedMode: "EXECUTE" });
  try {
    expect(await read(), "without rules of its own").toMatchObject({ ok: true, denied: null });
    await save(dir, { actions: { READ_ONLY: "NEVER" } }, null);
    moveAway(dir, (name) => records(name) || name === "agent-rules");
    expect(await read()).toMatchObject({ ok: false, denied: { guardLabel: "agent-rules",
      reason: "Nothing runs for this agent. AMC cannot check the rules of this agent. Its store is missing. Run amc verify all to see what is wrong." } });
  } finally { await toolset.close(); }
}, 120_000);

const built = (path: string): string => JSON.stringify(pathToFileURL(resolve("dist", path)).href);
/** Runs code in a process of its own, as after a new start of AMC. */
const newProcess = async (code: string, input: object): Promise<string> =>
  (await promisify(execFile)(process.execPath, ["--input-type=module", "-e", `const input = JSON.parse(process.argv[1]);\n${code}`, JSON.stringify(input)])).stdout;

it("chat and task refusals give a person the recovery command", () => {
  const code = "AMC_AGENT_RULES_REFUSED";
  for (const message of [liveNativeFailureGuidance({ code }).nextAction, turnFailureWords({ kind: "hook", code, revision: 1 })]) {
    expect(message).toContain('amc session accept-head --reason "<why>" yourself in a terminal');
  }
});

it("the records and the rules are gone and AMC starts anew: the new store does not bring back the wider rules", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-ways-around-")));
  try {
    initWorkspace({ workspacePath: dir, startingRules: true });
    prepared(dir);
    const READ = `const { openLedger } = await import(${built("ledger/ledger.js")}), { agentToolset } = await import(${built("agent/agentToolset.js")});
      const { workspace, agentId, sessionId } = input, ledger = openLedger(workspace);
      try { ledger.startSession({ sessionId, runtime: "amc", binaryPath: "test", binarySha256: "0".repeat(64) }); } finally { ledger.close(); }
      const toolset = agentToolset({ workspace, agentId, sessionId });
      try { process.stdout.write(JSON.stringify(await toolset.pipeline.execute({ name: "fs.read", agentId, arguments: { path: "workspace/one.txt" }, requestedMode: "EXECUTE" }))); }
      finally { await toolset.close(); }`;
    const read = (sessionId: string) => newProcess(READ, { workspace: dir, agentId, sessionId });
    expect(await read("before"), "the wider rules let it run").toContain("the content of one.txt");
    await save(dir, { actions: { READ_ONLY: "NEVER" } }, null);
    moveAway(dir, (name) => records(name) || name === "agent-rules");
    for (const time of ["first", "second"]) {
      const answer = await read(time);
      expect(answer, time).not.toContain("the content of one.txt");
      expect(answer, time).toContain("amc session accept-head --reason");
      expect(answer, time).toContain("AMC cannot check the rules of this agent. Its store is not complete.");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 120_000);

describe("a message that two people have to allow", () => {
  /** Each vote comes from a process of its own, and both wait for the same moment. */
  const VOTE = `const { workspace, approvalId, userId, userRoles, at } = JSON.parse(process.argv[1]);
    const { decideApprovalForIntent } = await import(${built("approvals/approvalEngine.js")});
    while (Date.now() < at) {}
    try { process.stdout.write(decideApprovalForIntent({ workspace, agentId: "default", approvalId, decision: "APPROVED", mode: "EXECUTE", reason: "test answer",
      userId, username: userId, userRoles, reviewerAuthentication: "authenticated" }).approval.status); } catch { process.stdout.write("REFUSED"); }`;
  const atOnce = (workspace: string, people: readonly Voter[], heard: string[]) => async (approvalId: string): Promise<void> => {
    const at = Date.now() + 2_500;
    const votes = people.map(({ userId, roles }) => promisify(execFile)(process.execPath, ["--input-type=module", "-e", VOTE, JSON.stringify({ workspace, approvalId, userId, userRoles: roles, at })]));
    heard.push(...(await Promise.all(votes)).map(({ stdout }) => stdout).sort());
  };
  const sending = (): string => {
    const dir = realpathSync(controlledWorkspace("default"));
    initWorkspace({ workspacePath: dir, startingRules: true });
    initActionPolicy(dir, withWorkingYes(defaultActionPolicy()));
    switchOn(dir, ["test.send"]);
    return dir;
  };

  it("two people say yes in the same moment: both votes count, and it is sent once", async () => {
    const dir = sending(), heard: string[] = [];
    expect(await agentCall({ workspace: dir, tool: "test.send", args: { text: "hello" }, answerWith: atOnce(dir, [OWNER_ONE, OWNER_TWO], heard) })).toMatchObject({ outcome: "OK" });
    expect(heard).toContain("QUORUM_MET");
    expect(sentMessages(dir)).toEqual(["hello"]);
  }, 180_000);

  it("one person says yes twice in the same moment: that is one yes, and nothing is sent", async () => {
    const dir = sending(), heard: string[] = [];
    await agentCall({ workspace: dir, tool: "test.send", args: { text: "hello" }, answerWith: atOnce(dir, [OWNER_ONE, OWNER_ONE], heard) });
    expect(heard).toContain("PENDING");
    expect(heard).not.toContain("QUORUM_MET");
    expect(sentMessages(dir)).toEqual([]);
  }, 180_000);
});
