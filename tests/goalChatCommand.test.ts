/** `/goal` of the terminal chat, in front of the real `agent-loop run`. Only the person and the way to the program are made up. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as personCommand from "../src/sandbox/personCommand.js";
import * as rulesCli from "../src/rules/rulesCli.js";
import { trustWorkspace, workspaceTrustVerdict } from "../src/security/workspaceTrust.js";
import * as managed from "../src/managed/managedFloor.js";
import * as gate from "../src/sandbox/nativeShellGate.js";
import { goalNeeds, letGoalsRun, proposedCheck } from "../src/rules/goalNeeds.js";
import { startingToolsConfig, withWorkingYes } from "../src/setup/startingRules.js";
import { defaultActionPolicy, initActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { everything } from "./helpers/aiRules.js";
import { goalCheckPlan } from "../src/autonomy/goalChecks.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { registerAgentCommands, type AgentLoopCliIo } from "../src/cli-agent-commands.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { goal, lastGoal } from "../src/setup/chat-commands/goal.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
import { initToolsConfig, loadToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { initWorkspace } from "../src/workspace.js";
import { permitAgentActions } from "./helpers/actionPolicyFixtures.js";
import { textStep, toolStepMulti } from "./helpers/agentLoopHarness.js";
import { ask, chat, cleanUp, folder, helpers, rows } from "./helpers/chatWithHelpers.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

let workspace = "", home = "";
const cwd = process.cwd();
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "a-passphrase-of-this-test");
  [workspace, home] = ["amc-goal-", "amc-goal-home-"].map(name => realpathSync(mkdtempSync(join(tmpdir(), name)))) as [string, string];
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  trustFolderForTest(workspace);
  permitAgentActions(workspace, "default");
  initBudgets(workspace, "default");
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  sign("true");
  mkdirSync(join(workspace, "notes"));
  for (const name of ["notes/a.txt", "README.md", "notes.md", "other.md"]) writeFileSync(join(workspace, name), name);
});
afterEach(() => { process.chdir(cwd); vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const folder of [workspace, home]) rmSync(folder, { recursive: true, force: true }); });

/** The signed tools of the folder: the check that decides, and whether a run may use helpers. */
function sign(command: string | null, helpers = true, commands = true): void {
  const config = loadToolsConfig(workspace), { afterEdits: _, ...tools } = config.tools, others = tools.allowedTools.filter(({ name }) => !["delegate", "bash"].includes(name)).concat(commands ? { name: "bash", actionClass: "WRITE_HIGH" } : []);
  initToolsConfig(workspace, { ...config, tools: { ...tools, allowedTools: helpers ? [...others, { name: "delegate", actionClass: "READ_ONLY" }] : others,
    ...(command === null ? {} : { afterEdits: { checks: [{ id: "tests", title: "All tests", command, timeoutMs: 20_000 }] } }) } });
}

const planning = (on: boolean) => ({ plan: { on, refusal: null }, asking: { mode: "default" }, openVault: () => undefined }) as ChatCommandView["own"];
interface Typed { readonly said: string; readonly asked: string[]; readonly runs: { readonly flags: readonly string[]; readonly prompt: string }[] }
async function type(words: string, answers: (string | null)[] = [], view: Partial<ChatCommandView> = {}, during?: () => void): Promise<Typed> {
  const said: string[] = [], asked: string[] = [], runs: Typed["runs"][number][] = [];
  const hear = (line: string) => { said.push(line); };
  await goal.run(words, { workspace, agentId: "default", provider: "stub", model: null, tools: "workspace", sessionId: null, copyWaits: false, summary: null, own: planning(false), switches: () => [],
    say: hear, log: hear, error: hear, checks: () => goalCheckPlan({ workspace }), amc: () => Promise.reject(new Error("not used")),
    question: prompt => { asked.push(prompt); return Promise.resolve(answers.shift() ?? null); },
    run: async (flags, prompt) => {
      runs.push({ flags, prompt });
      process.chdir(workspace);
      const out: string[] = [], io: AgentLoopCliIo = { log: line => { out.push(String(line)); }, error: line => { hear(String(line)); if (String(line).includes("Round 2")) during?.(); }, fail: () => undefined, exit: () => undefined };
      const program = new Command().exitOverride();
      registerAgentCommands(program, io);
      try { await program.parseAsync(["agent-loop", "run", prompt, "--provider", "stub", "--credentials-home", home, "--tools", "workspace", "--json", ...flags], { from: "user" }); } finally { process.chdir(cwd); }
      return { stdout: out.at(-1) ?? "" };
    }, ...view } as ChatCommandView);
  return { said: said.join("\n"), asked, runs };
}

