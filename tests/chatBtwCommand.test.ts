/** `/btw` in the terminal chat: a question beside the chat, in a signed copy. Real records, no AI. */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));

import { registerAgentCommands } from "../src/cli-agent-commands.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { resolveLatestSession } from "../src/session/latestSession.js";
import { runNativeInteractiveSession, type NativeChatOptions } from "../src/setup/nativeInteractiveSession.js";
import { listChats } from "../src/setup/nativeInteractiveNavigation.js";
import { initWorkspace } from "../src/workspace.js";
import { withUnsupportedHistory } from "./helpers/refuseChatCopy.js";
import { seedChat } from "./helpers/recordedChat.js";
import { amcEnds, amcPrints, asTerminal, flagIn, talk } from "./helpers/terminalChat.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

asTerminal();
let root = "", at = { project: "", home: "" }, sides = 0;
const isSide = (argv: readonly string[]) => argv.includes("--fork-from");
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "a-passphrase-of-this-test");
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-btw-"))); at = { project: join(root, "project"), home: join(root, "home") };
  vi.stubEnv("AMC_HOME", at.home);
  initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" }); trustFolderForTest(at.project);
  amcPrints(argv => {
    if (!isSide(argv)) return undefined;
    const sessionId = `side-${sides += 1}`;
    seedChat(at.project, sessionId, "What does net mean?", "Without **tax**.", { end: "sealed", parent: argv[argv.indexOf("--fork-from") + 1]! });
    return JSON.stringify({ sessionId, driverStatus: "idle", assistantText: ["earlier words", "Without **tax**."], endings: [{ reason: "complete" }], validation: { status: "not-requested" },
      usage: { requests: 1, totals: { inputTokens: { observedTokens: 1200 }, outputTokens: { observedTokens: 30 } } } });
  });
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const chat = async (lines: string[], more: Partial<NativeChatOptions> = {}) => {
  const talked = await talk(runNativeInteractiveSession, at, lines, { provider: "anthropic", model: "claude-opus-5", session: "old", ...more }), at_ = talked.runs.findIndex(isSide);
  return { ...talked, runs: talked.runs.filter(argv => !isSide(argv)), side: talked.runs[at_], asked: talked.questions[at_] };
};

test("the answer stands between two lines, the chat gets no row, and the next question goes on in it", async () => {
  seedChat(at.project, "old", "The March invoice", "It is twelve net.");
  const before = readNativeSessionEvents(at.project, "old").length;
  const talked = await chat(["/side What does net mean?", "Go on"]);
  expect(flagIn(talked, "--session")).toEqual(["old"]);
  expect(flagIn(talked, "--fork-from")).toEqual([undefined]);
  expect(talked.asked).toBe("What does net mean?");
  expect(talked.side).toEqual(expect.arrayContaining(["--fork-from", "old", "--fork-words", "--tools", "none", "--provider", "anthropic", "--model", "claude-opus-5", "-"]));
  expect(talked.side).not.toContain("--keep-open");
  expect(talked.side!.join(" ")).not.toContain("net mean");
  expect(talked.said).toMatch(/─{60} Without tax\. ─{60} Beside the chat · 1,200 tokens in, 30 out/);
  expect(talked.said).not.toContain("earlier words");
  expect(readNativeSessionEvents(at.project, "old")).toHaveLength(before);
  // `amc chat --continue` takes the chat, not the side question.
  expect(resolveLatestSession({ workspace: at.project, agentId: "default" })).toMatchObject({ ok: true, session: { sessionId: "old" } });
  expect(listChats(at.project, "default").map(one => one.chat.sessionId)).toEqual(["old"]);
}, 60_000);

