import { existsSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startingToolsConfig } from "../src/setup/startingRules.js";
import { initToolsConfig, loadVerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { initWorkspace } from "../src/workspace.js";
import { expect, onTestFinished, test, vi } from "vitest";
import { createChatClipboard } from "../src/setup/nativeChatClipboard.js";
import { sessionDetailLines, whyNoAnswer } from "../src/setup/nativeChatFailure.js";
import { chatBegun, isPrivateChat, openingOf } from "../src/setup/nativeChatOpening.js";
import { initialPlanMode } from "../src/setup/nativeChatPlanMode.js";
import { copyFlags } from "../src/setup/nativeChatCopies.js";
import { askAboutPlan, planReady } from "../src/setup/nativeChatPlanReady.js";
import { whereItStands } from "../src/setup/whereItStands.js";
import { extensions, load, unload } from "../src/setup/chat-commands/extensions.js";
import { mode } from "../src/setup/chat-commands/mode.js";
import { mayLeaveSteps, turned } from "../src/setup/chat-commands/own.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";

const io = vi.hoisted(() => ({
  spawn: vi.fn(),
  tasks: vi.fn(),
  rows: vi.fn(),
  handed: vi.fn(),
  events: vi.fn(),
  waits: vi.fn(),
  todo: vi.fn(),
  changes: vi.fn(),
  otherSteps: vi.fn(),
  sees: vi.fn(),
  operator: vi.fn(),
  give: vi.fn(),
  standing: vi.fn(),
  end: vi.fn()
}));
// Use the same terminal escape function without loading the interactive question tool.
vi.mock("../src/tools/builtin/askUserTool.js", () => import("../src/utils/terminalEscape.js"));
// On Linux the check of the fence starts a program too. Without an answer of its own a program counts as refused.
vi.mock("node:child_process", async original => ({ ...await original<object>(),
  spawnSync: (...args: unknown[]) => io.spawn(...args) ?? { status: 1, stdout: "", stderr: "" } }));
vi.mock("../src/harness/harnessRows.js", async original => ({ ...await original<object>(), askedBeforeAll: () => true }));
vi.mock("../src/session/requestHeaderMeta.js", async original => ({ ...await original<object>(),
  parseRequestHeaderMeta: () => ({ providerId: "ollama", model: "small", toolSchemaEventId: null })
}));
vi.mock("../src/session/sessionRewindChanges.js", async original => ({
  ...await original<object>(),
  filesTouched: io.changes,
  otherStepsIn: vi.fn().mockReturnValueOnce(1).mockReturnValue(0),
  chatHistory: io.rows,

}));
vi.mock("../src/settings/chatSettings.js", async original => ({ ...await original<object>(), programOptions: (_: unknown, settings: unknown) => settings }));
vi.mock("../src/studio/nativeTaskDescriptors.js", async original => ({ ...await original<object>(),
  NativeTaskDescriptors: class {
    scan = io.tasks;
  }
}));
vi.mock("../src/studio/nativeTaskPrivate.js", async original => ({ ...await original<object>(), isPrivate: (row?: { private: boolean }) => row?.private === true }));
vi.mock("../src/setup/nativeChatInput.js", async original => ({ ...await original<object>(), loadChatSettings: () => null }));
vi.mock("../src/session/readNativeSessionEvents.js", async original => ({ ...await original<object>(), readNativeSessionEvents: io.rows }));
vi.mock("../src/studio/handedOver.js", async original => ({ ...await original<object>(), handedOver: io.handed, sessionWaits: io.waits }));
vi.mock("../src/session/sessionEventHistory.js", async original => ({ ...await original<object>(), loadSessionEventHistory: io.events }));
vi.mock("../src/tools/builtin/todoTool.js", async original => ({ ...await original<object>(), readSessionTodo: io.todo }));
vi.mock("../src/setup/nativeChatHistory.js", async original => ({ ...await original<object>(),
  seesEveryChat: io.sees,
  sentWords: (_: string, row: { text?: string }) => row.text ?? null
}));
vi.mock("../src/setup/nativeInteractiveNavigation.js", async original => ({ ...await original<object>(), when: () => "today" }));
vi.mock("../src/agent/nativeFailureGuidance.js", async original => ({ ...await original<object>(),
  renderNativeRunDiagnostics: () => "diagnostic"
}));
vi.mock("../src/agent/nativeRunUsage.js", async original => ({ ...await original<object>(), renderNativeRunUsage: () => "usage" }));
vi.mock("../src/llm/aiFailures.js", async original => ({ ...await original<object>(),
  recordedAiFailure: (_: boolean, code: string) => (code === "QUOTA" ? "QUOTA" : null),
  aiWords: () => "other"
}));
vi.mock("../src/approvals/approvalEngine.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/approvals/approvalEngine.js")>(), cliInitiator: () => "terminal" }));
vi.mock("../src/approvals/approvalPolicyEngine.js", async original => ({ ...await original<object>(), canCreateFirstApprovalPolicy: () => false }));
vi.mock("../src/approvals/standing/grant.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/approvals/standing/grant.js")>(),
  giveSmallChangesAhead: io.give,
  endYesesOfChat: io.end,
  standingYesNow: io.standing,
  smallChangesAheadRefusal: () => null,
  StandingRefusal: class extends Error {}
}));
vi.mock("../src/vault/operatorContext.js", async original => ({ ...await original<object>(), interactiveOperator: io.operator, operatorRefusalText: () => "no operator" }));
const root = process.env.AMC_HOME!;

