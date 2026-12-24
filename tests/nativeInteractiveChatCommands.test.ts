/** A command of the terminal chat in a file of its own (src/setup/chat-commands): it gets its words, may ask the AI, and says what went wrong. */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));
const seen = vi.hoisted(() => [] as { readonly words: string; readonly model: string | null; readonly tools: string; readonly sessionId: string | null }[]);
vi.mock("../src/setup/chat-commands/index.js", async original => {
  const { CHAT_COMMANDS } = await original<typeof import("../src/setup/chat-commands/index.js")>();
  const mine: typeof CHAT_COMMANDS = [
    { name: "explain", description: "Asks the AI to explain something.", run: async (words, { model, tools, sessionId }) => {
      seen.push({ words, model, tools, sessionId });
      return words === "" ? undefined : `Explain ${words} in one line.`;
    } },
    { name: "breaks", description: "Fails.", changes: true, run: async () => { throw new Error("This folder has no such thing."); } }
  ];
  return { CHAT_COMMANDS: [...CHAT_COMMANDS, ...mine] };
});

import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { initWorkspace } from "../src/workspace.js";
import { asTerminal, talk } from "./helpers/terminalChat.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

asTerminal();
let at: { readonly project: string; readonly home: string };
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "a-passphrase-of-this-test");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-commands-")));
  at = { project: join(root, "project"), home: join(root, "home") };
  vi.stubEnv("AMC_HOME", at.home);
  initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
  trustFolderForTest(at.project);
  seen.length = 0;
});
afterEach(() => { rmSync(join(at.project, ".."), { recursive: true, force: true }); vi.unstubAllEnvs(); });
const chat = (...lines: string[]) => talk(runNativeInteractiveSession, at, lines, { provider: "anthropic", model: "claude-opus-5" });

test("a command gets the words behind its name, and the text it gives back is the next question", async () => {
  const { questions, problems } = await chat("/explain  a signed record ", "/explain", "Thanks");
  expect(questions).toEqual(["Explain a signed record in one line.", "Thanks"]);
  expect(seen).toEqual([{ words: "a signed record", model: "claude-opus-5", tools: "none", sessionId: null }, { words: "", model: "claude-opus-5", tools: "none", sessionId: "session-1" }]);
  expect(problems).toEqual([]);
}, 60_000);

test("a command that fails says why, and the chat goes on", async () => {
  const { questions, problems } = await chat("/breaks", "Still here?");
  expect(problems).toEqual(["This folder has no such thing.", "failed"]);
  expect(questions).toEqual(["Still here?"]);
}, 60_000);

test("the commands of the program itself take no words, and /help names all of them", async () => {
  const { said, problems } = await chat("/verify now", "/help");
  expect(problems).toEqual(["/verify prompts for its inputs; use /help."]);
  for (const name of ["/cost", "/withdraw", "/bookmark", "/bookmarks", "/explain"]) expect(said).toContain(`${name} `);
}, 60_000);

test("a ready task with nothing to look at says so and asks the AI nothing", async () => {
  const { questions, problems } = await chat("/review", "/init", "Thanks");
  expect(problems).toEqual(["Nothing changed in this chat yet. For all open changes of a Git folder, write git behind the name of the task."]);
  expect(questions).toEqual(["/init", "Thanks"]);
}, 60_000);
