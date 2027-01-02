import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { asTerminal, flagIn, talk } from "./helpers/terminalChat.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";
import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { diff } from "../src/setup/chat-commands/diff.js";
import { worktree } from "../src/setup/chat-commands/worktree.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
import { startingToolsConfig } from "../src/setup/startingRules.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { SessionService } from "../src/session/sessionService.js";
import * as copyFolder from "../src/studio/chatCopyFolder.js";
import { placeInCopy } from "../src/session/chatCopyRow.js";
import { IN_COPY } from "../src/cli/copyOption.js";
import { copyTop } from "../src/toolhub/copyPlaces.js";
import { initWorkspace } from "../src/workspace.js";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));
const { list, make, take, remove, work, left } = vi.hoisted(() => ({
  list: vi.fn(), make: vi.fn(), take: vi.fn(), remove: vi.fn(), work: vi.fn(), left: vi.fn()
}));
vi.mock("../src/toolhub/folderCopy.js", async original => ({ ...await original<object>(), listCopies: list, makeCopy: make }));
vi.mock("../src/toolhub/copyResult.js", async original => ({ ...await original<object>(), workInCopy: work, takeOver: take, removeCopy: remove, onlyInCopy: left }));


asTerminal();
let root: string, workspace: string, home: string;
const garden = { name: "garden", branch: "amc/garden", head: "a".repeat(40) };
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-worktree-")));
  home = join(root, "home");
  workspace = join(root, "project");
  vi.stubEnv("AMC_HOME", home);
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "copy-command");
  initWorkspace({ workspacePath: workspace, startingRules: true, trustBoundaryMode: "isolated" });
  mkdirSync(join(workspace, ".git"));
  trustFolderForTest(workspace);
  list.mockResolvedValue([garden]);
  make.mockResolvedValue(garden);
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); rmSync(root, { recursive: true, force: true }); });
function keptChat() {
  const session = new SessionService(workspace);
  session.open({ agentId: "default", harnessVersion: "1", compositionDigest: "0".repeat(64), policyDigest: "0".repeat(64) });
  placeInCopy(session, "garden");
  session.startTurn({ trigger: "user" });
  session.recordUserMessage("What is here?");
  session.startStep();
  session.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "A menu.", stopReason: "end_turn" });
  session.endStep({ stopReason: "end_turn", usage: null });
  session.endTurn({ reason: "complete" });
  session.sealTurn();
  session.releaseWithoutClosing();
  return session.sessionId;
}

function terminal(more: object = {}) {
  const view = { workspace, agentId: "default", tools: "workspace", sessionId: null, say: vi.fn(), log: vi.fn(),
    servers: { named: [] }, switches: () => [], pick: vi.fn(), question: vi.fn(), change: vi.fn(), ...more };
  return { ...view, run: (words: string) => worktree.run(words, view as unknown as ChatCommandView) };
}

test.each(["--delegate", "--validate=tests", "--preset", "program"])("a chat with %s stays in the project", async option => {
  const chat = terminal(option === "program" ? { servers: { named: ["one"] } } : { switches: () => [option] });
  await expect(chat.run("garden")).rejects.toThrow(/Start amc chat without them/);
  expect(list).not.toHaveBeenCalled();
  expect(chat.change).not.toHaveBeenCalled();
});

test("/worktree says that the agent's own rules leave no copy before it asks for Git", async () => {
  rmSync(join(workspace, ".git"), { recursive: true });
  const own = vi.spyOn(copyFolder, "whyNotInCopy").mockReturnValueOnce("This agent may use files in one folder only, so it cannot work in a copy.");
  try {
    await expect(terminal().run("garden")).rejects.toThrow("This agent may use files in one folder only, so it cannot work in a copy. No copy was made.");
    await expect(terminal().run("garden")).rejects.toThrow(/needs Git/);
  } finally { own.mockRestore(); }
});