test("clipboard uses private numbered files on a local Mac and closes them with the chat", () => {
  expect(createChatClipboard({}, "linux").picture()).toContain("AMC finds no clipboard here.");
  expect(createChatClipboard({ SSH_TTY: "tty" }, "darwin").picture()).toContain("another computer");
  expect(io.spawn).not.toHaveBeenCalled();
  const clipboard = createChatClipboard({ OPENAI_API_KEY: "fixture" }, "darwin");
  io.spawn.mockImplementationOnce((_: string, args: string[]) => {
    writeFileSync(args[1]!, "unfinished");
    return { status: 1 };
  }).mockImplementation((_: string, args: string[]) => {
    writeFileSync(args[1]!, "sample");
    return { status: 0 };
  });
  try {
    expect(clipboard.picture()).toContain("no picture");
    expect(existsSync(io.spawn.mock.calls[0]?.[1][1])).toBe(false);
    expect(clipboard.picture()).toMatchObject({ name: "clipboard-1.png" });
    if (process.platform !== "win32") expect(statSync(io.spawn.mock.calls[1]?.[1][1]).mode & 0o777).toBe(0o600);
    expect(clipboard.picture()).toMatchObject({ name: "clipboard-2.png" });
    expect(io.spawn.mock.calls[1]?.[2].env.OPENAI_API_KEY).toBeUndefined();
  } finally {
    clipboard.close();
  }
  expect(existsSync(io.spawn.mock.calls[1]?.[1][1])).toBe(false);
});

test("a private page chat never becomes a terminal copy and a model switch keeps only compatible choices", () => {
  const task = {
    taskId: "page",
    sessionId: "s",
    provider: "ollama",
    model: "local",
    tools: "workspace",
    maxSteps: 4,
    maxTokens: 10,
    way: "ask-all",
    settings: { stop: ["end", "done"], autoCompact: false, temperature: 0 },
    mcp: [{ id: "docs", sha256: "digest" }]
  };
  io.tasks
    .mockReturnValueOnce([{ ...task, private: true }])
    .mockReturnValueOnce([{ ...task, private: true }])
    .mockReturnValue([task]);
  expect(isPrivateChat(root, "s")).toBe(true);
  expect(() => chatBegun(root, "page")).toThrow("private");
  expect(openingOf({ workspace: root, session: "page" }, root)).toMatchObject({
    copy: true,
    options: { forkFrom: "s", approvalMode: "untrusted" },
    saved: {
      model: "local",
      maxSteps: "4",
      temperature: "0",
      autoCompact: false,
      stop: "end done",
      servers: [{ name: "docs", sha256: "digest" }]
    }
  });
  const next = openingOf({ workspace: root, session: "page", provider: "other", tools: "none" }, root);
  expect(next.saved).not.toHaveProperty("model");
  expect(next.options.approvalMode).toBeUndefined();
  expect(next.saved?.tools).toBe("workspace");
});

