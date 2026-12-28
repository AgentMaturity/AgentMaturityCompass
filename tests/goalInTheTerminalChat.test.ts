/** What the terminal chat starts for `/goal`: a run of its own, with the rules of the chat, that no message steers. */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));

import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { startingToolsConfig } from "../src/setup/startingRules.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { initWorkspace } from "../src/workspace.js";
import { asTerminal, talk } from "./helpers/terminalChat.js";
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
afterEach(() => { rmSync(join(at.project, ".."), { recursive: true, force: true }); vi.unstubAllEnvs(); });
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

test("Enter starts five rounds and leaves the next line for the chat", async () => {
  const { runs, questions } = await chat(["/goal it works", "", "Hello"]);
  expect(questions).toEqual(["it works", "Hello"]);
  expect(runs[0]!.join(" ")).toContain("--goal-rounds 5 -- -");
}, 60_000);

test("a chat that runs no checks has no goal, and /help all names the command", async () => {
  const { runs, problems, said } = await chat(["/goal the page is green", "/help all"], { verifyOnStop: false });
  expect(runs).toEqual([]);
  expect(problems[0]).toContain("A goal needs a check that says when it is reached.");
  expect(said).toContain("/goal ");
}, 60_000);

import { SessionService } from "../src/session/sessionService.js";
import { amcPrints } from "./helpers/terminalChat.js";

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
