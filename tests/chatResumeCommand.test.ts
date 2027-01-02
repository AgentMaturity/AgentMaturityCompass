/** `/resume` in the terminal chat: an old chat is found by its words or its number and goes on with the AI it was begun with. Real records. */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));

import { addUser, initUsersConfig } from "../src/auth/authApi.js";
import type { SessionService } from "../src/session/sessionService.js";
import { changeAis } from "../src/cli/modelsAddress.js";
import * as display from "../src/setup/nativeChatDisplay.js";
import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { lastChatName, listChats, renderChatRow } from "../src/setup/nativeInteractiveNavigation.js";
import { noteAddress } from "../src/setup/starterAddresses.js";
import { initWorkspace } from "../src/workspace.js";
import { seedChat, type RecordedChat } from "./helpers/recordedChat.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { amcEnds, amcPrints, asTerminal, flagIn, talk } from "./helpers/terminalChat.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

asTerminal();
const OWN = "http://127.0.0.1:51234";
let at: { readonly project: string; readonly home: string }, open: SessionService[];
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "a-passphrase-of-this-test");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-resume-")));
  at = { project: join(root, "project"), home: join(root, "home") };
  vi.stubEnv("AMC_HOME", at.home);
  initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
  trustFolderForTest(at.project);
  open = [];
});
afterEach(() => { for (const one of open) one.releaseWithoutClosing(); rmSync(join(at.project, ".."), { recursive: true, force: true }); vi.unstubAllEnvs(); });

function seed(sessionId: string, question: string, answer: string, more: RecordedChat = {}): void {
  const session = seedChat(at.project, sessionId, question, answer, more);
  if (more.end === "active") open.push(session);
}
const chat = (...lines: string[]) => talk(runNativeInteractiveSession, at, lines, { provider: "anthropic", model: "claude-opus-5" });

test("/status counts the open chat before and after the first answer in a copy and after /new", async () => {
  seed("invoice", "The invoice", "Paid");
  const make = display.createChatDisplay;
  const start = vi.spyOn(display, "createChatDisplay").mockImplementationOnce(options => {
    const view = make(options);
    amcPrints(argv => {
      if (argv.includes("run")) view.child("step 1.1 context: prompt 410 tokens of 1000\n");
      return undefined;
    });
    return view;
  });
  try {
    const talked = await chat("/resume invoice", "/fork", "/status", "More", "/status", "/new", "/status");
    expect(flagIn(talked, "--fork-from")).toEqual(["invoice"]);
    expect(talked.lines.filter(line => line.startsWith("How full:"))).toEqual([
      "How full: AMC knows after the next answer how full it is.",
      "How full: about 41% of what this AI reads at once.",
      "How full: nothing is in it yet."
    ]);
  } finally { start.mockRestore(); }
}, 60_000);

test("a question after a reached limit gets the reason in plain words and no report", async () => {
  const make = display.createChatDisplay;
  const start = vi.spyOn(display, "createChatDisplay").mockImplementationOnce(options => {
    const view = make(options);
    let asked = 0;
    amcPrints(argv => {
      if (argv.includes("run") && ++asked === 2) view.child("Run limit reached: max-turns:1. The signed loop/cancel row names it; queued work was dropped and no more is admitted. To go on, use the session again with a larger limit: --session session-1 --stop max-turns:2\n");
      return undefined;
    });
    amcEnds(argv => argv.includes("run") && asked === 2 ? 4 : undefined);
    return view;
  });
  try {
    const talked = await chat("Hello", "And now?");
    expect(talked.lines.filter(line => line.includes("reply recorded")), "only the first question has an answer").toHaveLength(1);
    expect(talked.said).toContain("Stopped. What was done until here is recorded. /inspect shows it.");
    expect(talked.said).not.toMatch(/Recorded session usage|Task completion|no recorded ending/);
  } finally { start.mockRestore(); }
}, 60_000);

test("a chat is found by a word of its name, shows its last words, and goes on", async () => {
  seed("letters", "Write a letter to the bank", "Dear bank,"); seed("invoice", "The March invoice\u001b[2J\n\n  is \"wrong\"", "It says **12**.");
  const talked = await chat("/resume INVOICE march", "And now?");
  expect(flagIn(talked, "--session")).toEqual(["invoice"]);
  expect(talked.said).toContain('You asked: The March invoice\\u001b[2J is "wrong"');
  expect(talked.said).toContain("It says 12.");
  expect(talked.said).toContain("/inspect shows all of it.");
  expect(talked.said).not.toContain("Dear bank");
}, 60_000);

