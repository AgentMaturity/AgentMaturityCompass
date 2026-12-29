/** `/mode` in the terminal chat: four ways of asking, on top of the signed rules of the folder. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));

import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { applyStarterProfile } from "../src/setup/starterProfiles.js";
import * as chatBox from "../src/setup/nativeChatBox.js";
import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { initWorkspace } from "../src/workspace.js";
import { asTerminal, flagIn, talk } from "./helpers/terminalChat.js";
import { seedChat } from "./helpers/recordedChat.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

asTerminal();
let root = "", at = { project: "", home: "" };
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "a-passphrase-of-this-test");
  root = mkdtempSync(join(tmpdir(), "amc-chat-commands-"));
  at = { project: join(realpathSync(root), "project"), home: join(realpathSync(root), "home") };
  vi.stubEnv("AMC_HOME", at.home);
  initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
  trustFolderForTest(at.project);
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); vi.unstubAllEnvs(); });
beforeEach(() => { applyStarterProfile(at.project, "coding", { username: "the-owner", password: "a-long-passphrase-1" }); });
const chat = (lines: string[], more: object = {}) => talk(runNativeInteractiveSession, at, lines, { provider: "anthropic", model: "claude-opus-5", tools: "workspace", ...more });
const planned = ({ runs }: { readonly runs: readonly (readonly string[])[] }): boolean[] => runs.map(argv => argv.includes("--plan"));

test("the four ways, by name and from the list: planning in the same chat, another way of asking in a copy", async () => {
  const talked = await chat(["One", "/mode plan", "Two", "/mode everything", "Three", "/mode", "1", "Four", "/mode usual"]);
  expect(planned(talked)).toEqual([false, true, false, false]);
  expect(flagIn(talked, "--approval-mode")).toEqual(["default", "default", "untrusted", "default"]);
  expect(flagIn(talked, "--session")).toEqual([undefined, "session-1", undefined, undefined]);
  expect(flagIn(talked, "--fork-from")).toEqual([undefined, undefined, "session-1", "session-3"]);
  for (const argv of talked.runs) expect(argv).toContain("--interactive-approvals");
  expect(talked.said).toContain("1. Ask as usual 2. Small changes without a question 3. Plan first, change nothing 4. Ask before everything (now)");
  expect(talked.said).toContain("The signed rules of this folder stay as they are.");
  expect(talked.said).toContain("Nothing was changed.");
}, 90_000);

test("a way that never asks is no word that /mode knows", async () => {
  const words = ["accept-edits", "never", "auto", "off", "yolo", "bypass", "default"];
  const talked = await chat([...words.map(word => `/mode ${word}`), "One"]);
  expect(talked.problems).toEqual(Array(words.length).fill("Type /mode usual, /mode small, /mode plan, /mode everything, or /mode alone for the list."));
  expect(talked.runs[0]).toEqual(expect.arrayContaining(["--approval-mode", "default"]));
}, 60_000);

test("what asks first by a flag of the start stays, and planning still works; without tools there is nothing to ask", async () => {
  const talked = await chat(["/mode everything", "/mode plan", "One"], { approveTools: "READ_ONLY" });
  expect(talked.problems).toEqual(["This chat was started with --approve-tools, so what asks first stays as it is. Start a new chat to change it."]);
  expect(talked.runs[0]).toEqual(expect.arrayContaining(["--approve-tools", "READ_ONLY", "--plan"]));
  expect((await chat(["/mode"], { tools: "none" })).problems[0]).toContain("This chat has no tools for the folder");
}, 60_000);

test("cancelling a copy drops the small changes waiting for that copy", async () => {
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, "");
  seedChat(at.project, "session-1", "One", "Done");
  const talked = await chat(["One", "/fork", "/mode small", "/fork cancel", "/mode", "1"]);
  expect(talked.problems).toEqual([]);
  expect(talked.said).toContain("From your next question on");
  expect(talked.said).toContain("There is no copy any more.");
  expect(talked.said).toContain("Ask as usual (now)");
  expect(talked.said).not.toContain("Small changes without a question (now)");
}, 60_000);

test("a helper mention in delegation mode leaves a file of the same name to the file reader", async () => {
  const agents = join(at.project, ".amc", "agents");
  mkdirSync(agents, { recursive: true });
  for (const name of ["reader", "notes"]) {
    writeFileSync(join(agents, name + ".md"), ["---", "name: " + name, "description: Reviews files", "---", "", "Read carefully."].join("\n"));
  }
  writeFileSync(join(at.project, "notes"), "Check dates");
  const result = await chat(["@reader review @notes"], { delegate: true });
  expect(result.problems).toEqual([]);
  expect(result.questions[0]).toContain("Use the helper reader for this: review @notes");
  expect(result.questions[0]).toContain("Check dates");
  expect(result.questions[0]).not.toContain("the helper notes");
});

test("the mode shortcut takes effect before sending and toggling thoughts keeps the question intact", async () => {
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("SCREEN_READER", undefined);
  const create = chatBox.createChatBox;
  const keyboard = vi.spyOn(chatBox, "createChatBox").mockImplementationOnce(options => {
    const box = create(options);
    let first = true;
    return { ...box, open(words) {
      const opened = box.open(words);
      if (first) {
        first = false;
        expect(options.writing()).toBe("message");
        expect(options.offers().map(row => row.name)).toEqual(expect.arrayContaining(["/mode", "/fleet", "/vault"]));
        expect(options.earlier()).toEqual([]);
        expect(options.takeBack()).toBeUndefined();
        options.steps();
        options.thoughts();
        options.thoughts();
        options.nextWay();
      }
      return opened;
    } };
  });
  try {
    const result = await chat(["Review only"]);
    expect(result.problems).toEqual([]);
    expect(result.questions).toEqual(["Review only"]);
    expect(planned(result)).toEqual([true]);
    expect(result.said).toContain("There is no answer yet. Ask something first.");
    expect(result.said).toContain("Plan first, change nothing, from your next question on");
    expect(result.said).toContain("What the AI thinks shows from now on");
    expect(result.said).toContain("What the AI thinks is hidden");
  } finally {
    keyboard.mockRestore();
  }
});

test.each(["open", "locked", "agent", "regulated"])("/mode small with first approval rules and %s keys or work", async scenario => {
  const { approvalPolicyPath, verifyApprovalPolicySignature } = await import("../src/approvals/approvalPolicyEngine.js");
  const { setMode } = await import("../src/mode/mode.js");
  const { lockVault } = await import("../src/vault/vault.js");
  const { existsSync } = await import("node:fs");
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, "");
  const project = join(root, "first"), path = approvalPolicyPath(project);
  initWorkspace({ workspacePath: project, trustBoundaryMode: "isolated", startingRules: true });
  trustFolderForTest(project);
  if (scenario === "agent") setMode(project, "agent");
  if (scenario === "regulated") mkdirSync(join(project, "amc-control-plans", "regulated-starter"), { recursive: true });
  if (scenario === "locked") {
    lockVault(project);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  }
  expect(existsSync(path)).toBe(false);
  const vault = await import("../src/setup/nativeChatVault.js");
  const unlock = scenario === "locked" ? vi.spyOn(vault, "chatVaultPassphrase").mockResolvedValue(null) : null;
  const result = await talk(runNativeInteractiveSession, { ...at, project }, ["/mode small"],
    { provider: "anthropic", model: "claude-opus-5", tools: "workspace" }).finally(() => unlock?.mockRestore());
  if (scenario === "open") {
    expect(verifyApprovalPolicySignature(project).valid).toBe(true);
    expect(result.said).toContain("From your next question on");
  } else {
    expect.soft(result.said).not.toContain("From your next question on");
    expect([existsSync(path), existsSync(path + ".sig")]).toEqual([false, false]);
  }
});

test("returning from Ask before everything keeps small changes subject to a question", async () => {
  const { standingYesNow } = await import("../src/approvals/standing/grant.js");
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, "");
  seedChat(at.project, "session-1", "One", "Done");
  const result = await chat(["One", "/mode small", "/allowed", "/mode next", "/mode next", "/allowed", "Two"]);
  expect(result.problems).toEqual([]);
  expect(result.said).toContain("Small changes to files run without a question in this chat");
  expect(result.said).toContain("Ask before everything, from your next question on.");
  expect(result.said).toContain("Ask as usual, from your next question on.");
  expect(result.said).toContain("You allowed nothing for this chat alone.");
  expect(result.said.split("The rules of this folder let these run without a question: commands that only look.")).toHaveLength(3);
  expect(standingYesNow(at.project, "session-1")).toEqual([]);
  expect(flagIn(result, "--approval-mode")).toEqual(["default", "default"]);
  for (const argv of result.runs) expect(argv).toContain("--interactive-approvals");
  expect(flagIn(result, "--session")).toEqual([undefined, "session-1"]);
  expect(flagIn(result, "--fork-from")).toEqual([undefined, undefined]);
  expect(result.questions).toEqual(["One", "Two"]);
});

test.each([
  ["accept-edits", "The AI may read this folder and change files in it. AMC asks before a command runs."],
  ["untrusted", "AMC asks before everything that the AI does here, also before it reads."],
  ["refuse", "The AI may read this folder. What needs a yes is not done, and nobody is asked."]
])("the opening words and the first question agree on %s", async (approvalMode, words) => {
  const first = await chat(["Which files are here?"], { approvalMode });
  expect(first.said).toContain(words);
  expect(flagIn(first, "--approval-mode")).toEqual([approvalMode]);
});

async function firstPrompt(visit: (options: chatBox.ChatBoxOptions) => void) {
  const create = chatBox.createChatBox;
  const keyboard = vi.spyOn(chatBox, "createChatBox").mockImplementationOnce(options => {
    const box = create(options);
    return { ...box, open(words) {
      const shown = box.open(words);
      visit(options);
      return shown;
    } };
  });
  try { return await chat([]); } finally { keyboard.mockRestore(); }
}

test.each([
  ["Ctrl+O", "\x0f", "There is no answer yet. Ask something first."],
  ["Ctrl+R", "\x12", "There are no earlier questions yet."]
])("the first prompt explains %s after the person returns to the terminal", async (_shortcut, key, words) => {
  vi.stubEnv("TERM", "xterm");
  const { PassThrough } = await import("node:stream");
  const { createInterface } = await vi.importActual<typeof import("node:readline")>("node:readline");
  const input = new PassThrough(), output = new PassThrough();
  const terminal = createInterface({ input, output, terminal: true });
  const realKeys = vi.spyOn(await import("node:readline"), "createInterface").mockReturnValueOnce(terminal);
  try {
    const first = await firstPrompt(() => {
      terminal.pause();
      expect(input.isPaused()).toBe(true);
      terminal.emit("SIGCONT");
      expect(input.isPaused()).toBe(false);
      input.write(key);
      input.write("/exit\r");
    });
    expect(first.said).toContain(words);
    expect(first.problems).toEqual([]);
    expect(first.runs).toEqual([]);
  } finally {
    realKeys.mockRestore();
    terminal.close();
  }
});

test.each([true, false])("the first question offers the AI menu according to the screen reader choice %s", async reader => {
  vi.stubEnv("TERM", "xterm");
  vi.stubEnv("SCREEN_READER", reader ? "1" : undefined);
  const shown = vi.fn();
  const first = await firstPrompt(box => shown(box.offers().map(row => row.name), box.completes("/mode")));
  expect(first.problems).toEqual([]);
  expect(shown).toHaveBeenCalledExactlyOnceWith(reader ? [] : expect.arrayContaining(["/model", "/mode"]), true);
  expect(first.runs).toEqual([]);
});
