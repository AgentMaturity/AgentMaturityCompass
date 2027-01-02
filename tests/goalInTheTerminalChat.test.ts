/** What the terminal chat starts for `/goal`: a run of its own, with the rules of the chat, that no message steers. */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));

import { SessionService } from "../src/session/sessionService.js";
import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { startingToolsConfig } from "../src/setup/startingRules.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { initWorkspace } from "../src/workspace.js";
import { amcEnds, amcPrints, asTerminal, talk } from "./helpers/terminalChat.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

asTerminal();
let at: { readonly project: string; readonly home: string };
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "a-passphrase-of-this-test");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-goal-chat-")));
  at = { project: join(root, "project"), home: join(root, "home") };
  vi.stubEnv("AMC_HOME", at.home);
  initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated", startingRules: true });
  const config = startingToolsConfig();
  initToolsConfig(at.project, { ...config, tools: { ...config.tools, allowedTools: [...config.tools.allowedTools, { name: "bash", actionClass: "WRITE_HIGH" }], afterEdits: { checks: [{ id: "tests", title: "All tests", command: "true", timeoutMs: 20_000 }] } } });
  trustFolderForTest(at.project);
});
afterEach(() => { vi.restoreAllMocks(); rmSync(join(at.project, ".."), { recursive: true, force: true }); vi.unstubAllEnvs(); });
const chat = (lines: string[], more = {}) => talk(runNativeInteractiveSession, at, lines, { provider: "anthropic", model: "claude-opus-5", tools: "workspace", approvalMode: "default", ...more });

test("the run asks the person as the chat does, and cannot be steered", async () => {
  const { runs, questions, said } = await chat(["/goal the page is green", "3", "Hello"]);
  expect(questions).toEqual(["the page is green", "Hello"]);
  const [goal, message] = runs;
  expect(goal!.join(" ")).toContain("--interactive-approvals --interactive-ask-user --json --delegate --goal-rounds 3 -- -");
  for (const flag of ["--approval-mode", "--model", "--credentials-file"]) expect(goal![goal!.indexOf(flag) + 1]).toBe(message![message!.indexOf(flag) + 1]);
  // The goal has a record of its own, and the chat goes on in its own.
  for (const flag of ["--interactive-steer", "--stream", "--session", "--keep-open"]) expect(goal).not.toContain(flag);
  expect(message).not.toContain("--goal-rounds");
  expect(message).not.toContain("--session");
  expect(said).toContain("AMC works on this in up to 5 rounds and runs the checks of this folder after each: All tests.");
  expect(said).toContain("AMC works on it now, 3 rounds at most. Ctrl+C stops it.");
}, 60_000);

test("the plan of a goal says which limits of the chat hold over all of its rounds", async () => {
  const stopsAt = async (...stop: string[]) => /after each: All tests\.(?: (It stops at .+?)\.(?= [A-Z]))?/.exec((await chat(["/goal it works", "no"], { model: "claude-haiku-5-5", stop })).said)?.[1];
  expect([await stopsAt("max-cost-usd:1", "max-tokens:9000", "denials:2"), await stopsAt("denials:2")]).toEqual(["It stops at 1 dollar or 9,000 tokens", undefined]);
}, 60_000);

test("Enter starts five rounds and leaves the next line for the chat", async () => {
  const { runs, questions } = await chat(["/goal it works", "", "Hello"]);
  expect(questions).toEqual(["it works", "Hello"]);
  expect(runs[0]!.join(" ")).toContain("--goal-rounds 5 -- -");
}, 60_000);

test("a chat that runs no checks has no goal, and /help all names the command", async () => {
  const { runs, problems, said } = await chat(["/goal the page is green", "/help all"], { verifyOnStop: false });
  expect(runs).toEqual([]);
  expect(problems[0]).toContain("This chat was started with --no-verify-on-stop, so no check runs here, and nothing could say when a goal is reached. Start a new chat without it.");
  expect(said).toContain("/goal ");
}, 60_000);