test("a terminal resume falls back to the latest header and keeps asking before work", () => {
  io.tasks.mockReturnValue([]);
  io.rows.mockReturnValue([{ event_type: "request/header", meta_json: "{}" }]);
  expect(openingOf({ workspace: root, session: "s" }, root)).toMatchObject({
    copy: false,
    options: { approvalMode: "untrusted" },
    saved: { provider: "ollama", model: "small", tools: "none" }
  });
  expect(openingOf({ workspace: root, forkFrom: "s" }, root).saved).toBeNull();
  expect(openingOf({ workspace: root, forkFrom: "s", asBegun: true }, root)).toMatchObject({ options: { forkFrom: "s", approvalMode: "untrusted" }, saved: { tools: "none" } });
  io.rows.mockImplementation(() => {
    throw new Error("unreadable");
  });
  expect(chatBegun(root, "s")).toMatchObject({ settings: null, asks: {} });
});

test("failure guidance follows the ending code and never repeats service response text or URL credentials", () => {
  const summary = {
    diagnostics: [
      null,
      ...["QUOTA", "EMPTY_RESPONSE", "MODEL_UNAVAILABLE", "UNKNOWN"].map((code) => ({ turn: 1, ...(code === "MODEL_UNAVAILABLE" ? { asked: { provider: "ollama", model: "small" } } : {}), guidance: { code, summary: "private" } })),
      { turn: 2, origin: "https://pat:password@local.example/path", guidance: { code: "TRANSPORT" } },
      { turn: 3, origin: "https://local.example/path", guidance: { code: "FAILED" } }
    ]
  } as unknown as Parameters<typeof whyNoAnswer>[0];
  expect(whyNoAnswer(summary, 1, "QUOTA")).toContain("/model");
  expect(whyNoAnswer(summary, 1, "QUOTA")).not.toContain("private");
  expect(whyNoAnswer(summary, 1, "EMPTY_RESPONSE")).toContain("no answer");
  expect(whyNoAnswer(summary, 1, "MODEL_UNAVAILABLE")).toContain("does not know");
  expect(whyNoAnswer(summary, 1, null)).toBeNull();
  expect(whyNoAnswer(summary, 2, null)).toContain("https://local.example.");
  expect(whyNoAnswer(summary, 2, null)).not.toContain("password");
  expect(whyNoAnswer(summary, 3, null)).toBeNull();
  expect(whyNoAnswer(summary, 4, null)).toBeNull();
  expect(sessionDetailLines(summary).at(-1)).toContain("unavailable");
});

test("recap respects visibility and distinguishes unreadable data from zero changes", () => {
  io.rows.mockReturnValue([]);
  io.events.mockClear(); // the first line of a chat that goes on also reads the record, for its name
  io.sees.mockReturnValueOnce(false).mockReturnValue(true);
  expect(whereItStands(root, "c")).toBeNull();
  expect(io.events).not.toHaveBeenCalled();
  io.events.mockReturnValue({ events: [{ ts: 0, text: "last" }, { ts: 5 }] });
  io.rows.mockReturnValue([]);
  const written = [{ beforeSha256: "a", afterSha256: "b" }];
  io.changes.mockReturnValue(new Map([["one", written], ["two", written], ["three", [...written, { beforeSha256: "b", afterSha256: "a" }]]]));
  io.todo.mockReturnValue({ items: [{ status: "completed" }, { status: "open" }] });
  io.waits.mockReturnValue("plan");
  expect(whereItStands(root, "c", 14400000)).toMatchObject({
    away: true,
    line: expect.stringMatching(/last.*2 files changed, 1 file is as it was before this chat.*not counting commands and helpers.*1 of 2 steps is left.*plan waits/)
  });
  io.changes.mockImplementationOnce(() => {
    throw new Error();
  });
  io.todo.mockImplementationOnce(() => {
    throw new Error();
  });
  expect(whereItStands(root, "c", 1)?.line).toMatch(/cannot say.*cannot check/);
  io.changes.mockReturnValue(new Map());
  io.todo.mockReturnValue(null);
  expect(whereItStands(root, "c", 1)?.line).toContain("No file changed");
});