test("rounds go on until the signed check passes, and /goal shows it from the record", async () => {
  sign("test -f ready.txt");
  const { said, asked, runs } = await type("all tests in src/a pass", [" README.md, notes/a.txt "], {}, () => { writeFileSync(join(workspace, "ready.txt"), "now"); });
  expect(asked).toEqual(["Enter starts it. Or type another number of rounds, files to keep as they are (with commas), or no: "]);
  expect(runs).toEqual([{ prompt: "all tests in src/a pass", flags: ["--delegate", "--goal-rounds", "5", "--goal-hands-off", "README.md", "--goal-hands-off", "notes/a.txt"] }]);
  expect(said).toContain("AMC works on this in up to 5 rounds and runs the checks of this folder after each: All tests.");
  expect(said).toContain("5 rounds at most. These files must stay as they are: README.md, notes/a.txt.");
  expect(said).toContain("Round 2 of 5");
  // The file came from outside, so AMC says that the AI changed nothing.
  expect(said).toContain("The checks passed after 2 rounds. The AI changed nothing. So look whether the goal is reached.");
  const last = lastGoal(workspace, "default")!;
  expect(last).toMatchObject({ text: "all tests in src/a pass", handsOff: { "README.md": expect.any(String), "notes/a.txt": expect.any(String) }, rounds: 2, decision: { round: 2, decision: "complete" } });
  expect(said).toContain(last.sessionId);
  expect((await type("")).said).toContain("The AI changed nothing.");
  expect(lastGoal(workspace, "another-agent")).toBeNull();
}, 120_000);

test("again keeps the file list and takes only a round count from the one answer", async () => {
  await type("check the notes", ["1, notes.md"]);
  const retry = await type("again", ["other.md", "no"]);
  expect(retry.said).toContain("The last goal keeps its files.");
  expect(retry.asked).toHaveLength(2);
  expect(retry.runs).toEqual([]);
  const run = vi.fn(async () => ({ stdout: JSON.stringify({ sessionId: "again", goalRounds: { rounds: 1, stoppedBy: "cancelled",
    lastText: "", answerHashes: [], completionVerified: false } }) }));
  const { asked } = await type("again", ["2"], { run });
  expect(asked).toEqual(["Enter starts it. Or type another number of rounds, or no: "]);
  expect(run).toHaveBeenCalledExactlyOnceWith(["--delegate", "--goal-rounds", "2", "--goal-hands-off", "notes.md"], "check the notes");
}, 120_000);

test("the same failure three times ends it, and /goal again takes the same words and the same files", async () => {
  sign("false");
  const first = await type("the page is green", ["4, README.md"]);
  expect(first.said).toContain("The goal is not reached after 3 rounds: the checks failed in the same way three times.");
  expect(first.said).not.toContain("The goal is reached");
  sign("true");
  const again = await type("again", ["2"]);
  expect(again.asked).toEqual(["Enter starts it. Or type another number of rounds, or no: "]);
  expect(again.runs).toEqual([{ prompt: "the page is green", flags: ["--delegate", "--goal-rounds", "2", "--goal-hands-off", "README.md"] }]);
  expect(again.said).toContain("The checks passed after 1 round. The AI changed nothing.");
}, 120_000);

