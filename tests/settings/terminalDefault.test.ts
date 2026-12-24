/** A new chat in the terminal thinks as hard as the person usually wants it. */
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());
// The audit row of a slash command has its own tests.
vi.mock("../../src/setup/nativeInteractiveCommandAudit.js", () => ({ runNativeInteractiveCommand: async (_input: unknown, run: () => Promise<unknown>) => run() }));
const seam = vi.hoisted(() => ({ answers: [] as string[], commands: [] as string[][] }));
vi.mock("node:readline", async importOriginal => {
  const { EventEmitter } = await import("node:events");
  return { ...await importOriginal<typeof import("node:readline")>(), createInterface: () => {
    const terminal = new EventEmitter();
    return Object.assign(terminal, { close: () => { terminal.emit("close"); },
      question: (_prompt: string, _options: unknown, answer: (line: string) => void) => { queueMicrotask(() => { answer(seam.answers.shift() ?? "/exit"); }); } });
  } };
});
vi.mock("node:child_process", async importOriginal => {
  const { EventEmitter } = await import("node:events"), { PassThrough } = await import("node:stream");
  return { ...await importOriginal<typeof import("node:child_process")>(), spawn: (_executable: string, argv: string[]) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
    seam.commands.push(argv);
    child.stdin.on("finish", () => {
      child.stdout.end(JSON.stringify({ sessionId: `session-${seam.commands.length}`, driverStatus: "idle", assistantText: ["OK"], endings: [{ reason: "complete" }], validation: { status: "not-requested" } }));
      child.stderr.end();
      queueMicrotask(() => { child.emit("close", 0); });
    });
    return child;
  } };
});

import { initUsersConfig, usersConfigPath } from "../../src/auth/authApi.js";
import { changeSettings } from "../../src/settings/settingsStore.js";
import { usualThinking } from "../../src/setup/nativeChatDefaults.js";
import { runNativeInteractiveSession, type NativeChatOptions } from "../../src/setup/nativeInteractiveSession.js";
import { initWorkspace } from "../../src/workspace.js";
import { THIS_COMPUTER } from "../../src/you/personalFile.js";
import { installLayer } from "../helpers/managedLayer.js";
import { trustFolderForTest } from "../helpers/trustFolder.js";
import { at, ownHome } from "./home.js";

ownHome();
const CLAUDE = { provider: "anthropic", model: "claude-opus-5", tools: "none" }, OLLAMA = { provider: "ollama", model: "a-model", tools: "none" };
const DEEPSEEK = { provider: "deepseek", model: "deepseek-chat", tools: "none" };
const usual = (typed: Parameters<typeof usualThinking>[1] = {}, ai = CLAUDE) => usualThinking(at.project, typed, ai);
const FOLDER = "DeepSeek can think only in a chat that uses a folder.";
const UNKNOWN = "AMC does not know which levels this model has. Choose one for this chat to try it.";

describe("how hard the AI thinks in a new chat of the terminal", () => {
  test("is the AI's own choice until the person has a usual one", () => {
    expect([usual(), usual({}, OLLAMA)]).toEqual([{ flags: {} }, { flags: {} }]);
    changeSettings(THIS_COMPUTER, { "chat.effort": "high" });
    expect(usual()).toEqual({ flags: { effort: "high" } });
  });

  test("is left alone in a chat that goes on, and where the person typed anything about thinking", () => {
    changeSettings(THIS_COMPUTER, { "chat.effort": "high" });
    for (const typed of [{ session: "a-chat" }, { effort: "low" }, { effort: "auto" }, { thinking: "disabled" }, { reasoningEffort: "low" }, { thinkingBudget: "2048" }]) {
      expect(usual(typed), JSON.stringify(typed)).toEqual({ flags: {} });
      expect(usual(typed, DEEPSEEK), JSON.stringify(typed)).toEqual({ flags: {} });
    }
  });

  test("says so when the usual one does not count with this AI", () => {
    changeSettings(THIS_COMPUTER, { "chat.effort": "high" });
    expect(usual({}, OLLAMA)).toEqual({ flags: {}, note: `Your usual choice "Hard" does not count here. ${UNKNOWN}` });
    installLayer({ person: { settings: { "chat.effort": "max" } } });
    expect(usual({}, OLLAMA)).toEqual({ flags: {}, note: `Your organisation's choice "As hard as it can" does not count here. ${UNKNOWN}` });
    expect(usual()).toEqual({ flags: { effort: "max" } });
  });

  test("is off with DeepSeek without tools, whatever the person usually wants", () => {
    expect(usual({}, DEEPSEEK)).toEqual({ flags: { effort: "off" }, note: FOLDER });
    changeSettings(THIS_COMPUTER, { "chat.effort": "high" });
    expect(usual({}, DEEPSEEK)).toEqual({ flags: { effort: "off" }, note: FOLDER });
    expect(usual({}, { ...DEEPSEEK, tools: "workspace" })).toEqual({ flags: { effort: "high" } });
  });

  test("comes from the account with the name of the computer account, and from nobody while the accounts cannot be checked", () => {
    changeSettings(THIS_COMPUTER, { "chat.effort": "high" });
    initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
    const { userId } = initUsersConfig({ workspace: at.project, username: userInfo().username, password: randomUUID() }).owner;
    expect(usual()).toEqual({ flags: {} });
    changeSettings(userId, { "chat.effort": "low" });
    expect(usual()).toEqual({ flags: { effort: "low" } });
    writeFileSync(usersConfigPath(at.project), "v: 1\nupdatedTs: 1\nusers: []\n");
    expect(usual()).toEqual({ flags: {} });
  }, 60_000);
});

