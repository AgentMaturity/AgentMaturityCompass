/** `/model` in the terminal chat: another AI from a list or by its name, in a copy of the chat. Real records, no AI. */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));

import { chatCopyFor, nothingWasSent } from "../src/setup/nativeChatCopies.js";
import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { applyStarterProfile } from "../src/setup/starterProfiles.js";
import { NativeTaskDescriptors, nativeTaskId, type NativeTaskDescriptor } from "../src/studio/nativeTaskDescriptors.js";
import { initWorkspace } from "../src/workspace.js";
import { withUnsupportedHistory } from "./helpers/refuseChatCopy.js";
import { seedChat } from "./helpers/recordedChat.js";
import { amcEnds, amcPrints, asTerminal, flagIn, talk } from "./helpers/terminalChat.js";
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
const asked: string[] = [];
beforeEach(() => {
  asked.length = 0;
  for (const name of ["OPENAI", "GEMINI", "MISTRAL", "XAI", "GROQ", "OPENROUTER", "TOGETHER", "FIREWORKS"]) vi.stubEnv(`${name}_API_KEY`, "");
  vi.stubEnv("ANTHROPIC_API_KEY", "a-key-of-this-test"); vi.stubEnv("DEEPSEEK_API_KEY", "a-key-of-this-test");
  // Claude answers, DeepSeek does not, Ollama runs here, the other programs do not.
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(new URL(url).host);
    if (url.includes("anthropic")) return Response.json({ data: ["claude-opus-5", "claude-sonnet-5"].map(id => ({ type: "model", id, display_name: id, created_at: "2026-01-01T00:00:00Z" })), has_more: false });
    if (url.includes("11434")) return Response.json({ models: [{ name: "small:4b", model: "small:4b", details: { format: "gguf" } }] });
    throw new TypeError("fetch failed");
  });
});
afterEach(() => { vi.unstubAllGlobals(); });
const seed = (id: string, more: Parameters<typeof seedChat>[4] = {}) => seedChat(at.project, id, "Explain rust", "Rust is", more);
const chat = (lines: string[], more: object = {}) => talk(runNativeInteractiveSession, at, lines, { provider: "anthropic", model: "claude-opus-5", ...more });

test("/model lists the AIs of each company with a key and of this computer, and says which company does not answer", async () => {
  const talked = await chat(["/model", "1", "Hello"]);
  expect(flagIn(talked, "--model")).toEqual(["claude-sonnet-5"]);
  expect(talked.said).toContain("This chat goes to claude-opus-5 (Anthropic) now.");
  expect(talked.said).toContain("1. claude-sonnet-5 · Anthropic 2. small:4b · Ollama");
  expect(talked.said).not.toContain("3. ");
  expect(talked.said).toContain("AMC could not read the list of models from DeepSeek.");
  expect(asked).not.toContain("api.mistral.ai");
}, 60_000);

test("nobody is asked for a list before the person opens it, and the AIs of the last chats stand first", async () => {
  await chat(["Hello", "/status"]);
  expect(asked).toEqual([]);
  seed("local", { provider: "ollama", model: "small:4b" });
  expect((await chat(["/model", ""])).said).toContain("1. small:4b · Ollama 2. claude-sonnet-5 · Anthropic");
}, 60_000);

test("another company gets the chat only after a yes, in a copy of the words, with its own key and limits", async () => {
  seed("old", { thought: "Let me think" });
  const start = { session: "old", effort: "high", maxTokens: "77" };
  const no = await chat(["/model deepseek deepseek-v4-flash", "", "Go on"], start);
  expect(no.said).toContain("Nothing was changed.");
  expect(flagIn(no, "--provider")).toEqual(["anthropic"]);
  expect(flagIn(no, "--session")).toEqual(["old"]);
  const yes = await chat(["/model deepseek deepseek-v4-flash", "y", "Go on"], start);
  expect(flagIn(yes, "--provider")).toEqual(["deepseek"]);
  expect(flagIn(yes, "--credential")).toEqual(["DEEPSEEK_API_KEY"]);
  expect(flagIn(yes, "--fork-from")).toEqual(["old"]);
  expect(yes.runs[0]).toContain("--fork-words");
  expect(flagIn(yes, "--effort")).toEqual([undefined]);
  expect(flagIn(yes, "--max-tokens")).not.toEqual(["77"]);
}, 60_000);