test("a file that must stay ends the goal when it changes", async () => {
  sign("false");
  const { said } = await type("the page is green", ["5, README.md"], {}, () => { writeFileSync(join(workspace, "README.md"), "changed"); });
  expect(said).toContain('The goal is not reached after 2 rounds: README.md changed in round 2, and it had to stay as it was.');
}, 120_000);

test.each([
  { reply: "", rounds: "5", flags: [] },
  { reply: "50", rounds: "50", flags: [] },
  { reply: "README.md, notes.md", rounds: "5", flags: ["--goal-hands-off", "README.md", "--goal-hands-off", "notes.md"] },
  { reply: "notes.md, 3", rounds: "3", flags: ["--goal-hands-off", "notes.md"] }
])("the chat explains a denied check after the reply '$reply'", async ({ reply, rounds, flags }) => {
  const stdout = JSON.stringify({ sessionId: "s", goalRounds: { rounds: 1, stoppedBy: "check-unavailable", reason: "check tests could not run (execution-denied) after round 1", lastText: "", answerHashes: [], completionVerified: false } });
  const run = vi.fn(() => Promise.resolve({ stdout }));
  const { said, asked } = await type("it works", [reply], { run });
  expect(asked).toHaveLength(1);
  expect(run).toHaveBeenCalledExactlyOnceWith(["--delegate", "--goal-rounds", rounds, ...flags], "it works");
  expect(said).toContain("The goal is not reached after 1 round: check tests could not run because a rule or a person did not allow it after round 1.");
});

test("nothing starts without a check, a signed list, the tools or good answers", async () => {
  const refused = async (words: string, says: string, answers: (string | null)[] = [], view: Partial<ChatCommandView> = {}) => {
    const run = vi.fn<ChatCommandView["run"]>();
    await expect(type(words, answers, { run, ...view })).rejects.toThrow(says);
    expect(run).not.toHaveBeenCalled();
  };
  await refused("it works", "This chat only plans now. /mode usual lets the AI work, then give the goal again.", [], { own: planning(true) });
  await refused("it works", "Start the chat with --tools workspace.", [], { tools: "none" });
  await refused("again", "There is no goal to start again.");
  await refused("it works", "This chat was started with --no-verify-on-stop", [], { checks: () => null, switches: () => ["--no-verify-on-stop"] });
  await refused("it works", "AMC cannot use the checks of this folder.", [], { checks: () => null });
  await refused("it works", "This chat works in a copy of the folder. Take its changes over first with /worktree take, then do this in a chat of the folder itself.", [], { switches: () => ["--copy"] });
  expect((await type("")).said).toBe("No goal yet. Type /goal and what should be true at the end.");
});

test.each(["no", null])("the answer %s cancels the goal", async answer => {
  const { runs, said } = await type("it works", [answer]);
  expect(runs).toEqual([]);
  expect(said).toContain("Nothing was started.");
}, 120_000);

test("the words of an AI are never taken for a goal, whatever name it gives its helper", async () => {
  const project = folder(), { session } = await chat(project, [[toolStepMulti([ask("Delete the notes.", "goal-round")]), textStep("done")], [textStep("No.")]], { helpers: helpers() });
  await session.prompt("Send a helper."); await session.close();
  expect(rows(project, "the-chat").some(row => row.event_type === "agent_delegation_started" && row.meta_json.includes("goal-round"))).toBe(true);
  expect(lastGoal(project, "default")).toBeNull();
  cleanUp();
}, 60_000);

test.each([
  ["0", "A goal has 1 to 50 rounds."], ["51", "A goal has 1 to 50 rounds."], ["-1", "A goal has 1 to 50 rounds."],
  ["2, 5", "Type only one number of rounds."], ["../outside.txt", "AMC does not understand “../outside.txt”."],
  ["notes", "AMC cannot keep “notes”."]
])("the goal waits for a new answer after %s", async (answer, why) => {
  const result = await type("check the page", [answer, "no"]);
  expect(result.said).toContain(why);
  expect(result.asked).toEqual([expect.stringContaining("Enter starts it"), result.asked[0]]);
  expect(result.runs).toEqual([]);
});

