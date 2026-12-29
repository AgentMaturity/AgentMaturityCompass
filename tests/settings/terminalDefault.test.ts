/** A new chat in the terminal thinks as hard as the person usually wants it. */
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());
// The audit row of a slash command has its own tests.
vi.mock("../../src/setup/nativeInteractiveCommandAudit.js", () => ({ runNativeInteractiveCommand: async (_input: unknown, run: () => Promise<unknown>) => run() }));
vi.mock("node:readline", async original => (await import("../helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("../helpers/terminalChat.js")).silentAi(await original()));

import { initUsersConfig, usersConfigPath } from "../../src/auth/authApi.js";
import { changeSettings } from "../../src/settings/settingsStore.js";
import { chatCommandLimits, usualSteps, usualThinking } from "../../src/setup/nativeChatDefaults.js";
import { SessionService } from "../../src/session/sessionService.js";
import { runNativeInteractiveSession, type NativeChatOptions } from "../../src/setup/nativeInteractiveSession.js";
import { chatToContinue } from "../../src/setup/nativeChatContinue.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { initWorkspace } from "../../src/workspace.js";
import { THIS_COMPUTER } from "../../src/you/personalFile.js";
import { installLayer } from "../helpers/managedLayer.js";
import { seedChat } from "../helpers/recordedChat.js";
import { asTerminal, flagIn, talk } from "../helpers/terminalChat.js";
import { trustFolderForTest } from "../helpers/trustFolder.js";
import { at, ownHome } from "./home.js";

ownHome();
const CLAUDE = { provider: "anthropic", model: "claude-opus-5", tools: "none" }, OLLAMA = { provider: "ollama", model: "a-model", tools: "none" };
const DEEPSEEK = { provider: "deepseek", model: "deepseek-chat", tools: "none" };
const usual = (typed: Parameters<typeof usualThinking>[1] = {}, ai = CLAUDE) => usualThinking(at.project, typed, ai);
const UNKNOWN = "AMC does not know which levels this model has. Choose one for this chat to try it.";

describe("how hard the AI thinks in a new chat of the terminal", () => {
  test("is the AI's own choice until the person has a usual one", () => {
    expect([usual(), usual({}, OLLAMA)]).toEqual([{ flags: {} }, { flags: {} }]);
    changeSettings(THIS_COMPUTER, { "chat.effort": "high" });
    expect(usual()).toEqual({ flags: { effort: "high" } });
  });

  test("is left alone where the person typed anything about thinking", () => {
    changeSettings(THIS_COMPUTER, { "chat.effort": "high" });
    for (const typed of [{ effort: "low" }, { effort: "auto" }, { thinking: "disabled" }, { reasoningEffort: "low" }, { thinkingBudget: "2048" }]) {
      expect(usual(typed), JSON.stringify(typed)).toEqual({ flags: {} });
      expect(usual(typed, DEEPSEEK), JSON.stringify(typed)).toEqual({ flags: {} });
    }
  });

  test("keeps the thinking of a chat that goes on", () => {
    changeSettings(THIS_COMPUTER, { "chat.effort": "high" });
    for (const typed of [{ session: "a-chat" }, { forkFrom: "a-chat" }]) {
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

  test("uses the chosen DeepSeek level with or without tools", () => {
    expect(usual({}, DEEPSEEK)).toEqual({ flags: {} });
    changeSettings(THIS_COMPUTER, { "chat.effort": "high" });
    expect(usual({}, DEEPSEEK)).toEqual({ flags: { effort: "high" } });
    expect(usual({}, { ...DEEPSEEK, tools: "workspace" })).toEqual({ flags: { effort: "high" } });
  });

  test("comes from the account with the name of the computer account, and from nobody while the accounts cannot be checked", () => {
    changeSettings(THIS_COMPUTER, { "chat.effort": "high" });
    initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
    const { userId } = initUsersConfig({ workspace: at.project, username: userInfo().username, password: randomUUID() }).owner;
    expect(usual()).toEqual({ flags: { effort: "high" } });
    changeSettings(userId, { "chat.effort": "low" });
    expect(usual()).toEqual({ flags: { effort: "low" } });
    writeFileSync(usersConfigPath(at.project), "v: 1\nupdatedTs: 1\nusers: []\n");
    expect(usual()).toEqual({ flags: {} });
  }, 60_000);
});

test("a new chat in the terminal takes the usual numbers, a typed one wins, and a chat that goes on keeps its own", () => {
  initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
  expect(chatCommandLimits(at.project, {})).toEqual({});
  changeSettings(THIS_COMPUTER, { "chat.command-time": 4, "chat.command-output": "32" });
  expect(chatCommandLimits(at.project, {})).toEqual({ commandMinutes: "4", commandOutputKb: "32" });
  expect(chatCommandLimits(at.project, { commandMinutes: "9" })).toEqual({ commandMinutes: "9", commandOutputKb: "32" });
  expect([chatCommandLimits(at.project, { session: "one" }), chatCommandLimits(at.project, { forkFrom: "one" })]).toEqual([{}, {}]);
  expect(chatCommandLimits(at.project, { session: "one" }, { commandMinutes: "2" })).toEqual({ commandMinutes: "2" });
});

test("the steps for one answer are 128, what the person usually wants, what a chat began with, or what is typed", () => {
  const steps = (typed: Parameters<typeof usualSteps>[1] = {}, provider = "anthropic") => usualSteps(at.project, typed, provider);
  expect([steps(), steps({}, "stub"), steps({ maxSteps: "5" })]).toEqual(["128", "2", "5"]);
  changeSettings(THIS_COMPUTER, { "chat.steps": 20 });
  expect([steps(), steps({}, "stub"), steps({ maxSteps: "5" })]).toEqual(["20", "2", "5"]);
  initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
  const began = (rules: string): string => {
    const chat = new SessionService(at.project);
    chat.open({ agentId: "default", harnessVersion: "test", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex(rules) });
    chat.releaseWithoutClosing();
    return chat.sessionId;
  };
  expect([8, 64, 128].map(maxStepsPerTurn => steps({ session: began(JSON.stringify({ maxStepsPerTurn })) }))).toEqual(["8", "64", "128"]);
  expect(steps({ session: began("another fingerprint") })).toBe("8");
}, 60_000);

describe("amc chat", () => {
  asTerminal();
  beforeEach(() => {
    initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
    trustFolderForTest(at.project);
  });

  function recordTurn(earlier: SessionService): void {
    earlier.startTurn({ trigger: "user" });
    earlier.startStep();
    earlier.recordUserMessage("Where did I stop?");
    earlier.recordAssistantBlock({ blockIndex: 0, blockKind: "text", stopReason: "end_turn", content: "Chapter one." });
    earlier.endStep({ stopReason: "end_turn", usage: null });
    earlier.endTurn({ reason: "complete" });
    earlier.sealTurn();
    earlier.releaseWithoutClosing();
  }

  /** What each message told the AI about thinking, and all that the person read. */
  async function chat(answers: readonly string[], more: Partial<NativeChatOptions>): Promise<{ readonly levels: readonly (string | undefined)[]; readonly said: string }> {
    const talked = await talk(runNativeInteractiveSession, at, answers, more);
    return { levels: flagIn(talked, "--effort"), said: talked.said };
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

  test("leaves a chat that is taken up again as it was, and thinks as usual in the next new one", async () => {
    changeSettings(THIS_COMPUTER, { "chat.effort": "high" });
    seedChat(at.project, "earlier", "Before?", "Yes.");
    const { levels } = await chat(["Hello", "/resume", "1", "Again", "/clear", "Something new"], { provider: "anthropic", model: "claude-opus-5" });
    expect(levels).toEqual(["high", undefined, "high"]);
  }, 60_000);

  test("hands on the usual numbers for commands, and a chat that is taken up again keeps its own", async () => {
    changeSettings(THIS_COMPUTER, { "chat.command-time": 5, "chat.command-output": "16" });
    seedChat(at.project, "earlier", "Before?", "Yes.");
    const talked = await talk(runNativeInteractiveSession, at, ["Hello", "/resume", "1", "Again", "/clear", "Something new"], CLAUDE);
    expect(["--command-minutes", "--command-output-kb"].map(flag => flagIn(talked, flag))).toEqual([["5", undefined, "5"], ["16", undefined, "16"]]);
  }, 60_000);

  test("gives an answer 128 steps, and a chat that is taken up again its own number", async () => {
    const earlier = new SessionService(at.project);
    earlier.open({ agentId: "default", harnessVersion: "test", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex(JSON.stringify({ maxStepsPerTurn: 8 })) });
    recordTurn(earlier);
    const talked = await talk(runNativeInteractiveSession, at, ["/status all", "Hello", "/resume", "1", "Again", "/clear", "Something new"], { provider: "anthropic", model: "claude-opus-5" });
    expect(flagIn(talked, "--max-steps")).toEqual(["128", "8", "128"]);
    expect(talked.said).toContain("Limits per question: 128 steps.");
  }, 60_000);

  test("Pro shows the step limit and keeps the resumed chat limit", async () => {
    changeSettings(THIS_COMPUTER, { "look.depth": "pro" });
    seedChat(at.project, "earlier", "Before?", "Yes.");
    const talked = await talk(runNativeInteractiveSession, at, ["Hello", "/resume", "1", "Again", "/clear", "Something new"], { provider: "anthropic", model: "claude-opus-5" });
    expect(flagIn(talked, "--max-steps")).toEqual(["128", "8", "128"]);
    expect(talked.said).toContain("Limits per question: 128 steps.");
  }, 60_000);

  test.each(["--session", "--continue", "--as-begun"])("%s keeps the chat limits for a copy until /new", async which => {
    changeSettings(THIS_COMPUTER, { "chat.steps": 20, "chat.command-time": 5, "chat.command-output": "16", "chat.stop-tokens": 10000, "rules.refusals": 1 });
    seedChat(at.project, "earlier", "Before?", "Yes.", { settings: { ...CLAUDE, maxSteps: "1", commandMinutes: "2", commandOutputKb: "32", stop: "max-tokens:3130 max-turns:9 denials:3" } });
    const start = which === "--as-begun" ? { forkFrom: "earlier", asBegun: true as const }
      : which === "--session" ? { session: "earlier" }
      : await chatToContinue({ log: vi.fn(), error: vi.fn(), fail: vi.fn() }, {}, { workspace: at.project, agentId: "default" });
    expect(start).not.toBeNull();
    const model = which === "--as-begun" ? CLAUDE.model : "claude-sonnet-5";
    const talked = await talk(runNativeInteractiveSession, at, ["/status", "/status all", "Go on", "/new", "New"], { ...CLAUDE, ...start, model });
    expect(flagIn(talked, "--fork-from")).toEqual(["earlier", undefined]);
    expect(flagIn(talked, "--max-steps")).toEqual(["1", "20"]);
    expect(flagIn(talked, "--command-minutes")).toEqual(["2", "5"]);
    expect(flagIn(talked, "--command-output-kb")).toEqual(["32", "16"]);
    expect(talked.runs.map(run => run.flatMap((word, i) => word === "--stop" ? [run[i+1]] : []).sort())).toEqual([
      ["denials:1", "max-tokens:3130", "max-turns:9", "uncounted:about"], ["denials:1", "max-tokens:10000", "uncounted:about"]
    ]);
    expect(talked.said.match(/Limits per question: 1 step\./g)).toHaveLength(2);
    expect(talked.said.match(/max-tokens:3130/g)).toHaveLength(2);
    expect(talked.said.match(/Limits per command: 2 minutes, 32 KB of output\./g)).toHaveLength(2);
  }, 60_000);

  test("a copy going from a local AI to a priced model takes the usual price and the smaller token stop", async () => {
    changeSettings(THIS_COMPUTER, { "chat.stop-usd": 2, "chat.stop-tokens": 10000, "chat.steps": 20, "chat.command-time": 5 });
    seedChat(at.project, "earlier", "Before?", "Yes.", { provider: "ollama", model: "local", settings: { ...OLLAMA, maxSteps: "3", commandMinutes: "2", stop: "max-tokens:13000 max-turns:4" } });
    const copy = { provider: "anthropic", model: "claude-haiku-5-5", session: "earlier" };
    const first = await talk(runNativeInteractiveSession, at, ["Read"], copy);
    expect(flagIn(first, "--max-steps")).toEqual(["3"]);
    expect(first.runs[0]).toEqual(expect.arrayContaining(["max-cost-usd:2", "max-tokens:10000", "max-turns:4"]));
    expect(first.runs[0]).not.toContain("max-tokens:13000");
    const named = await talk(runNativeInteractiveSession, at, ["Read"], { ...copy, maxSteps: "6", commandMinutes: "3", stop: ["max-tokens:16000"] });
    expect(flagIn(named, "--max-steps")).toEqual(["6"]);
    expect(flagIn(named, "--command-minutes")).toEqual(["3"]);
    expect(named.runs[0]).toEqual(expect.arrayContaining(["max-cost-usd:2", "max-tokens:16000", "max-turns:4"]));
    const once = await talk(runNativeInteractiveSession, at, ["Read"], { ...copy, set: ["chat.steps=5", "chat.command-time=1", "chat.stop-tokens=17000"] });
    expect(flagIn(once, "--max-steps")).toEqual(["5"]);
    expect(flagIn(once, "--command-minutes")).toEqual(["1"]);
    expect(once.runs[0]).toEqual(expect.arrayContaining(["max-cost-usd:2", "max-tokens:17000", "max-turns:4"]));
    const fresh = await talk(runNativeInteractiveSession, at, ["Read"], { ...copy, session: undefined, forkFrom: "earlier" });
    expect(flagIn(fresh, "--max-steps")).toEqual(["20"]);
    expect(flagIn(fresh, "--command-minutes")).toEqual(["5"]);
    expect(fresh.runs[0]).toEqual(expect.arrayContaining(["max-cost-usd:2", "max-tokens:10000"]));
    expect(fresh.runs[0]).not.toContain("max-turns:4");
    const later = await talk(runNativeInteractiveSession, at, [], { ...copy, session: undefined, forkFrom: "earlier" });
    const line = later.lines.find(one => one.includes("--fork-from earlier"));
    expect(line).toContain("--max-steps 20");
    expect(line).not.toContain("--as-begun");
  }, 60_000);

  test("a copy after /model keeps its own token stop and takes the price limit for a paid AI", async () => {
    changeSettings(THIS_COMPUTER, { "chat.stop-usd": 2, "chat.stop-tokens": 10000 });
    seedChat(at.project, "earlier", "Before?", "Yes.", { ...OLLAMA, settings: { ...OLLAMA, maxSteps: "3", stop: "max-tokens:3130" } });
    vi.stubGlobal("fetch", async () => Response.json({ data: [], has_more: false }));
    try {
      const result = await talk(runNativeInteractiveSession, at, ["/model anthropic claude-haiku-5-5", "y", "Read"], { ...OLLAMA, session: "earlier" });
      expect(flagIn(result, "--model")).toEqual(["claude-haiku-5-5"]);
      expect(flagIn(result, "--fork-from")).toEqual(["earlier"]);
      expect(flagIn(result, "--max-steps")).toEqual(["3"]);
      expect(result.runs[0]).toEqual(expect.arrayContaining(["max-cost-usd:2", "max-tokens:3130"]));
      expect(result.runs[0]).not.toContain("max-tokens:10000");
    } finally { vi.unstubAllGlobals(); }
  }, 60_000);

  test("leaves the level up to DeepSeek unless the person chose one", async () => {
    const { levels, said } = await chat(["Hello"], { provider: "deepseek", model: "deepseek-chat" });
    expect(levels).toEqual([undefined]);
    expect(said).not.toContain("DeepSeek can think only in a chat that uses a folder.");
  }, 60_000);

  test("sends the chosen level to DeepSeek without a folder", async () => {
    changeSettings(THIS_COMPUTER, { "chat.effort": "high" });
    const { levels, said } = await chat(["Hello"], { provider: "deepseek", model: "deepseek-chat" });
    expect([levels, said.includes("DeepSeek can think only in a chat that uses a folder.")]).toEqual([["high"], false]);
  }, 60_000);
});