describe("amc chat", () => {
  const screen = (["stdin", "stdout"] as const).map(name => [process[name], Object.getOwnPropertyDescriptor(process[name], "isTTY")] as const);
  beforeEach(() => {
    for (const [stream] of screen) Object.defineProperty(stream, "isTTY", { configurable: true, value: true });
    vi.spyOn(process.stdout, "write").mockReturnValue(true); vi.spyOn(process.stderr, "write").mockReturnValue(true);
    seam.commands = [];
    initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
    trustFolderForTest(at.project);
  });
  afterEach(() => { for (const [stream, before] of screen) if (before) Object.defineProperty(stream, "isTTY", before); else Reflect.deleteProperty(stream, "isTTY"); });

  /** What each message told the AI about thinking, and all that the person read. */
  async function chat(answers: readonly string[], more: Partial<NativeChatOptions>): Promise<{ readonly levels: readonly (string | undefined)[]; readonly said: string }> {
    const said: string[] = [], problems: string[] = [];
    seam.answers = [...answers, "/exit"];
    await runNativeInteractiveSession({ workspace: at.project, agentId: "default", credentialsHome: at.home, credentialsFile: join(at.home, "credentials.yaml"), userEnvPath: join(at.home, "none.env"),
      env: { ANTHROPIC_API_KEY: "a-key-of-this-test", DEEPSEEK_API_KEY: "a-key-of-this-test" }, tools: "none", ...more },
    { log: line => { said.push(line); }, error: line => { problems.push(line); }, fail: () => { problems.push("failed"); } });
    expect(problems, said.join("\n")).toEqual([]);
    return { levels: seam.commands.filter(argv => argv.includes("run")).map(argv => argv.includes("--effort") ? argv[argv.indexOf("--effort") + 1] : undefined), said: said.join(" ") };
  }

  test("sends the usual level with each message, and looks again when the person takes another model", async () => {
    changeSettings(THIS_COMPUTER, { "chat.effort": "high" });
    const { levels } = await chat(["Hello", "/model a-new-claude", "Again", "/model claude-opus-5", "And again"], { provider: "anthropic", model: "claude-opus-5" });
    expect(levels).toEqual(["high", undefined, "high"]);
  }, 60_000);

  test("keeps a typed level with every model", async () => {
    changeSettings(THIS_COMPUTER, { "chat.effort": "high" });
    expect((await chat(["Hello", "/model claude-sonnet-5", "Again"], { provider: "anthropic", model: "claude-opus-5", effort: "low" })).levels).toEqual(["low", "low"]);
  }, 60_000);

  test.each([["at the start", ["Hello"], "a-new-claude", [undefined]], ["after a change of the model", ["Hello", "/model a-new-claude", "Again"], "claude-opus-5", ["high", undefined]]] as const)(
    "says why the usual level does not count, %s", async (_when, answers, model, expected) => {
      changeSettings(THIS_COMPUTER, { "chat.effort": "high" });
      const { levels, said } = await chat(answers, { provider: "anthropic", model });
      expect(levels).toEqual(expected);
      expect(said).toContain('Your usual choice "Hard" does not count here.');
    }, 60_000);

  test("tells the person before the first message why the AI does not think", async () => {
    const { levels, said } = await chat(["Hello"], { provider: "deepseek", model: "deepseek-chat" });
    expect([levels, said.includes(FOLDER)]).toEqual([["off"], true]);
  }, 60_000);
});