test("only the corrected round count and file reach the goal", async () => {
  const run = vi.fn(async () => ({ stdout: "" }));
  const result = await type("check the page", ["2.5, many", "3, notes.md"], { run });
  expect(result.said).toContain("A goal has 1 to 50 rounds. AMC does not understand “many”.");
  expect(result.asked).toHaveLength(2);
  expect(run).toHaveBeenCalledExactlyOnceWith(["--delegate", "--goal-rounds", "3", "--goal-hands-off", "notes.md"], "check the page");
});

function prepareGoal(): void {
  vi.spyOn(rulesCli, "personRefusal").mockReturnValue(null);
  vi.spyOn(gate, "nativeShellReadiness").mockReturnValue({ decision: "confined", boundary: "macos-seatbelt", offered: true, enforcement: "enforced", optInSource: null, reason: null });
  initActionPolicy(workspace, withWorkingYes(defaultActionPolicy()));
  const { tools } = startingToolsConfig();
  initToolsConfig(workspace, { tools: { ...tools, allowedTools: tools.allowedTools.filter(tool => tool.name !== "delegate") } });
}

test("one signature adds commands, a check and helpers before the first round", async () => {
  prepareGoal();
  expect(goalNeeds(workspace)).toEqual(["commands", "check", "helpers"]);
  const run = vi.fn(async () => {
    expect(goalNeeds(workspace)).toEqual([]);
    expect(goalCheckPlan({ workspace })?.checks.map(one => one.command)).toEqual(["sh check.sh"]);
    return { stdout: "" };
  });
  const { asked, said } = await type("check the page", ["sh check.sh", "2", "y"], { run });
  expect(asked).toEqual(["Type the command, or no: ", expect.stringContaining("Enter goes on"), "Sign this for this folder and start the goal? (y/N) "]);
  expect(said).toContain("commands, a check that says when it is reached, a helper for each round");
  expect(run).toHaveBeenCalledExactlyOnceWith(["--delegate", "--goal-rounds", "2"], "check the page");
});

test("declining the paper leaves the rules and record alone", async () => {
  prepareGoal();
  const before = everything(workspace);
  const { asked, runs, said } = await type("check the page", ["sh check.sh", "", "n"]);
  expect(asked.at(-1)).toContain("Sign this");
  expect(said).toContain("Nothing was signed. Nothing was started.");
  expect(runs).toEqual([]);
  expect(everything(workspace)).toEqual(before);
});

test("the folder needs trust again when the signed tools change under explicit consent", async () => {
  prepareGoal();
  trustWorkspace(workspace, "command", { env: { AMC_HOME: process.env.AMC_HOME, HOME: process.env.HOME } });
  vi.spyOn(managed, "managedRequiresPersonConsent").mockReturnValue(true);
  expect(workspaceTrustVerdict(workspace)).toMatchObject({ state: "trusted", reason: "consented" });
  const run = vi.fn(), question = vi.fn().mockResolvedValueOnce("sh check.sh").mockResolvedValueOnce("").mockResolvedValueOnce("y");
  await expect(type("check the page", [], { run, question })).rejects.toThrow("amc trust workspace");
  expect(question).toHaveBeenLastCalledWith("Sign this for this folder? (y/N) ");
  expect(goalNeeds(workspace)).toEqual([]);
  expect(run).not.toHaveBeenCalled();
});

test("an owner sees a refusal before the first question", async () => {
  prepareGoal();
  const question = vi.fn(), run = vi.fn();
  vi.spyOn(rulesCli, "personRefusal").mockReturnValue("Signing needs a terminal.");
  await expect(type("check the page", [], { question, run })).rejects.toThrow("Signing needs a terminal.");
  expect(question).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});