test("without a saved key, with a name in two words, or without consent to leave tool steps behind, nothing changes", async () => {
  seed("long", { result: "x".repeat(40_000) });
  const talked = await chat(["/model mistral mistral-large-latest", "/model two words", "/model ollama small:4b", "", "Go on"], { session: "long" });
  expect(talked.problems).toEqual(["No key for Mistral is saved. This command saves it: amc credentials set MISTRAL_API_KEY",
    "A name of an AI has no spaces. For another company, type its name first: /model mistral mistral-large-latest."]);
  expect(chatCopyFor(at.project, "long", { provider: "anthropic", tools: "workspace" })).toBe("whole");
  expect(chatCopyFor(at.project, "long", { provider: "ollama", tools: "workspace", written: true })).toBe("written");
  expect(() => chatCopyFor(at.project, "long", { provider: "ollama", tools: "workspace" })).toThrow("Ollama cannot take over the steps of another AI. Nothing was changed.");
  expect(talked.said).toContain("Nothing was changed.");
  expect(talked.runs[0]).toEqual(expect.arrayContaining(["--model", "claude-opus-5", "--session", "long"]));
}, 60_000);

test("a chat with unsupported history keeps its model and effort", async () => {
  seed("long", { result: "x".repeat(40_000) });
  const talked = await withUnsupportedHistory(() => chat(["/model claude-sonnet-5", "/effort low", "Go on"], { session: "long" }));
  expect(talked.problems).toEqual(Array<string>(2).fill("AMC cannot copy this chat yet. A part of it cannot go along: for example sound, a picture that this AI did not answer, or a step that only its own AI can read. Nothing was changed. /new starts a new chat, there every AI can be chosen."));
  expect(talked.runs[0]).toEqual(expect.arrayContaining(["--model", "claude-opus-5", "--session", "long"]));
}, 60_000);

test("a copy for another model and effort keeps tool steps with a long result", async () => {
  seed("long", { result: "x".repeat(40_000) });
  const talked = await chat(["/model claude-sonnet-5", "/effort low", "Go on"], { session: "long" });
  expect(flagIn(talked, "--model")).toEqual(["claude-sonnet-5"]);
  expect(flagIn(talked, "--effort")).toEqual(["low"]);
  expect(flagIn(talked, "--fork-from")).toEqual(["long"]);
  expect(talked.runs[0]).not.toContain("--fork-words");
}, 60_000);

/** A chat of the page with one answer. */
function pageChat(more: Pick<Partial<NativeTaskDescriptor>, "settings" | "model" | "tools"> = {}): { readonly taskId: string; readonly sessionId: string } {
  applyStarterProfile(at.project, "coding", { username: "owner", password: randomUUID() });
  const sessionId = randomUUID(), principalId = "session:LOCAL_USER:owner", clientRequestId = randomUUID();
  const store = new NativeTaskDescriptors(at.project), taskId = nativeTaskId(principalId, clientRequestId), now = Date.now();
  seed(sessionId, { result: "a result", thought: "a thought" });
  store.lock(() => store.write({ kind: "amc/studio-native-task/v1", taskId, principalId, agentId: "default", demo: false,
    sessionId, provider: "anthropic", model: "claude-opus-5", tools: "workspace", toolsDigest: "a".repeat(64), maxSteps: 4,
    maxTokens: 256, createdAt: now, updatedAt: now, revision: 1, pendingTurn: false, closed: false,
    submissions: [{ clientRequestId, bodyHash: "b".repeat(64), revision: 1 }], ...more }));
  return { taskId, sessionId };
}