test("without words the list asks for one, a number takes one at once, and nothing taken changes nothing", async () => {
  seed("first", "Write a letter", "Dear"); seed("second", "Write a poem", "Roses");
  expect(flagIn(await chat("/resume", "2", "Go on"), "--session")).toEqual(["first"]);
  expect(flagIn(await chat("/sessions 1", "Go on"), "--session")).toEqual(["second"]);
  expect(flagIn(await chat("/resume write", "1", "Go on"), "--session")).toEqual(["second"]);
  const nothing = await chat("/resume", "", "/resume poet", "New question");
  expect(flagIn(nothing, "--session")).toEqual([undefined]);
  expect(nothing.said).toContain("Nothing was changed.");
  expect(nothing.said).toContain("No chat has these words, in its name or in what was said.");
}, 90_000);

test("an old chat of another company goes on with its AI, its company, its limits, and the address of now stays behind", async () => {
  seed("old", "Explain rust", "Rust is", { settings: { provider: "deepseek", model: "deepseek-v4-flash", tools: "none", maxTokens: "77", thinking: "disabled" } });
  const talked = await talk(runNativeInteractiveSession, at, ["/resume rust", "More", "/new", "New"], { provider: "ollama", model: "made-up-small:4b", baseUrl: "http://127.0.0.1:9999" });
  expect(flagIn(talked, "--provider")).toEqual(["deepseek", "deepseek"]);
  expect(flagIn(talked, "--model")).toEqual(["deepseek-v4-flash", "deepseek-v4-flash"]);
  expect(flagIn(talked, "--max-tokens")).toEqual(["77", "77"]);
  expect(flagIn(talked, "--credential")).toEqual(["DEEPSEEK_API_KEY", "DEEPSEEK_API_KEY"]);
  expect(flagIn(talked, "--session")).toEqual(["old", undefined]);
  expect(talked.runs.flat().join(" ")).not.toContain("127.0.0.1");
  expect(talked.said).toContain("This chat goes on with deepseek-v4-flash (DeepSeek).");
}, 60_000);

test.each([
  ["asks at the address on this computer that its AI has", true, null, {}, OWN],
  ["asks another AI of the same program there too", true, null, { model: "made-up-large:8b" }, OWN],
  ["takes no address out of its record alone", false, null, {}, undefined],
  ["asks at the address that the folder names now", true, "http://127.0.0.1:52525", {}, undefined],
  ["asks where the person says", true, null, { baseUrl: "http://127.0.0.1:53535" }, "http://127.0.0.1:53535"],
  ["leaves its address when the person names another company", true, null, { provider: "anthropic", model: "claude-opus-5" }, undefined]
])("a chat that goes on %s", async (_how, used, folder, typed, asks) => {
  clearAgentMarkersForTest();
  const ai = { provider: "ollama", model: "made-up-small:4b" };
  seed("own", "Plan the garden", "Roses", { ...ai, address: OWN, settings: { ...ai, tools: "none" } });
  if (used) expect(noteAddress(at.project, "this-computer", { ...ai, baseUrl: OWN })).toBe(true);
  if (folder !== null) await changeAis(at.project, "ai.addresses", "ollama", folder);
  const talked = await talk(runNativeInteractiveSession, at, ["And then?"], { session: "own", ...typed });
  expect(flagIn(talked, "--base-url")).toEqual([asks]);
  expect(talked.said).toContain(asks === undefined ? "amc chat" : `--base-url ${asks}`);
}, 60_000);

test.each([
  ["at the address on this computer that its AI has", OWN, true, { provider: "anthropic", model: "claude-opus-5" }, OWN],
  ["at its address, and not at the one of the chat before", OWN, true, { provider: "ollama", model: "made-up-small:4b", baseUrl: "http://127.0.0.1:53535" }, OWN],
  ["at the usual address when it was begun there", "http://127.0.0.1:11434", false, { provider: "ollama", model: "made-up-small:4b", baseUrl: "http://127.0.0.1:53535" }, "http://127.0.0.1:11434"],
  ["and takes no address out of its record alone", OWN, false, { provider: "ollama", model: "made-up-small:4b" }, undefined]
])("/resume goes on %s", async (_how, address, used, now, asks) => {
  clearAgentMarkersForTest();
  const ai = { provider: "ollama", model: "made-up-small:4b" };
  seed("own", "Plan the garden", "Roses", { ...ai, address, settings: { ...ai, tools: "none" } });
  if (used) expect(noteAddress(at.project, "this-computer", { ...ai, baseUrl: address })).toBe(true);
  const talked = await talk(runNativeInteractiveSession, at, ["/resume garden", "And then?"], now);
  expect(flagIn(talked, "--session")).toEqual(["own"]);
  expect(flagIn(talked, "--base-url")).toEqual([asks]);
}, 60_000);