test.each([null, "garden", ""])("a choice from the worktree list selects %s", async chosen => {
  const chat = terminal();
  chat.pick.mockResolvedValue(chosen);
  await chat.run("");
  expect(chat.pick).toHaveBeenCalledWith("In which copy?", [{ name: "A new copy", value: "" }, { name: "garden, on the branch amc/garden", value: "garden" }]);
  expect(make).toHaveBeenCalledTimes(chosen === "" ? 1 : 0);
  if (chosen === null) expect(chat.change).not.toHaveBeenCalled();
  else expect(chat.change).toHaveBeenCalledWith({ chat: null, folderCopy: "garden" });
});

test.each(["no", null, "take", "remove"])("the typed reply %s decides a worktree change", async reply => {
  const chat = terminal({ sessionId: keptChat(), switches: () => ["--copy", "garden"] }), action = reply === "remove" ? "remove" : "take";
  chat.question.mockResolvedValue(reply);
  work.mockResolvedValue({ mark: "view", files: [{ path: "menu", kind: "new" }], stays: ["key.pem"] });
  left.mockResolvedValue({ open: [], leftOut: [], since: [], removeMark: "reviewed" });
  take.mockImplementation(async (_place, _mark, _owner, yes) => await yes() ? { files: 1 } : null);
  remove.mockImplementation(async (_place, _owner, yes) => await yes() ? { branch: garden.branch } : null);
  await chat.run(action);
  expect(chat.question).toHaveBeenCalledWith(expect.stringContaining("Type " + action));
  expect(chat.change).toHaveBeenCalledTimes(action === "remove" ? 1 : 0);
  expect(chat.say).toHaveBeenLastCalledWith(expect.stringContaining(action === "remove" ? "branch amc/garden stays" : reply === "take" ? "One file is" : "Nothing was taken over"));
});

test.each([true, false])("/clear starts the next question where the copy still exists (%s)", async exists => {
  if (exists) {
    const top = copyTop(workspace, "garden");
    mkdirSync(top, { recursive: true });
    writeFileSync(join(top, ".git"), "fixture");
    writeFileSync(join(top, "menu.txt"), "garden prices");
  }
  const result = await talk(runNativeInteractiveSession, { project: workspace, home },
    ["/worktree garden", "/clear", "/status", exists ? "Read @menu.txt" : "Hello"],
    { provider: "anthropic", model: "claude-opus-5", tools: "workspace", approvalMode: "default" });
  expect(result.said).toContain(exists ? "This chat works in garden" : "The new chat works in your folder itself");
  expect(flagIn(result, "--copy")).toEqual([exists ? "garden" : undefined]);
  if (exists) expect(result.questions[0]).toContain("garden prices");
});

test("a goal sends no round to a program in the copy even when the project has checks", async () => {
  const { tools } = startingToolsConfig(), top = copyTop(workspace, "garden");
  initToolsConfig(workspace, { tools: { ...tools, allowedTools: [...tools.allowedTools, { name: "bash", actionClass: "WRITE_HIGH" }],
    afterEdits: { checks: [{ id: "test", title: "Test", command: "true", timeoutMs: 20_000 }] } } });
  mkdirSync(top, { recursive: true });
  writeFileSync(join(top, ".git"), "fixture");
  const chat = await talk(runNativeInteractiveSession, { project: workspace, home }, ["/worktree garden", "/goal tests pass"],
    { provider: "anthropic", model: "claude-opus-5", tools: "workspace", approvalMode: "default" });
  expect(chat.said + chat.problems.join(" ")).toContain(IN_COPY);
  expect(chat.runs).toEqual([]);
});

test("starting with a session gives the program the copy of that chat", async () => {
  const top = copyTop(workspace, "garden");
  mkdirSync(top, { recursive: true });
  writeFileSync(join(top, ".git"), "fixture");
  const session = keptChat();
  const chat = await talk(runNativeInteractiveSession, { project: workspace, home }, ["Read the menu"],
    { session, provider: "anthropic", model: "claude-opus-5", tools: "workspace", approvalMode: "default" });
  expect(flagIn(chat, "--session")).toEqual([session]);
  expect(flagIn(chat, "--copy")).toEqual(["garden"]);
});

