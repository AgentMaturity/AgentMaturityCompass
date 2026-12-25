/** `/goal` of the terminal chat, in front of the real `agent-loop run`. Only the person and the way to the program are made up. */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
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
});
afterEach(() => { process.chdir(cwd); vi.unstubAllEnvs(); for (const folder of [workspace, home]) rmSync(folder, { recursive: true, force: true }); });

/** The signed tools of the folder: the check that decides, and whether a run may use helpers. */
function sign(command: string | null, helpers = true, commands = true): void {
  const config = loadToolsConfig(workspace), { afterEdits: _, ...tools } = config.tools, others = tools.allowedTools.filter(({ name }) => !["delegate", "bash"].includes(name)).concat(commands ? { name: "bash", actionClass: "WRITE_HIGH" } : []);
  initToolsConfig(workspace, { ...config, tools: { ...tools, allowedTools: helpers ? [...others, { name: "delegate", actionClass: "READ_ONLY" }] : others,
    ...(command === null ? {} : { afterEdits: { checks: [{ id: "tests", title: "All tests", command, timeoutMs: 20_000 }] } }) } });
}

const planning = (on: boolean) => ({ plan: { on, refusal: null } }) as ChatCommandView["own"];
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

test.each([
  ["", "5", []], ["50", "50", []], ["many, 2.5", "5", ["many", "2.5"]], ["notes.md, 3", "3", ["notes.md"]]
] as const)("the one answer %s supplies rounds and protected files", async (answer, rounds, files) => {
  const run = vi.fn(async () => ({ stdout: JSON.stringify({ sessionId: "s", goalRounds: { rounds: 1, stoppedBy: "check-unavailable",
    reason: "check tests could not run (execution-denied) after round 1", lastText: "", answerHashes: [], completionVerified: false } }) }));
  const { asked } = await type("it works", [answer], { run });
  expect(asked).toHaveLength(1);
  expect(run).toHaveBeenCalledExactlyOnceWith(["--delegate", "--goal-rounds", rounds, ...files.flatMap(file => ["--goal-hands-off", file])], "it works");
});

test("rounds go on until the signed check passes, and /goal shows it from the record", async () => {
  sign("test -f ready.txt");
  const { said, asked, runs } = await type("all tests in src/a pass", [" README.md, notes/a.txt "], {}, () => { writeFileSync(join(workspace, "ready.txt"), "now"); });
  expect(asked).toEqual(["Enter starts it. Or type another number of rounds, files that must stay as they are, or no: "]);
  expect(runs).toEqual([{ prompt: "all tests in src/a pass", flags: ["--delegate", "--goal-rounds", "5", "--goal-hands-off", "README.md", "--goal-hands-off", "notes/a.txt"] }]);
  expect(said).toContain("up to 5 rounds and runs the checks of this folder after each: All tests.");
  expect(said).toContain("Round 2 of 5");
  expect(said).toContain("The goal is reached after 2 rounds. The checks passed.");
  const last = lastGoal(workspace, "default")!;
  expect(last).toMatchObject({ text: "all tests in src/a pass", handsOff: { "README.md": expect.any(String), "notes/a.txt": expect.any(String) }, rounds: 2, decision: { round: 2, decision: "complete" } });
  expect(said).toContain(last.sessionId);
  expect((await type("")).said).toContain("2 rounds in under a minute. Reached: the checks passed.");
  expect(lastGoal(workspace, "another-agent")).toBeNull();
}, 120_000);

test("again keeps the file list and takes only a round count from the one answer", async () => {
  await type("check the notes", ["1, notes.md"]);
  await expect(type("again", ["other.md"])).rejects.toThrow("The last goal keeps its files.");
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
  expect(again.said).toContain("The goal is reached after 1 round.");
}, 120_000);

test("a file that must stay ends the goal when it changes", async () => {
  sign("false");
  const { said } = await type("the page is green", ["5, README.md"], {}, () => { writeFileSync(join(workspace, "README.md"), "changed"); });
  expect(said).toContain('The goal is not reached after 2 rounds: README.md changed in round 2, and it had to stay as it was.');
}, 120_000);

test("a check that nobody allowed is said in words", async () => {
  const stdout = JSON.stringify({ sessionId: "s", goalRounds: { rounds: 1, stoppedBy: "check-unavailable", reason: "check tests could not run (execution-denied) after round 1", lastText: "", answerHashes: [], completionVerified: false } });
  const { said } = await type("it works", [""], { run: () => Promise.resolve({ stdout }) });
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
  for (const many of ["0", "51", "-1", "2, 3"]) await refused("it works", "Type one number from 1 to 50.", [many]);
  await refused("it works", "is not a plain relative path inside the workspace", ["../outside.txt"]);
  sign("true", false);
  await refused("it works", "Helpers are not in the signed tool list of this folder.");
  sign("true", true, false);
  await refused("it works", "A check is a command, and commands are not in the signed tool list of this folder.");
  sign(null);
  await refused("it works", "A goal needs a check that says when it is reached.");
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