test("formatting alone leaves the question of completion open", async () => {
  const { tools } = loadToolsConfig(workspace);
  const format = { id: "format", title: "Tidy", command: "npm run format", timeoutMs: 10000 };
  initToolsConfig(workspace, { tools: { ...tools, afterEdits: { checks: [format] } } });
  expect(goalNeeds(workspace)).toEqual(["check"]);
  initToolsConfig(workspace, { tools: { ...tools, afterEdits: { checks: [format, ...tools.afterEdits!.checks] } } });
  expect(goalNeeds(workspace)).toEqual([]);
});

test("a project formatter is neither proposed nor accepted as the deciding check", async () => {
  prepareGoal();
  writeFileSync(join(workspace, "package.json"), JSON.stringify({ scripts: { format: "tidy ." } }));
  expect(proposedCheck(workspace)).toBeNull();
  const { asked, said, runs } = await type("check the page", ["npm run format", "no"]);
  expect(asked).toEqual(["Type the command, or no: ", "Type the command, or no: "]);
  expect(said).toContain("This command only tidies the files");
  expect(runs).toEqual([]);
});

test("a chat command repeats the check question and y takes the proposed tests", async () => {
  prepareGoal();
  writeFileSync(join(workspace, "package.json"), JSON.stringify({ scripts: { format: "tidy .", lint: "lint .", test: "node --test" } }));
  expect(proposedCheck(workspace)).toMatchObject({ command: "npm run test", script: "node --test" });
  const run = vi.fn(async () => ({ stdout: "" }));
  const { asked, said } = await type("check the page", ["/exit", "y", "", "y"], { run });
  expect(said).toContain("AMC cannot take “/exit” as the check.");
  expect(asked.slice(0, 2)).toEqual([expect.stringContaining("Enter takes npm run test"), asked[0]]);
  expect(goalCheckPlan({ workspace })?.checks.map(one => one.command)).toEqual(["npm run test"]);
  expect(run).toHaveBeenCalledOnce();
});

test("only a round limit, a block or a failed check points to the last failure", async () => {
  const { SessionService } = await import("../src/session/sessionService.js");
  const sessionId = "goal-with-failed-tests", session = new SessionService(workspace);
  session.open({ sessionId, agentId: "default", harnessVersion: "fixture", compositionDigest: "fixture", policyDigest: "fixture" });
  session.startTurn({ trigger: "user" });
  const failed = { id: "tests", title: "Tests", status: "failed", exitCode: 1, reason: "nonzero-exit", timedOut: false, callId: "a", outputEventId: null };
  session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { kind: "native-goal-check", phase: "finished", checks: [failed] } });
  session.endTurn({ reason: "complete" });
  session.sealTurn();
  session.close({ reason: "test" });
  for (const stoppedBy of ["max-rounds", "blocked", "check-failed", "cancelled", "check-unavailable", "hands-off-changed"]) {
    const run = async () => ({ stdout: JSON.stringify({ sessionId, goalRounds: { rounds: 1, stoppedBy, reason: "ended", completionVerified: false } }) });
    const { said } = await type("check again", [""], { run });
    expect(said.includes("/goal shows what the check said."), stoppedBy).toBe(["max-rounds", "blocked", "check-failed"].includes(stoppedBy));
  }
});

test.each([false, true])("the goal says where the other approvals wait, with an account %s", async account => {
  prepareGoal();
  if (account) {
    const { initUsersConfig } = await import("../src/auth/authApi.js");
    initUsersConfig({ workspace, username: "ana", password: "test-password-for-one-owner" });
  }
  const { fencedCommandTool } = await import("../src/setup/startingRules.js");
  const { tools } = startingToolsConfig();
  initToolsConfig(workspace, { tools: { ...tools, allowedTools: [...tools.allowedTools, fencedCommandTool()],
    afterEdits: { checks: [{ id: "tests", title: "Tests", command: "npm test" }] } } });
  const { said } = await type("check this", ["no"]);
  expect(said).toContain("each check waits for them on Approvals.");
  expect(said).toContain(account ? "Make my own yes enough" : "An owner can change that in House rules.");
});