test("without the key of its company the old chat is not taken, and the chat of now goes on", async () => {
  seed("old", "Explain rust", "Rust is", { settings: { provider: "mistral", model: "mistral-large-latest", tools: "none" } });
  const { runs, problems } = await chat("/resume rust", "Go on here");
  expect(problems[0]).toBe("No key for Mistral is saved. This command saves it: amc credentials set MISTRAL_API_KEY");
  expect(runs).toHaveLength(1);
  expect(runs[0]).toEqual(expect.arrayContaining(["--provider", "anthropic"]));
  expect(runs[0]).not.toContain("--session");
}, 60_000);

test("a chat that is open elsewhere or closed goes on only in a copy, after a yes", async () => {
  seed("elsewhere", "Plan the garden", "Roses", { end: "active" }); seed("closed", "Old taxes", "Done", { end: "sealed" });
  const talked = await chat("/resume garden", "", "One", "/resume garden", "y", "Two", "/resume taxes", "y", "Three");
  expect(talked.said).toContain("This chat is open in another window.");
  expect(flagIn(talked, "--fork-from")).toEqual([undefined, "elsewhere", "closed"]);
  expect(flagIn(talked, "--session")).toEqual([undefined, undefined, undefined]);
}, 60_000);

test("the list knows more than twenty chats, names their AI and leaves out those without a question", async () => {
  for (let n = 1; n <= 22; n += 1) seed(`chat-${n}`, `Question ${n} of the ${n === 1 ? "oldest" : "newer"} chats`, "Yes", { model: "claude-sonnet-5" });
  expect(listChats(at.project, "somebody-else")).toEqual([]);
  expect(lastChatName(at.project, "default")).toBe("Question 22 of the newer chats");
  expect(lastChatName(at.project, "somebody-else")).toBeNull();
  const talked = await chat("/resume oldest", "Go on");
  expect(flagIn(talked, "--session")).toEqual(["chat-1"]);
  expect(flagIn(talked, "--model")).toEqual(["claude-sonnet-5"]);
  const all = await chat("/resume all");
  expect(all.said).toContain("Session chat-1 ");
}, 120_000);

test("in a folder with several accounts the words of other chats stay hidden from a person who is no owner", async () => {
  seed("theirs", "A private matter", "A private answer");
  initUsersConfig({ workspace: at.project, username: "the-owner", password: "a-long-passphrase-1" });
  addUser({ workspace: at.project, username: "second-person", roles: ["VIEWER"], password: "a-long-passphrase-2" });
  const { said, runs } = await chat("/resume private", "/resume 1", "Go on");
  expect(said).toContain("AMC shows no words of these chats here, so it cannot look for one. /resume shows the list, and a number of the list works.");
  expect(said).not.toMatch(/private (matter|answer)/);
  expect(runs).toHaveLength(1);
}, 60_000);

test("a row says the name, the time, the answers and the AI", () => {
  const now = new Date(2026, 11, 24, 18, 0).getTime(), row = (updatedAt: number, more = {}) => ({ chat: { sessionId: "s", source: "native", agentId: "default", parentSessionId: null, state: "released", headEventId: "h", headEventHash: "h",
    updatedAt, turns: 6, canResume: true, ...more } as never, name: "March invoice", ai: { provider: "anthropic", model: "claude-opus-5" } });
  expect(renderChatRow(row(new Date(2026, 11, 24, 0, 5).getTime()), now)).toBe("March invoice · today 00:05 · 6 answers · claude-opus-5");
  expect(renderChatRow(row(new Date(2026, 11, 23, 16, 20).getTime(), { turns: 1 }), now)).toBe("March invoice · yesterday 16:20 · 1 answer · claude-opus-5");
  expect(renderChatRow(row(new Date(2026, 11, 3, 16, 20).getTime(), { state: "active" }), now)).toBe("March invoice · 3 Dec 16:20 · 6 answers · claude-opus-5 · open in another window");
  expect(renderChatRow({ ...row(new Date(2025, 11, 3, 16, 20).getTime()), name: null, ai: null }, now)).toBe("Chat without words to show · 3 Dec 2025 16:20 · 6 answers");
});