test("only explicit acceptance leaves planning, and unreadable plans remain blocked", async () => {
  io.rows.mockReturnValue([]);
  io.handed.mockReturnValueOnce({ kind: "question" }).mockReturnValue({ kind: "plan", text: "Run tests" });
  const end = { turn: 1, reason: "done" };
  expect(planReady(root, "s", undefined)).toBeNull();
  expect(planReady(root, "s", end)).toBeNull();
  const plan = planReady(root, "s", end)!;
  const question = vi.fn(),
    chat = { log: vi.fn(), columns: null, question };
  question.mockResolvedValueOnce("2").mockResolvedValueOnce(" revise ").mockResolvedValueOnce("3").mockResolvedValue("1");
  expect(await askAboutPlan(plan, false, chat)).toEqual({ planMode: true, next: "revise" });
  expect(await askAboutPlan(plan, false, chat)).toEqual({ planMode: true });
  expect(await askAboutPlan(plan, false, chat)).toEqual({ planMode: false, next: "Do this plan." });
  io.handed.mockReturnValue({ kind: "plan" });
  expect(await askAboutPlan(planReady(root, "s", end)!, true, chat)).toEqual({ planMode: true });
  expect(question).toHaveBeenCalledTimes(4);
});

function terminal() {
  const add = { load: vi.fn(), unload: vi.fn(), list: vi.fn(), inspect: vi.fn(), listCommands: vi.fn() };
  const own = {
    extensions: add,
    goOnWith: vi.fn(),
    small: { waits: false, wait: vi.fn() },
    asking: { mode: "default", refusal: null },
    plan: { on: false, refusal: null as string | null },
    openVault: vi.fn()
  };
  const say = vi.fn(),
    question = vi.fn(),
    change = vi.fn();
  const view = {
    workspace: root,
    servers: { now: [] },
    sessionId: "c",
    tools: "workspace",
    switches: () => [],
    own,
    question,
    change,
    say,
    error: say,
    log: say,
    amc: async () => ({ code: 0, stdout: "Plugins" }),
    pick: async () => "addon"
  } as unknown as ChatCommandView;
  return { view, say, question, change, own, add };
}

test("copy consent is needed only when steps stay behind, and a refusal is visible", async () => {
  const { view, question, say, own } = terminal();
  question.mockResolvedValueOnce(null).mockResolvedValue("YES");
  const agree = mayLeaveSteps(view);
  expect(await agree(false)).toBe(true);
  expect(await agree(true)).toBe(false);
  expect(await agree(true)).toBe(true);
  own.goOnWith.mockRejectedValue(new Error("locked\x1b"));
  expect(await turned(view.own, {}, say)).toBe(false);
  expect(say).toHaveBeenCalledWith("locked\\u001b");
});

test("mode gives the next stricter choice first and requires an operator for small changes", async () => {
  const { view, say, change, own } = terminal();
  io.standing.mockReturnValue([]);
  io.operator.mockReturnValueOnce({ ok: false }).mockReturnValue({ ok: true });
  await mode.run("next", view);
  expect(change).toHaveBeenCalledWith({ plan: true });
  await mode.run("small", view);
  expect(say).toHaveBeenCalledWith(expect.stringContaining("no operator"));
  expect(io.give).not.toHaveBeenCalled();
  io.give.mockResolvedValue({ until: "2026-12-27T00:00:00Z" });
  await mode.run("small", view);
  expect(own.openVault).toHaveBeenCalled();
  expect(say).toHaveBeenCalledWith(expect.stringContaining("still ask"));
  await mode.run("small", { ...view, sessionId: null });
  const pending = own.small.wait.mock.calls.at(-1)?.[0] as (id: string) => Promise<void>;
  await pending("first");
  expect(io.give).toHaveBeenLastCalledWith(root, expect.objectContaining({ sessionId: "first" }), expect.anything());
  io.standing.mockReturnValue([{ record: { covers: "small-changes" } }]);
  await mode.run("usual", view);
  expect(io.end).toHaveBeenCalledWith(root, "c", "terminal", ["small-changes", "commands"]);
  own.goOnWith.mockResolvedValue(true);
  await mode.run("everything", view);
  expect(own.goOnWith).toHaveBeenCalledWith({ approvalMode: "untrusted" }, expect.any(Function));
});