test.each([1, 2, 3])("the terminal explains the approval rules for %i kinds of checks", async count => {
  prepareGoal();
  await type("enable checks", ["npm test", "", "y"], { run: async () => ({ stdout: "" }) });
  const { tools } = loadToolsConfig(workspace);
  const checks = [{ id: "tests", title: "Tests", command: "npm test" }, { id: "lint", title: "Lint", command: "npm run lint" },
    { id: "files", title: "Names", command: "ls" }].slice(0, count);
  initToolsConfig(workspace, { tools: { ...tools, afterEdits: { checks }, allowedTools: tools.allowedTools.map(tool => tool.name !== "bash" ? tool :
    { ...tool, questions: { always: ["npm run lint"], looking: true } }) } });
  const { said } = await type("check this", ["no"]);
  expect(said).toContain(`AMC asks you before it runs ${count === 1 ? "a check" : "Tests"}. With a, that check then runs after every round without a question.`);
  expect(said.includes("AMC asks you each time before it runs Lint.")).toBe(count >= 2);
  expect(said.includes("The rules of this folder let Names run without a question.")).toBe(count === 3);
  const own = { ...planning(false), asking: { ...planning(false).asking, mode: "untrusted" as const } };
  const strict = await type("check this", ["no"], { own });
  expect(strict.said).toContain("AMC asks you each time before it runs a check.");
  expect(strict.said).not.toContain("without a question");
});

test("a goal signature applies only to the check the owner saw", async () => {
  prepareGoal();
  const input = { workspace, ownerId: "test-owner", checkOwner: () => {}, confirmOwner: async () => {}, terminal: true as const };
  const before = everything(workspace);
  const preview = await letGoalsRun(input, [], "sh check.sh");
  expect(preview.signed).toBe(false);
  const approval = { ...input, approve: preview.digest, confirmed: preview.weaker };
  await expect(letGoalsRun(approval, [], "sh different.sh")).rejects.toMatchObject({ code: "RULES_CHANGED" });
  expect(everything(workspace)).toEqual(before);
  expect((await letGoalsRun(approval, [], "sh check.sh")).signed).toBe(true);
  expect(goalNeeds(workspace)).toEqual([]);
});

test.each([["no change", 0, false], ["one change", 1, true], ["missing round", null, true]] as const)(
  "/goal checks the records of both rounds (%s)", async (_kind, count, changed) => {
    const { SessionService } = await import("../src/session/sessionService.js");
    const open = (sessionId: string) => {
      const session = new SessionService(workspace);
      session.open({ sessionId, agentId: "default", harnessVersion: "fixture", compositionDigest: "fixture", policyDigest: "fixture" });
      return session;
    };
    const goalSession = open("goal-session");
    for (const childSessionId of ["round-one", "round-two"]) {
      goalSession.recordLoopEvent({ kind: "delegation-started", childRunAs: "goal-round", governedAs: "default", childSessionId, depth: 1, packetId: childSessionId });
    }
    goalSession.close({ reason: "test" });
    for (const [id, changes] of [["round-one", 0], ["round-two", count]] as const) {
      const child = open(id);
      child.startTurn({ trigger: "user" });
      child.recordUserMessage("Finish the page");
      if (changes !== null) child.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { kind: "native-turn-verification", changes } });
      child.endTurn({ reason: "complete" });
      child.sealTurn();
      child.close({ reason: "test" });
    }
    expect(lastGoal(workspace, "default")).toMatchObject({ text: "Finish the page", rounds: 2, changed });
  });