const another = "This is another chat, so AMC does not ask again.";

test.each(["/resume invoice", "/clear"])("%s ends the question that belonged to the first chat", async change => {
  seed("invoice", "The invoice", "Paid");
  const result = await chat("/every 1m check", change, "/every off");
  expect(result.questions).toEqual(["check"]);
  expect(result.said.split(another)).toHaveLength(2);
  expect(result.said).toContain("No question comes again here.");
}, 60000);

test("the same chat keeps /every through a refused resume and the choices of a copy", async () => {
  seed("invoice", "The invoice", "Paid");
  const result = await chat("/resume invoice", "/every 1m check", "/resume absent", "/resume invoice", "/fork", "/resume invoice", "/resume invoice",
    "/fork cancel", "/model", "", "/effort", "", "/mcp", "/every", "/every off");
  expect(result.said).not.toContain(another);
  expect(result.said).toContain("Asks again at");
  expect(result.said).toContain("AMC does not ask again.");
}, 60000);

const sessionsAfterRefusal = (result: Awaited<ReturnType<typeof chat>>) => {
  expect(result.problems).toHaveLength(1);
  return result.runs.map(argv => argv.includes("--session") ? argv[argv.indexOf("--session") + 1] : undefined);
};

test("a refusal that takes the person back to another chat ends the new repetition once", async () => {
  seed("invoice", "The invoice", "Paid");
  const fails = (argv: readonly string[]) => argv.includes("--session") && argv.includes("invoice");
  amcPrints(argv => fails(argv) ? "" : undefined);
  amcEnds(argv => fails(argv) ? 1 : 0);
  const result = await chat("/resume invoice", "/every 1m check", "/every off", "Here");
  expect(result.problems.join(" ")).toContain("Your next question starts a new chat");
  expect(result.said.split(another)).toHaveLength(2);
  expect(result.said).toContain("No question comes again here.");
  expect(sessionsAfterRefusal(result)).toEqual(["invoice", undefined]);
}, 60_000);

test("a copy that does not start leaves the repetition in its own chat", async () => {
  seed("invoice", "The invoice", "Paid");
  amcPrints(argv => argv.includes("--fork-from") ? "" : undefined);
  amcEnds(argv => argv.includes("--fork-from") ? 1 : 0);
  const result = await chat("/resume invoice", "/every 1m check", "/fork", "In a copy", "/every off", "Here");
  expect(result.problems.join(" ")).toContain("The chat before it goes on");
  expect(result.said).not.toContain(another);
  expect(result.said).not.toContain("No question comes again here.");
  expect(sessionsAfterRefusal(result)).toEqual(["invoice", undefined, "invoice"]);
}, 60_000);

test.each([
  { label: "quoted empty name", lines: ['/rename ""'] },
  { label: "quoted empty answer", lines: ["/rename", '""'] },
  { label: "Enter", lines: ["/rename", ""] },
  { label: "Ctrl+C", lines: ["/rename", null] },
  { label: "long name", lines: ["/rename " + "x".repeat(81)] }
])("/rename handles $label in the open chat", async ({ label, lines }) => {
  clearAgentMarkersForTest();
  seed("invoice-1", "The March invoice", "Done");
  const result = await talk(runNativeInteractiveSession, at, ["/rename My title", ...lines],
    { provider: "anthropic", model: "claude-opus-5", session: "invoice-1" });
  expect(result.said, result.problems.join(" ")).toContain("My title");
  if (label === "long name") expect(result.problems.join(" ")).toContain("80");
  else expect(result.problems).toEqual([]);
  if (label === "Enter") expect(result.prompts).toContain('Name of this chat (Enter changes nothing, "" brings back its first words): ');
  if (["Enter", "Ctrl+C"].includes(label)) expect(result.said).toContain("Nothing was changed.");
  const { listChats: chats } = await import("../src/session/chatRows.js");
  expect(chats(at.project, "default").rows[0]!.name).toBe(["Enter", "Ctrl+C", "long name"].includes(label) ? "My title" : "The March invoice");
});