test("extensions list commands by add-on and report rejected loads and missing names", async () => {
  const { view, say, add, question } = terminal();
  add.inspect.mockReturnValueOnce([]).mockReturnValue([{ id: "addon" }, { id: "other" }]);
  add.listCommands.mockReturnValue([{ extensionId: "addon", name: "help" }]);
  await extensions.run("", view);
  await extensions.run("", view);
  expect(say).toHaveBeenCalledWith("- addon: /help");
  question.mockResolvedValue(null);
  await load.run("", view);
  expect(add.load).not.toHaveBeenCalled();
  add.load
    .mockImplementationOnce(() => {
      throw new Error("signature");
    })
    .mockReturnValue({ id: "addon", manifestDigest: "abc" });
  await load.run("bad", view);
  await load.run("ok", view);
  expect(say).toHaveBeenCalledWith("signature");
  expect(say).toHaveBeenCalledWith(expect.stringContaining("abc"));
  add.list.mockReturnValueOnce([]).mockReturnValue([{ id: "addon" }]);
  add.unload.mockReturnValueOnce(false).mockReturnValue(true);
  await unload.run("", view);
  await unload.run("missing", view);
  await unload.run("", view);
  expect(add.unload).toHaveBeenLastCalledWith("addon");
  expect(say).toHaveBeenLastCalledWith(expect.stringContaining("recorded stays"));
});

test("the mode picker marks the current choice and a cancelled choice changes nothing", async () => {
  const { view, say, own, change } = terminal();
  io.standing.mockReturnValue([]);
  const pick = vi.fn().mockResolvedValue(null);
  await mode.run("", { ...view, pick });
  expect(pick.mock.calls[0]![1]).toContainEqual(expect.objectContaining({ name: expect.stringContaining("(now)") }));
  expect(say).toHaveBeenCalledWith("Nothing was changed.");
  await mode.run("missing", view);
  expect(say).toHaveBeenCalledWith(expect.stringContaining("/mode usual"));
  own.plan.refusal = "Planning unavailable";
  await mode.run("plan", view);
  expect(say).toHaveBeenCalledWith("Planning unavailable");
  expect(change).not.toHaveBeenCalled();
});

import { asKnown, FIRST_KEYS } from "../src/setup/nativeChatKeys.js";

test.each([
  ["linux", { WAYLAND_DISPLAY: "wayland-0" }, "wl-paste"],
  ["linux", { DISPLAY: ":0" }, "xclip"],
  ["win32", { SystemRoot: "C:\\Windows" }, "powershell.exe"]
] as const)("the clipboard uses %s with %j and removes its picture", (platform, env, program) => {
  const clipboard = createChatClipboard(env, platform);
  io.spawn.mockReset().mockImplementationOnce((_: string, _args: string[], opts: { env: { AMC_PICTURE: string }; stdio: [string, number | string] }) => {
    writeFileSync(typeof opts.stdio[1] === "number" ? opts.stdio[1] : opts.env.AMC_PICTURE, "picture");
    return { status: 0 };
  });
  try {
    expect(clipboard.picture()).toMatchObject({ name: "clipboard-1.png" });
    expect(io.spawn.mock.calls[0]![0].endsWith(program)).toBe(true);
  } finally { clipboard.close(); }
  expect(existsSync(io.spawn.mock.calls[0]![2].env.AMC_PICTURE)).toBe(false);
});

test("the chosen picture key replaces the terminal key and the step key can move too", () => {
  const own = { picture: "alt+p", steps: "ctrl+k" };
  expect(asKnown({ name: "p", meta: true }, { ...FIRST_KEYS, own })).toEqual({ name: "v", ctrl: true });
  expect(asKnown({ name: "v", ctrl: true }, { ...FIRST_KEYS, own })).toBeNull();
  expect(asKnown({ name: "k", ctrl: true }, { ...FIRST_KEYS, own })).toEqual({ name: "o", ctrl: true });
  expect(asKnown({ name: "o", ctrl: true }, { ...FIRST_KEYS, own })).toBeNull();
});

