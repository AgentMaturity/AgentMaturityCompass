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
  expect(problems[0]).toContain("This chat was started with --no-verify-on-stop, so no check runs here, and nothing could say when a goal is reached. Start a new chat without it.");
  expect(said).toContain("/goal ");
}, 60_000);