test("diff names the selected answer or the whole chat when the copy has no file edits", async () => {
  const chat = terminal({ sessionId: keptChat() });
  const view = chat as unknown as ChatCommandView;
  for (const words of ["", "1", "chat"]) {
    await diff.run(words, view);
    expect(chat.log).toHaveBeenLastCalledWith((words === "chat" ? "This chat" : "Answer 1") + " changed no file with AMC's file tools.");
  }
  await expect(diff.run("0", view)).rejects.toThrow(/Type \/diff/);
  const fresh = terminal();
  await diff.run("", fresh as unknown as ChatCommandView);
  expect(fresh.say).toHaveBeenCalledWith("Nothing changed in this chat yet.");
});

test.each(["take", "remove"])("/worktree %s uses the selected copy before a question and after /clear", async action => {
  const top = copyTop(workspace, garden.name);
  mkdirSync(top, { recursive: true });
  writeFileSync(join(top, ".git"), "fixture");
  work.mockResolvedValue({ mark: "first", files: [{ path: "menu", kind: "new" }], stays: [] });
  left.mockResolvedValue({ open: [], leftOut: [], since: ["menu"], taken: ["menu"] });
  take.mockResolvedValue(null);
  remove.mockResolvedValue(null);
  await talk(runNativeInteractiveSession, { project: workspace, home },
    ["/worktree garden", "/worktree " + action, "/clear", "/worktree " + action],
    { provider: "anthropic", model: "claude-opus-5", tools: "workspace", approvalMode: "default" });
  expect((action === "take" ? take : remove).mock.calls.map(args => args[0])).toEqual(Array(2).fill({ workspace, name: garden.name }));
});

test.each([true, false])("opening lines and /status name the recorded copy when present is %s", async present => {
  if (present) {
    const top = copyTop(workspace, "garden");
    mkdirSync(top, { recursive: true });
    writeFileSync(join(top, ".git"), "fixture");
  }
  const result = await talk(runNativeInteractiveSession, { project: workspace, home }, ["/status"],
    { session: keptChat(), provider: "anthropic", model: "claude-opus-5", tools: "workspace", approvalMode: "default" });
  const words = present ? "This chat works in garden, a copy of this folder. It runs no commands there." : "The copy garden is gone, so this chat cannot go on.";
  expect(result.said.split(words).length - 1).toBeGreaterThanOrEqual(2);
  expect(result.runs).toEqual([]);
});

test("making a copy explains where it starts and what happens to open changes", async () => {
  list.mockResolvedValue([]);
  const result = await talk(runNativeInteractiveSession, { project: workspace, home }, ["/worktree garden"],
    { provider: "anthropic", model: "claude-opus-5", tools: "workspace", approvalMode: "default" });
  expect(result.said).toContain("The copy starts from the last commit. Your open changes stay in your folder.");
});

test.each([true, false])("/resume checks the signed copy before continuing when present is %s", async present => {
  if (present) {
    const top = copyTop(workspace, "garden");
    mkdirSync(top, { recursive: true });
    writeFileSync(join(top, ".git"), "fixture");
  }
  const session = keptChat();
  const result = await talk(runNativeInteractiveSession, { project: workspace, home },
    ["/resume " + session, ...(present ? ["Read the menu"] : [])],
    { provider: "anthropic", model: "claude-opus-5", tools: "workspace", approvalMode: "default" });
  if (present) {
    expect(flagIn(result, "--session")).toEqual([session]);
    expect(flagIn(result, "--copy")).toEqual(["garden"]);
  } else {
    expect(result.said + result.problems.join(" ")).toContain("The copy that this chat worked in is gone. Start a new chat.");
    expect(result.runs).toEqual([]);
  }
});

test("the removal question shows every file on one line of its own", async () => {
  const chat = terminal({ switches: () => ["--copy", "garden"] });
  const since = [...Array.from({ length: 20 }, (_, i) => String(i)), "last\nline"];
  left.mockResolvedValue({ open: [], leftOut: [], since, removeMark: "view" });
  remove.mockImplementation(async (_place, _owner, yes) => await yes() ? { branch: garden.branch } : null);
  await chat.run("remove");
  expect(chat.log).toHaveBeenCalledTimes(21);
  expect(chat.log).toHaveBeenLastCalledWith("  last\\nline");
  expect(remove).toHaveBeenCalledWith(expect.objectContaining({ name: "garden" }), undefined, expect.any(Function), "view");
});