test("a failed check under a complete answer still sets the chat exit code", async () => {
  amcEnds(args => args.includes("run") ? 1 : 0);
  amcPrints(args => !args.includes("run") ? undefined : JSON.stringify({
    sessionId: "session-1", driverStatus: "idle", assistantText: ["Finished."], endings: [{ turn: 1, reason: "complete" }],
    execution: { sessionId: "session-1", receiptStates: ["completed"], recheckFailures: [],
      phases: { admission: "succeeded", "model-completion": "succeeded", "side-effect-completion": "succeeded", "evidence-verification": "succeeded" } },
    turnChecks: [{ turn: 1, changes: 1, status: "changed-and-checked-fail", eventId: "check-1", verifyOnStop: "on" }],
    validation: { status: "failed", turn: 1, configSha256: "a".repeat(64), checks: [{ id: "test", title: "Page", callId: "c", outputEventId: "out",
      exitCode: 1, reason: "nonzero-exit", timedOut: false, status: "failed" }] }
  }));
  const { said, problems } = await chat(["Check the page"]);
  expect(said).toContain("/show shows what the check said.");
  expect(problems).toEqual(["failed"]);
});

async function allowCheckSetup(): Promise<void> {
  const gate = await import("../src/sandbox/nativeShellGate.js"), rules = await import("../src/rules/rulesCli.js");
  vi.spyOn(rules, "personRefusal").mockReturnValue(null);
  vi.spyOn(gate, "nativeShellReadiness").mockReturnValue({ decision: "confined", boundary: "macos-seatbelt", offered: true, enforcement: "enforced", optInSource: null, reason: null });
}

test("the terminal signs a proposed check and carries just the corrected files and rounds to the goal", async () => {
  const { writeFileSync } = await import("node:fs");
  const { defaultActionPolicy, initActionPolicy } = await import("../src/governor/actionPolicyEngine.js");
  const { withWorkingYes } = await import("../src/setup/startingRules.js");
  const { goalCheckPlan } = await import("../src/autonomy/goalChecks.js");
  await allowCheckSetup();
  const workspace = at.project, { tools } = startingToolsConfig();
  initActionPolicy(workspace, withWorkingYes(defaultActionPolicy()));
  initToolsConfig(workspace, { tools: { ...tools, allowedTools: tools.allowedTools.filter(one => one.name !== "delegate") } });
  writeFileSync(join(workspace, "README.md"), "Keep this file");
  writeFileSync(join(workspace, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
  amcPrints(args => !args.includes("--goal-rounds") ? undefined : JSON.stringify({ sessionId: "signed-goal",
    goalRounds: { rounds: 2, stoppedBy: "done", completionVerified: true } }));
  const { questions, runs, said, problems } = await chat(["/goal", "/goal make it work", "/exit", "y", "51", "2, README.md", "y"]);
  expect(problems, said).toEqual([]);
  expect(said).toContain("No goal yet.");
  expect(said).toContain("AMC cannot take “/exit” as the check.");
  expect(said).toContain("A goal has 1 to 50 rounds.");
  expect(questions).toEqual(["make it work"]);
  expect(runs[0]!.join(" ")).toContain("--goal-rounds 2 --goal-hands-off README.md");
  expect(goalCheckPlan({ workspace })?.checks.map(one => one.command)).toEqual(["npm run test"]);
  expect(said).toContain("The goal is reached after 2 rounds.");
});

test("a one-dollar goal needs an AI with a known price", async () => {
  const { problems, runs } = await chat(["/goal check it"], { model: "claude-without-a-price", stop: ["max-cost-usd:1.00"] });
  expect(problems[0]).toContain("cannot keep the limit of 1 dollar.");
  expect(runs).toEqual([]);
});

test.each([["max-cost-usd:1", "1 dollar"], ["max-cost-usd:5", "5 dollars"], ["max-tokens:5000", "5000 tokens"]])("the terminal explains a goal stopped by %s", async (limit, words) => {
  amcPrints(args => !args.includes("--goal-rounds") ? undefined : JSON.stringify({ sessionId: "limited-goal",
    goalRounds: { rounds: 1, stoppedBy: "limit", reason: `the limit ${limit} was reached`, completionVerified: false } }));
  const { said } = await chat(["/goal check it", ""]);
  expect(said).toContain(`The goal is not reached after 1 round: your limit of ${words} is reached.`);
  expect(said).not.toContain("/goal shows what the check said.");
});

test("the terminal repeats the rounds question for two counts, a folder and a missing file until the person says no", async () => {
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(at.project, "notes"));
  const { said, runs, prompts } = await chat(["/goal check it", "2, 3", "notes", "absent.md", "no"]);
  expect(said).toContain("Type only one number of rounds.");
  expect(said).toContain("AMC cannot keep “notes”.");
  expect(said).toContain("AMC does not understand “absent.md”.");
  expect(prompts.filter(prompt => prompt.includes("Enter starts it"))).toHaveLength(4);
  expect(said).toContain("Nothing was started.");
  expect(runs).toEqual([]);
});

test("without a proposed check the terminal asks what yes means and accepts a blank answer to stop", async () => {
  await allowCheckSetup();
  initToolsConfig(at.project, startingToolsConfig());
  const { said, runs, prompts } = await chat(["/goal finish", "yes", ""]);
  expect(said).toContain("AMC cannot take “yes” as the check.");
  expect(prompts.filter(prompt => prompt.includes("Type the command, or no"))).toHaveLength(2);
  expect(said).toContain("Nothing was started.");
  expect(runs).toEqual([]);
});

function recordedGoal(decision: string, reason: string | null) {
  const identity = { agentId: "default", harnessVersion: "goal", compositionDigest: "0".repeat(64), policyDigest: "0".repeat(64) };
  const child = new SessionService(at.project);
  child.open(identity);
  child.startTurn({ trigger: "user" });
  child.recordUserMessage("Finish the menu");
  child.startStep();
  child.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "Edited.", stopReason: "end_turn" });
  child.endStep({ stopReason: "end_turn", usage: null });
  child.endTurn({ reason: "complete" });
  child.sealTurn();
  child.close({ reason: "completed" });
  const root = new SessionService(at.project);
  root.open(identity);
  const link = { childSessionId: child.sessionId, childRunAs: "goal-round", packetId: "packet-menu" };
  const audit = (meta: object) => root.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(meta), meta: { kind: "native-goal-check", ...meta } });
  audit({ phase: "hands-off-snapshot", paths: { "keep.txt": "f".repeat(64) } });
  root.recordLoopEvent({ kind: "delegation-started", ...link, governedAs: "default", depth: 1 });
  root.recordLoopEvent({ kind: "delegation-completed", ...link, settledAs: "reported", reason: "child returned" });
  audit({ phase: "round-decision", round: 1, decision, reason });
  root.close({ reason: "completed" });
  return root.sessionId;
}