test("a page chat with a limit in dollars goes on without it on this computer, and an AI elsewhere without a price gets nothing", async () => {
  const paid = { model: "claude-haiku-5-5" }, { taskId, sessionId } = pageChat({ ...paid, settings: { "chat.stop-usd": 2, "chat.stop-tokens": 20_000 } }), start = { session: taskId, tools: "none" };
  const stops = ({ runs }: Awaited<ReturnType<typeof chat>>) => runs.map(run => run.flatMap((word, at) => word === "--stop" ? [run[at + 1]] : []));
  expect(stops(await chat(["Go on"], { ...start, ...paid }))).toEqual([["max-cost-usd:2", "max-tokens:20000", "uncounted:about"]]);
  const local = await chat(["Go on", "And on"], { ...start, provider: "ollama", model: "small:4b" });
  expect(local.problems).toEqual([]);
  expect(stops(local)).toEqual([["max-tokens:20000", "uncounted:about"], ["max-tokens:20000", "uncounted:about"]]);
  expect(local.lines.filter(line => line.endsWith("so your limit of 2 dollars does not count here."))).toEqual(["This AI runs on this computer and costs nothing, so your limit of 2 dollars does not count here."]);
  const unknown = { model: "claude-without-a-price", tools: "none" }, refused = await chat(["Go on"], { ...start, ...unknown });
  expect(refused.runs).toEqual([]);
  expect(refused.problems[0]).toContain(`AMC knows no price for this AI, so it cannot keep your limit of 2 dollars. Nothing was sent to it. Choose another AI with --ai, or go on in a copy without the limits of this chat:\n  amc chat --fork-from ${sessionId} --ai anthropic/claude-without-a-price `);
  expect(stops(await chat(["Go on"], { forkFrom: sessionId, ...unknown }))).toEqual([[]]);
}, 60_000);

test("another model takes just the words of a page chat even when it can use the same tools", async () => {
  const { taskId, sessionId } = pageChat();
  const start = { session: taskId, tools: "workspace" };
  const same = await chat(["Continue"], start);
  expect(flagIn(same, "--fork-from")).toEqual([sessionId]);
  expect(same.runs[0]).not.toContain("--fork-words");
  const other = await chat(["/effort low", "y", "Continue"], { ...start, model: "claude-sonnet-5" });
  expect(flagIn(other, "--fork-from")).toEqual([sessionId]);
  expect(flagIn(other, "--effort")).toEqual(["low"]);
  expect(other.questions).toEqual(["Continue"]);
  expect(other.runs[0]).toEqual(expect.arrayContaining(["--fork-words", "--leave-steps"]));
  expect(other.said).toContain("The steps with tools stay in the chat until now");
  const switched = await chat(["/model claude-sonnet-5", "y", "Continue"], start);
  expect(flagIn(switched, "--model")).toEqual(["claude-sonnet-5"]);
  expect(switched.questions).toEqual(["Continue"]);
  expect(switched.runs[0]).toEqual(expect.arrayContaining(["--fork-words", "--leave-steps"]));
}, 60_000);

test("a first question that is refused leaves the old chat open with its AI", async () => {
  seed("old");
  amcPrints(argv => argv.includes("--fork-from") ? "" : undefined); amcEnds(argv => argv.includes("--fork-from") ? 1 : 0);
  const talked = await chat(["/model claude-sonnet-5", "Go on", "Again"], { session: "old" });
  expect(talked.problems).toEqual(["AMC could not go on with this chat. Nothing was sent to an AI. The chat before it goes on with claude-opus-5 (Anthropic)."]);
  expect(talked.said).toContain("1 message was not sent:   Go on");
  expect(talked.runs[1]).toEqual(expect.arrayContaining(["--model", "claude-opus-5", "--session", "old"]));
}, 60_000);