test("a browser chat goes on at the terminal with the same limits and read-only helpers", async () => {
  const { withHelpers } = await import("../src/setup/nativeChatProfile.js");
  io.tasks.mockReturnValue([{ taskId: "page", sessionId: "talk", provider: "ollama", model: "local", tools: "workspace",
    maxSteps: 5, maxTokens: 100, settings: { "chat.helpers": true, "chat.helpers.at-once": 2, "chat.helpers.minutes": 4 } }]);
  const next = openingOf({ workspace: root, session: "page" }, root);
  expect(next).toMatchObject({ copy: true, options: { forkFrom: "talk" }, saved: { helpers: "2 4" } });
  expect(withHelpers(["--no-delegate"], next.saved!.helpers)).toEqual(["--delegate", "--delegate-provider=in-process",
    "--max-delegation-depth=1", "--max-active-children=2", "--delegate-scope=READ_ONLY", "--delegate-stop=timeout-ms:240000"]);
});

test.each(["claude", "none", "only"])("a browser copy keeps the selected provider and tool limits (%s)", choice => {
  io.tasks.mockReturnValue([{ taskId: "page", sessionId: "s", provider: "anthropic", model: "claude-local",
    tools: "workspace", maxSteps: 4, maxTokens: 128, settings: { temperature: 0, stop: ["end"] } }]);
  const flags = choice === "claude" ? { provider: "claude" } : choice === "none" ? { provider: "ollama", tools: "none" as const }
    : { provider: "ollama", onlyTools: "fs_read" };
  const next = openingOf({ workspace: root, session: "page", ...flags }, root);
  expect(next.options).toMatchObject({ ...flags, forkFrom: "s" });
  expect(next.saved?.stop).toBe("end");
  if (choice === "claude") expect(next.saved).toMatchObject({ model: "claude-local", temperature: "0" });
  else {
    expect(next.saved).not.toHaveProperty("model");
    expect(next.saved).not.toHaveProperty("temperature");
  }
});

test("a failure without an AI name gives general advice even after a named request", () => {
  const code = "MODEL_UNAVAILABLE";
  const line = whyNoAnswer({
    sessionId: "talk", driverStatus: "failed", assistantText: [], endings: [{ turn: 2, reason: "error" }],
    diagnostics: [
      { turn: 1, asked: { provider: "ollama", model: "small" }, guidance: { code } },
      { turn: 2, guidance: { code } }
    ]
  }, 2, code);
  expect(line).toContain("The provider said the requested model does not exist or is not available to this account.");
  expect(line).toContain("Check the model name");
  expect(line).not.toContain("does not know");
});

function pageWithTools() {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-page-tools-")));
  onTestFinished(() => rmSync(workspace, { recursive: true, force: true }));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated", startingRules: true });
  const { digestSha256: toolsDigest, config } = loadVerifiedToolsConfigSnapshot(workspace);
  const page = { taskId: "page", sessionId: "talk", principalId: "studio-test:owner", agentId: "default",
    provider: "ollama", model: "local", tools: "workspace", toolsDigest, maxSteps: 5, maxTokens: 100, way: "ask-all",
    settings: { commandMinutes: 3, commandOutputKb: 64, temperature: 0, stop: ["end"], autoCompact: false },
    mcp: [{ id: "project:docs", sha256: "a".repeat(64) }] };
  const choose = (toolNames: string[]) => io.tasks.mockReturnValue([{ ...page, toolNames }]);
  choose(["fs.read", "ls"]);
  return { workspace, choose, all: config!.tools.allowedTools.map(tool => tool.name) };
}