test.each([
  ["complete", null, "Reached: the checks passed."],
  ["cancelled", null, "you stopped it"],
  ["failed", "the limit max-tokens:900 was reached", "your limit of 900 tokens is reached"],
  ["failed", "the limit max-cost-usd:0.4 was reached", "your limit of 0.4 dollars is reached"],
  ["failed", 'hands-off path "keep.txt" changed in round 1', "keep.txt changed in round 1, and it had to stay as it was"]
] as const)("the terminal reads the recorded goal and explains %s (%s)", async (decision, reason, words) => {
  const id = recordedGoal(decision, reason);
  const { said, runs } = await chat(["/goal"]);
  expect(said).toContain("Last goal: Finish the menu");
  expect(said).toContain(words);
  expect(said).toContain("Its record: " + id);
  expect(runs).toEqual([]);
});

test("a missing file must be accepted before repeating a goal that keeps it", async () => {
  recordedGoal("failed", null);
  amcPrints(argv => argv.includes("--goal-rounds") ? JSON.stringify({ sessionId: "again", goalRounds: {
    stoppedBy: "done", completionVerified: true, rounds: 1, lastText: "Menu finished." } }) : undefined);
  const { said, runs, questions } = await chat(["/goal again", "2", "no", "/goal again", "2", "yes"]);
  expect(said).toContain("Bring the old keep.txt back");
  expect(questions).toEqual(["Finish the menu"]);
  expect(runs[0]).toEqual(expect.arrayContaining(["--goal-hands-off", "keep.txt", "--goal-hands-off-taken", "keep.txt=" + "f".repeat(64)]));
  expect(said).toContain("Menu finished.");
  expect(said).toContain("The goal is reached after 1 round.");
});

test("the terminal names watched files on one line and counts only distinct known paths", async () => {
  const { watchedChange } = await import("../src/setup/nativeChatSteps.js");
  const root = new SessionService(at.project);
  root.open({ agentId: "default", harnessVersion: "goal", compositionDigest: "0".repeat(64), policyDigest: "0".repeat(64) });
  const paths = ["line\nbreak", ...Array.from({ length: 49 }, (_, i) => `check-${i}.ts`)];
  for (const turn of [1, 2]) root.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify({ paths, more: 1 }),
    meta: { kind: "native-verification-changed", version: 1, turn } });
  root.close({ reason: "completed" });
  const notice = watchedChange(at.project, root.sessionId);
  expect.soft(notice).toContain("line\\nbreak");
  expect.soft(notice).not.toContain("\n");
  expect.soft(notice).toContain("and others");
  expect.soft(notice).not.toContain("47 more");
});