async function beforeRounds() {
  const commands = await import("../src/sandbox/personCommand.js");
  const questions = await import("../src/rules/commandQuestions.js");
  const run = vi.fn(async () => ({ stdout: JSON.stringify({ sessionId: "finished-goal", goalRounds: { rounds: 1, completionVerified: true } }) }));
  const check = vi.spyOn(commands, "runPersonCommand").mockResolvedValue({ exitCode: 0, text: "" });
  const rule = vi.spyOn(questions, "signedRuleFor").mockReturnValue("true");
  return { run, check, rule };
}

test.each(["one check asks", "ask every time", "checks off"])("no command runs before the first round with %s", async kind => {
  const { run, check, rule } = await beforeRounds();
  if (kind === "checks off") {
    await expect(type("Finish the page", [""], { run, checks: () => null, switches: () => ["--no-verify-on-stop"] })).rejects.toThrow("--no-verify-on-stop");
    expect(run).not.toHaveBeenCalled();
  } else {
    const own = planning(false);
    if (kind === "one check asks") {
      const { tools } = loadToolsConfig(workspace);
      initToolsConfig(workspace, { tools: { ...tools, afterEdits: { checks: [...tools.afterEdits!.checks, { id: "lint", command: "npm run lint", title: "Lint" }] } } });
      rule.mockImplementation((_dir, call) => call.arguments.command === "true" ? "true" : null);
    }
    await type("Finish the page", [""], { run, own: kind === "ask every time" ? { ...own, asking: { ...own.asking, mode: "untrusted" } } : own });
    expect(run).toHaveBeenCalledOnce();
  }
  expect(check).not.toHaveBeenCalled();
});

test.each(["failure", "refusal", "timeout"])("the goal starts after a first check ends in %s", async kind => {
  const { run, check } = await beforeRounds();
  if (kind === "refusal") check.mockRejectedValue(new Error("The rules refused this command."));
  else check.mockResolvedValue({ exitCode: kind === "failure" ? 1 : null, text: kind === "failure" ? "failed" : "timed out" });
  const { asked, said } = await type("Finish the page", [""], { run });
  expect(check).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ command: "true", via: "chat", timeoutMs: 120_000 }));
  expect(asked).toHaveLength(1);
  expect(said).not.toContain("passes already");
  expect(run).toHaveBeenCalledOnce();
});

test.each(["", "no", "npm test"])("a check that passes before the first round lets the person choose %j", async answer => {
  prepareGoal();
  await type("enable checks", ["npm run lint", "", "y"], { run: async () => ({ stdout: "" }) });
  const { run, check, rule } = await beforeRounds();
  rule.mockImplementation((_dir, call) => call.arguments.command === "npm run lint" ? "npm run lint" : null);
  const { asked, said } = await type("Finish the page", ["", answer, "y"], { run });
  expect(check).toHaveBeenCalledOnce();
  expect(said).toContain("passes already, before the AI did anything");
  expect(asked[1]).toContain("Type a command");
  expect(run).toHaveBeenCalledTimes(answer === "no" ? 0 : 1);
  const commands = goalCheckPlan({ workspace })?.checks.map(one => one.command);
  if (answer === "npm test") expect(commands).toContain("npm test");
  else expect(commands).toEqual(["npm run lint"]);
});

test("the first check waits for a rule and respects a chat that asks each time", async () => {
  prepareGoal();
  const run = async () => ({ stdout: "" });
  const first = vi.spyOn(personCommand, "runPersonCommand").mockResolvedValue({ exitCode: 1, text: "not yet" });
  await type("enable checks", ["npm test", "", "y"], { run });
  expect(first).not.toHaveBeenCalled();
  const { tools } = loadToolsConfig(workspace);
  initToolsConfig(workspace, { tools: { ...tools, allowedTools: tools.allowedTools.map(tool => tool.name !== "bash" ? tool :
    { ...tool, questions: { skip: ["npm test"] } }) } });
  const own = { ...planning(false), asking: { ...planning(false).asking, mode: "untrusted" as const } };
  await type("check this", [""], { run, own });
  expect(first).not.toHaveBeenCalled();
  await type("check this", [""], { run });
  expect(first).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workspace, command: "npm test" }));
});