test("a side question takes the whole chat without tools or just the words for DeepSeek", async () => {
  seedChat(at.project, "old", "The March invoice", "It is twelve net.", { result: "12" });
  const whole = await chat(["/btw What does net mean?"]);
  expect(whole.side).not.toContain("--fork-words");
  expect(whole.side![whole.side!.indexOf("--tools") + 1]).toBe("none");
  const ai = { provider: "deepseek", model: "deepseek-chat" };
  seedChat(at.project, "net", "The March invoice", "It is twelve net.", { result: "12", ...ai });
  const deepseek = await chat(["/btw What does net mean?"], { ...ai, session: "net" });
  expect(deepseek.side).toEqual(expect.arrayContaining(["--fork-from", "net", "--fork-words", "--leave-steps", "--tools", "none", "--provider", "deepseek"]));
  expect(deepseek.said).toContain("what you both wrote, not the steps");
  expect(deepseek.problems).toEqual([]);
  amcEnds(argv => isSide(argv) ? 1 : undefined);
  const failed = await chat(["/btw What does net mean?", "Go on"]);
  expect(failed.problems).toEqual(["The side question got no answer. This chat goes on as it was.", "failed"]);
  expect(failed.questions.at(-1)).toBe("Go on");
}, 60_000);

test("a side question stays here when the answer cannot be copied", async () => {
  seedChat(at.project, "old", "Read it", "x".repeat(40_000));
  const refused = await withUnsupportedHistory(() => chat(["/btw Which part?"]));
  expect(refused.side).toBeUndefined();
  expect(refused.problems).toEqual(["AMC cannot copy this chat yet, so a side question would not know what was said. Ask it in the chat itself, or in a new one (/new).", "failed"]);
}, 60_000);

test("an older answer in the copy never stands in for the answer that did not come", async () => {
  seedChat(at.project, "old", "The March invoice", "It is twelve net.");
  amcPrints(argv => {
    if (!isSide(argv)) return undefined;
    const copy = seedChat(at.project, "empty", "The March invoice", "It is twelve net.", { end: "active", parent: "old" });
    copy.startTurn({ trigger: "user" }); copy.startStep(); copy.recordUserMessage("What does net mean?");
    copy.endStep({ stopReason: "end_turn", usage: null }); copy.endTurn({ reason: "complete" }); copy.sealTurn();
    copy.close({ reason: "completed" }); copy.disposeWithoutClosing();
    return JSON.stringify({ sessionId: "empty", driverStatus: "idle", assistantText: ["It is twelve net."], endings: [{ reason: "complete" }], validation: { status: "not-requested" },
      usage: { requests: 1, totals: { inputTokens: { observedTokens: 12 }, outputTokens: { observedTokens: 0 } } } });
  });
  const talked = await chat(["/btw What does net mean?"]);
  expect(talked.problems).toEqual(["The side question got no answer. This chat goes on as it was.", "failed"]);
  expect(talked.said).not.toMatch(/─{60}/);
}, 60_000);

test("it needs words and a chat", async () => {
  expect((await chat(["/btw Why?"], { session: undefined })).problems).toEqual(["There is no chat yet. Ask something first."]);
  seedChat(at.project, "old", "The March invoice", "It is twelve net.");
  expect((await chat(["/btw", "/fork", "/btw Why?"])).problems).toEqual(["Write the question behind /btw.", "failed",
    "This chat goes on in a copy with your next question. Ask it first.", "failed"]);
}, 60_000);

test("a question on the line of the command is asked first, also with a dash at its beginning, and the chat stays open", async () => {
  vi.spyOn(process, "cwd").mockReturnValue(at.project);
  const typed = async (...words: string[]) => talk(async (_, io) => {
    const program = new Command().enablePositionalOptions().exitOverride();
    registerAgentCommands(program, io);
    await program.parseAsync(["chat", "--provider", "anthropic", "--model", "claude-opus-5", "--credentials-home", at.home, ...words], { from: "user" });
  }, at, ["And tomorrow?"], {});
  vi.stubEnv("ANTHROPIC_API_KEY", "a-key-of-this-test");
  const first = await typed("What", "is due today?");
  expect([first.problems, first.questions]).toEqual([[], ["What is due today?", "And tomorrow?"]]);
  expect(first.said).toContain("you> What is due today?");
  expect(first.runs.flat().join(" ")).not.toContain("due today");
  expect((await typed("--", "-5 degrees: is that cold?")).questions[0]).toBe("-5 degrees: is that cold?");
  expect((await typed()).questions).toEqual(["And tomorrow?"]);
}, 60_000);

test("a side question keeps the context window chosen for this chat", async () => {
  seedChat(at.project, "old", "The March invoice", "It is twelve net.");
  const talked = await chat(["/btw What does net mean?"], { contextWindow: "16000" });
  expect(talked.side).toEqual(expect.arrayContaining(["--context-window", "16000"]));
});