test("when the record does not show that nothing was sent, the chat stops as before", async () => {
  seed("old");
  amcPrints(argv => { if (!argv.includes("--fork-from")) return undefined; seed("copy"); return ""; }); amcEnds(argv => argv.includes("--fork-from") ? 1 : 0);
  const talked = await chat(["/model claude-sonnet-5", "Go on", "Again"], { session: "old" });
  expect(talked.problems).toEqual(["failed", expect.stringContaining("RESULT_INVALID"), expect.stringContaining("Look there before you make another one.")]);
  expect(talked.runs).toHaveLength(1);
}, 60_000);

test("/fork cancel takes back the AI that waited for the copy", async () => {
  seed("old");
  const talked = await chat(["/model claude-sonnet-5", "/fork cancel", "Go on"], { session: "old" });
  expect(flagIn(talked, "--session")).toEqual(["old"]);
  expect(flagIn(talked, "--model")).toEqual(["claude-opus-5"]);
}, 60_000);

test("which copy an AI can read: words without tools, every part with them, and what no copy can hold", () => {
  seed("words", { thought: "Hm" }); seed("tools", { result: "a" }); seed("ollama", { result: "a", provider: "ollama" });
  expect(chatCopyFor(at.project, "words", { provider: "ollama", tools: "none" })).toBe("words");
  expect(chatCopyFor(at.project, "tools", { provider: "openai", tools: "workspace" })).toBe("whole");
  expect(() => chatCopyFor(at.project, "tools", { provider: "ollama", tools: "workspace" })).toThrow(/Ollama cannot take over the steps/);
  expect(chatCopyFor(at.project, "ollama", { provider: "ollama", tools: "workspace" })).toBe("whole");
  expect(chatCopyFor(at.project, "nowhere", { provider: "ollama", tools: "none" })).toBe("whole");
  expect(nothingWasSent(at.project, Date.now() + 1)).toBe(true);
  expect(nothingWasSent(at.project, 0)).toBe(false);
  expect(nothingWasSent(at.home, 0)).toBe(false);
}, 60_000);

import * as boxModule from "../src/setup/nativeChatBox.js";
import * as setupIo from "../src/setup/nativeChatSetupIo.js";

test.each(["address", "enter", "practice"])("/model in a practice chat keeps the next request with the choice %s", async choice => {
  const baseUrl = "http://127.0.0.1:51234";
  const choose = vi.fn().mockResolvedValue(choice === "address" ? { provider: "ollama", model: "small:4b", baseUrl }
    : choice === "practice" ? { provider: "stub" } : null);
  const realBox = boxModule.createChatBox, realSetup = setupIo.chatSetupDeps;
  const screen = vi.spyOn(boxModule, "createChatBox").mockImplementation(options => ({
    ...realBox(options), choose: ask => ask(new AbortController().signal)
  }));
  const setup = vi.spyOn(setupIo, "chatSetupDeps").mockImplementation(io => ({ ...realSetup(io), choose }));
  try {
    const result = await talk(runNativeInteractiveSession, at, ["/model", "Hello"], { provider: "stub" });
    expect(choose).toHaveBeenCalledWith(expect.objectContaining({ workspace: at.project }), true);
    expect(flagIn(result, "--provider")).toEqual([choice === "address" ? "ollama" : "stub"]);
    expect(flagIn(result, "--base-url")).toEqual([choice === "address" ? baseUrl : undefined]);
    if (choice !== "address") expect(result.said).toContain("Nothing was changed.");
  } finally { screen.mockRestore(); setup.mockRestore(); }
});

test("/model names the practice chat when a terminal has no interactive list", async () => {
  const result = await talk(runNativeInteractiveSession, at, ["/model", ""], { provider: "stub" });
  expect(result.said).toContain("This chat uses made-up answers now.");
  expect(result.said).toContain("Nothing was changed.");
});