test.each(["ollama", "anthropic"])("a page chat with selected file tools keeps them in a terminal copy with %s", provider => {
  const { workspace } = pageWithTools();
  const typed = { workspace, session: "page", provider };
  const copy = openingOf(typed, workspace);
  expect(copy).toMatchObject({ copy: true, options: { approvalMode: "untrusted", forkFrom: "talk", provider } });
  const limits = { tools: "workspace", onlyTools: "fs.read,ls", maxSteps: "5", commandMinutes: "3", commandOutputKb: "64",
    stop: "end", servers: [{ name: "project:docs", sha256: "a".repeat(64) }] };
  const kept = { ...limits, provider: "ollama", model: "local", temperature: "0", autoCompact: false };
  expect(copy.saved).toEqual(provider === "ollama" ? { ...kept, maxTokens: "100" } : limits);
  expect(copy.written).toBe(provider === "ollama" ? undefined : true);
  const other = openingOf({ ...typed, model: "other" }, workspace);
  expect(other.saved).toEqual(provider === "ollama" ? kept : limits);
  expect(other.written).toBe(true);
  const withoutTools = openingOf({ ...typed, tools: "none" }, workspace);
  expect(withoutTools.options.tools).toBe("none");
  expect(withoutTools.saved?.onlyTools).toBeUndefined();
});

test("a page chat keeps its OpenAI route and effort when a different model takes the words", () => {
  io.tasks.mockReturnValue([{ taskId: "page", sessionId: "s", provider: "openai-responses", model: "gpt-5",
    tools: "none", maxSteps: 4, maxTokens: 128, settings: { reasoningEffort: "high" } }]);
  const start = { workspace: root, session: "page", provider: "openai" };
  const same = openingOf(start, root);
  expect(same.options.provider).toBe("openai-responses");
  expect(same.saved).toMatchObject({ reasoningEffort: "high", maxTokens: "128" });
  expect(same.written).toBeUndefined();
  const next = openingOf({ ...start, model: "gpt-5.2" }, root);
  expect(next).toMatchObject({ options: { provider: "openai-responses", model: "gpt-5.2" },
    saved: { reasoningEffort: "high" }, written: true, copy: true });
  expect(next.saved?.maxTokens).toBeUndefined();
  expect(openingOf({ ...start, provider: "ollama" }, root).saved?.reasoningEffort).toBeUndefined();
});

test("a copy takes finished answers and restores plan mode from the latest turn", () => {
  const row = (turn: number, audit = false) => ({ event_type: audit ? "audit" : "turn/start", meta_json: JSON.stringify({
    amcSession: { v: 1, sessionId: "chat", seq: turn, prevSessionEventHash: "", turn, step: null, synthetic: false, surface: { op: "none" } },
    ...(audit ? { auditType: "NATIVE_PLAN_MODE" } : {})
  }) });
  const planned = [row(1), row(1, true)];
  io.rows.mockReturnValue(planned);
  const copy = { forkFrom: "chat" };
  expect(initialPlanMode(root, copy, null)).toEqual({ on: true, restored: true });
  expect(initialPlanMode(root, { ...copy, plan: false }, null)).toEqual({ on: false, restored: false });
  io.rows.mockReturnValue([...planned, row(2)]);
  expect(initialPlanMode(root, copy, null)).toEqual({ on: false, restored: false });
  expect(copyFlags("whole")).toEqual(["--fork-finished"]);
  expect(copyFlags("words")).toEqual(["--fork-finished", "--fork-words"]);
  expect(copyFlags("written")).toEqual(["--fork-finished", "--fork-words", "--leave-steps"]);
});

test("a page chat keeps only selected tools still on the signed list", () => {
  const { workspace, choose, all } = pageWithTools();
  const saved = () => chatBegun(workspace, "page").settings;
  expect(saved()?.onlyTools).toBe("fs.read,ls");
  choose(all);
  expect(saved()?.onlyTools).toBeUndefined();
  const { tools } = startingToolsConfig();
  const { sigPath } = initToolsConfig(workspace, { tools: { ...tools, allowedTools: tools.allowedTools.filter(tool => tool.name !== "ls") } });
  choose(["fs.read", "ls"]);
  expect(saved()?.onlyTools).toBe("fs.read");
  choose(["ls"]);
  expect(saved).toThrow("None of the tools");
  choose(["fs.read"]);
  writeFileSync(sigPath, "invalid");
  expect(loadVerifiedToolsConfigSnapshot(workspace).signatureValid).toBe(false);
  expect(saved()?.onlyTools).toBeUndefined();
});
