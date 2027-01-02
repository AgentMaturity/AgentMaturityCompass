import { expect, test, vi } from "vitest";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
import { doctor, bug, changelog } from "../src/setup/chat-commands/aboutAmc.js";
import { again } from "../src/setup/chat-commands/again.js";
import { browser } from "../src/setup/chat-commands/browser.js";
import { checks, checksInTerminal } from "../src/setup/chat-commands/checks.js";
import { edit } from "../src/setup/chat-commands/edit.js";
import { instructions } from "../src/setup/chat-commands/instructions.js";
import { keys, vim } from "../src/setup/chat-commands/keys.js";
import { pr } from "../src/setup/chat-commands/pullRequest.js";
import { recap } from "../src/setup/chat-commands/recap.js";
import { receipt } from "../src/setup/chat-commands/receipt.js";
import { remember } from "../src/setup/chat-commands/remember.js";
import { rename } from "../src/setup/chat-commands/rename.js";
import { research } from "../src/setup/chat-commands/research.js";
import { rules } from "../src/setup/chat-commands/rules.js";
import { show } from "../src/setup/chat-commands/show.js";
import { style } from "../src/setup/chat-commands/style.js";
import { inspect, verify } from "../src/setup/chat-commands/inspect.js";
import { queue } from "../src/setup/chat-commands/queue.js";
import { hooks } from "../src/setup/chat-commands/hooks.js";
import { asKnown, createVimKeys, readChatKeys } from "../src/setup/nativeChatKeys.js";
import { chatOffers } from "../src/setup/nativeChatOffers.js";

const io = vi.hoisted(() => ({
  history: vi.fn(),
  answers: vi.fn(),
  projection: vi.fn(),
  users: vi.fn().mockReturnValue({ users: [{ username: "pat" }] }),
  origin: vi.fn(),
  open: vi.fn(),
  check: vi.fn(),
  plan: vi.fn(),
  operator: vi.fn(),
  save: vi.fn(),
  get: vi.fn(),
  draft: vi.fn(),
  push: vi.fn(),
  list: vi.fn(),
  name: vi.fn(),
  way: vi.fn(),
  hooks: vi.fn(),
  trial: vi.fn(),
  steps: vi.fn()
}));
vi.mock("../src/approvals/again.js", () => ({ RULE_STOPPED: "Rule stops this" }));
vi.mock("../src/studio/nativeTaskProjection.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/studio/nativeTaskProjection.js")>(),
  authenticatedHistory: io.history, readNativeTaskProjection: io.projection
}));
vi.mock("../src/studio/refusedSteps.js", () => ({ stepAnswers: io.answers }));
vi.mock("../src/auth/authApi.js", () => ({ usersConfigPath: () => import.meta.filename, listVerifiedUsers: io.users }));
vi.mock("../src/auth/firstPerson.js", () => ({ firstPerson: () => undefined }));
vi.mock("../src/studio/studioBridge.js", () => ({ runningStudioBridgeBase: io.origin }));
vi.mock("../src/utils/openExternalUrl.js", () => ({ openExternalUrl: io.open }));
vi.mock("../src/setup/nativeFirstUseGuide.js", () => ({ renderNativeGuideCommand: ({ argv }: { argv: string[] }) => argv.join(" ") }));
vi.mock("../src/toolhub/personChecks.js", () => ({ personChecks: io.plan, runPersonCheck: io.check }));
vi.mock("../src/vault/operatorContext.js", () => ({ interactiveOperator: io.operator, operatorRefusalText: () => "no terminal" }));
vi.mock("../src/cli-instructions-commands.js", () => ({ instructionLines: () => ["folder", "AGENTS.md"] }));
vi.mock("../src/settings/settingsStore.js", () => ({ changeSettings: io.save, settingsOf: () => ({ get: io.get }) }));
vi.mock("../src/you/aboutYouPerson.js", () => ({ terminalPerson: () => "pat" }));
vi.mock("../src/toolhub/sendBranch.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/toolhub/sendBranch.js")>(), pullRequest: io.draft, sendBranch: io.push
}));
vi.mock("../src/setup/whereItStands.js", async original => ({ ...await original<object>(), whereItStands: () => null }));
vi.mock("../src/setup/nativeChatReceipt.js", () => ({ receiptOf: () => null }));
vi.mock("../src/setup/nativeChatSummary.js", () => ({ usageInWords: () => "4 tokens" }));
vi.mock("../src/session/chatRows.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/session/chatRows.js")>(), listChats: io.list, renameChat: io.name }));
vi.mock("../src/rules/listView.js", async original => ({ ...await original<object>(), rulesView: () => ({ rows: [] }) }));
vi.mock("../src/rules/rulesCli.js", async original => ({
  ...await original<object>(),
  showLines: () => ["rule one"],
  tryLines: io.trial,
  shellLine: (action: string, words: string) => "amc rules " + action + " " + words
}));
vi.mock("../src/setup/nativeChatSteps.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/setup/nativeChatSteps.js")>(), openSteps: io.steps, lastThoughts: () => "a", thoughtLines: () => ["thought a"] }));
vi.mock("../src/you/ownWay.js", () => ({ ownWay: io.way, OWN_WAY: "own", NO_OWN_WAY: "No custom style", ownWayStaysOut: () => null }));
vi.mock("../src/setup/terminalChoices.js", () => ({ seesAll: () => false }));
vi.mock("../src/extensions/hookDesk.js", () => ({ readHooks: io.hooks, readHooksHere: io.hooks }));
vi.mock("../src/extensions/whenItCounts.js", () => ({ HOOKS_COUNT: "Trust first" }));
vi.mock("../src/tools/builtin/askUserTool.js", async () => import("../src/utils/terminalEscape.js"));

const result = (stdout: string, code = 0) => ({ stdout, code, cancelRequested: false, truncated: false });
function chat(...answers: string[]) {
  const lines: string[] = [],
    log = (s: string): void => {
      lines.push(s);
    };
  const amc = vi.fn(async (_args: readonly string[]) => result("saved\n")),
    change = vi.fn(() => []),
    write = vi.fn(),
    send = vi.fn();
  const view = {
    workspace: process.env.AMC_HOME!,
    agentId: "a/b",
    sessionId: "c d",
    switches: () => [],
    style: "short",
    tools: "workspace",
    summary: null,
    amc,
    change,
    send,
    say: log,
    log,
    error: log,
    pick: async () => null,
    question: async () => answers.shift() ?? null,
    own: { write, free: () => true, record: () => "row", waiting: () => answers, openVault: () => {},
      wish: chatOffers({ folder: () => true, helpers: () => false, aboutMe: () => true }).wish }
  } as unknown as ChatCommandView;
  return { view, amc, lines, change, write, send };
}

test("doctor distinguishes clean, locked and incomplete reports", async () => {
  const { view, amc, lines } = chat();
  amc.mockResolvedValueOnce(result('{"checks":[]}')).mockResolvedValueOnce(result('{"checks":[{"id":"vault","status":"FAIL"}]}'));
  await doctor.run("", view);
  await doctor.run("", view);
  expect(lines[0]).toContain("None need");
  expect(lines.join(" ")).toMatch(/locked.*amc up/);
  await expect(doctor.run("", view)).rejects.toThrow("amc doctor");
  expect(amc).toHaveBeenCalledWith(["doctor", "--json"]);
});

test("local reports ask for review and release notes preserve line breaks", async () => {
  const { view, amc, lines } = chat();
  await bug.run("", view);
  expect(lines[1]).toContain("sends it nowhere");
  amc.mockResolvedValueOnce(result("one\ntwo\n")).mockResolvedValue(result("", 1));
  await changelog.run("", view);
  expect(lines.slice(-2)).toEqual(["one", "two"]);
  await expect(bug.run("", view)).rejects.toThrow("--report");
  await expect(changelog.run("", view)).rejects.toThrow("amc changelog");
});

test("again only offers a refused step from the latest turn and respects rules", async () => {
  const { view, lines } = chat();
  io.history.mockReturnValue({ events: [{ id: "old" }, { event_type: "turn/start" }, { id: "new" }] });
  const old = { refused: { again: "old request" } };
  io.answers
    .mockReturnValueOnce(new Map([["old", old]]))
    .mockReturnValueOnce(new Map([["new", { refused: {} }]]))
    .mockReturnValue(new Map([["new", { refused: { again: "retry read" } }]]));
  await again.run("", view);
  await again.run("", view);
  expect(lines).toEqual(["No step of the last answer got a no.", "Rule stops this"]);
  expect(await again.run("", view)).toBe("retry read");
  await again.run("", { ...view, copyWaits: true });
  expect(io.history).toHaveBeenCalledTimes(3);
});

test("browser requires a single account and an open page before giving a chat link", async () => {
  const { view, lines } = chat();
  io.users
    .mockReturnValueOnce({ users: [{}, {}] })
    .mockReturnValueOnce({ users: [] })
    .mockReturnValue({ users: [{}] });
  io.origin.mockReturnValueOnce(null).mockReturnValue("http://localhost");
  for (let i = 0; i < 3; i++) await browser.run("", view);
  expect(lines.join(" ")).toMatch(/export.*amc account.*amc up/);
  expect(io.open).not.toHaveBeenCalled();
  await browser.run("", view);
  expect(io.open).toHaveBeenCalledWith("http://localhost/console/chat?agent=a%2Fb&chat=c%20d");
  expect(lines.at(-1)).toContain("/exit");
});

test("checks refuse extra arguments, missing operator, missing chat and unreadable rules", async () => {
  const { view, lines } = chat();
  await expect(checks.run("x", view)).rejects.toThrow("alone");
  io.operator.mockReturnValueOnce({ ok: false }).mockReturnValue({ ok: true });
  await expect(checks.run("", view)).rejects.toThrow("no terminal");
  expect(await checksInTerminal({ ...view, sessionId: null })).toBe(false);
  io.plan.mockReturnValueOnce({ problem: "unsigned" }).mockReturnValue({ problem: null, checks: [] });
  await expect(checks.run("", view)).rejects.toThrow("unsigned");
  await checks.run("", view);
  expect(lines.at(-1)).toContain("suggest --write");
  expect(io.check).not.toHaveBeenCalled();
});

test("a failed stage finishes its peers and leaves later stages out", async () => {
  const { view, lines } = chat();
  io.operator.mockReturnValue({ ok: true });
  const rows = ["lint", "unit", "build"].map((title, id) => ({ id, title, stage: id === 2 ? 2 : 1 }));
  io.plan.mockReturnValueOnce({ problem: null, checks: rows }).mockReturnValue({ problem: null, checks: rows.slice(0, 1) });
  io.check
    .mockResolvedValueOnce({ result: "failed", text: "\x1b[31merror", fix: "format", record: null })
    .mockResolvedValue({ result: "passed" });
  expect(await checksInTerminal(view)).toBe(false);
  expect(lines.join(" ")).toMatch(/format.*last row.*unit: passed.*build: left out.*1 of 3/);
  expect(lines.join("")).not.toContain("\x1b");
  expect(io.check).toHaveBeenCalledTimes(2);
  expect(await checksInTerminal(view)).toBe(true);
  expect(lines.at(-1)).toBe("Your check passed.");
});

test("edit keeps the draft, queue numbers messages and instructions keep file order", async () => {
  const { view, write, lines } = chat("first", "next");
  await edit.run("draft", view);
  expect(write).toHaveBeenCalledWith("draft");
  await queue.run("", view);
  expect(lines.slice(0, 2)).toEqual(["1. first", "2. next"]);
  await instructions.run("", view);
  expect(lines.slice(-2)).toEqual(["folder", "AGENTS.md"]);
  const empty = chat();
  await queue.run("", empty.view);
  expect(empty.lines).toEqual(["No message waits."]);
});

test("keys preserve terminal controls and distinguish conflicts from remapping", async () => {
  const { view, lines } = chat();
  io.get.mockImplementation((id: string) => (id === "terminal.keys" ? { line: "alt+n", thinking: "ctrl+r", picture: "bad" } : false));
  for (const words of ["", "missing", "search ctrl+c", "search ctrl+d", "search ctrl+z", "search ctrl+m", "search ctrl+g"])
    await keys.run(words, view);
  expect(lines.join(" ")).toMatch(/Alt\+N.*stop.*leave.*shell.*Enter.*taken/);
  expect(io.save).not.toHaveBeenCalled();
  await keys.run("search ctrl+f", view);
  expect(io.save).toHaveBeenCalledWith("pat", { "terminal.keys": { line: "alt+n", search: "ctrl+f" } }, { workspace: view.workspace });
  await keys.run("line usual", view);
  expect(io.save).toHaveBeenLastCalledWith("pat", { "terminal.keys": {} }, expect.anything());
  await vim.run("", view);
  expect(io.save).toHaveBeenLastCalledWith("pat", { "terminal.vim": true }, expect.anything());
  await vim.run("off", view);
  expect(io.save).toHaveBeenLastCalledWith("pat", { "terminal.vim": false }, expect.anything());
  const now = readChatKeys(view.workspace);
  expect(asKnown({ name: "n", meta: true }, now)).toEqual({ name: "enter" });
  expect(asKnown({ name: "enter" }, now)).toBeNull();
});

test.each([
  ["0wde", "one !", false],
  ["0cw", " two!", true],
  ["0dw", "two!", false],
  ["0xpu", "ne two!", false],
  ["0D", "", false],
  ["0C", "", true],
  ["0o", "one two!\n", true],
  ["0ddp", "\none two!", false],
  ["0cc", "", true],
  ["0wbx", "ne two!", false],
  ["0$xu", "one two!", false]
] as const)("vim %s edits a message and chooses insert or command mode", (commands, line, writing) => {
  const editor = createVimKeys();
  let words = { line: "one two!", cursor: 8 };
  words = editor.press(undefined, { name: "escape" }, words).words!;
  for (const key of commands) words = editor.press(key, { name: key }, words).words ?? words;
  expect(words.line).toBe(line);
  expect(editor.writes()).toBe(writing);
  editor.fresh();
  expect(editor.writes()).toBe(true);
});

test("a pull request draft prints the destination or a repair without sending anything", async () => {
  const { view, lines, amc } = chat();
  io.draft.mockResolvedValueOnce({ ...ready, send: delivery });
  await pr.run("", { ...view, sessionId: null });
  expect(io.draft).toHaveBeenCalledExactlyOnceWith(view.workspace, null);
  expect(lines).toContain("  " + ready.title);
  expect(lines.at(-1)).toBe("  " + ready.url);
  io.draft
    .mockResolvedValueOnce({ title: "fix", text: "", place: null, problem: { words: "no branch", command: "git status" } })
    .mockResolvedValue({
      title: "\x1b[31mfix",
      text: "first\nsecond",
      place: { host: "git.local", owner: "pat", repository: "docs" },
      branch: "my-change",
      send: { commit: "c", commits: 1, there: false, checks: false, problem: null },
      push: "git push",
      url: "page",
      problem: null
    });
  await pr.run("", { ...view, sessionId: null });
  expect(io.draft).toHaveBeenCalledWith(view.workspace, null);
  expect(lines.join(" ")).toMatch(/no branch.*git status/);
  await pr.run("", view);
  expect(io.draft).toHaveBeenCalledWith(view.workspace, view.sessionId);
  expect(lines.join(" ")).toMatch(/no branch.*git status.*first.*second.*git.local.*pat.*docs.*git push.*page/);
  expect(lines.join("")).not.toContain("\x1b");
  expect(io.push).not.toHaveBeenCalled();
  expect(amc).not.toHaveBeenCalled();
});

test("a pull request describes the last local observation of the remote branch", async () => {
  const { view, lines } = chat();
  io.draft.mockResolvedValueOnce({ title: "Notes", text: "", branch: "topic", problem: null,
    place: { host: "github.com", owner: "team", repository: "notes" }, push: "git push", url: "page",
    send: { commit: "a".repeat(40), commits: 0, there: true, checks: false, problem: null } });
  await pr.run("", view);
  expect(lines.join(" ")).toMatch(/This computer last saw the same commit on github.com.*team.*notes.*topic.*Check the server/);
});

test("recap asks the AI only for more, receipt distinguishes no tools from usage", async () => {
  const { view, lines } = chat();
  expect(await recap.run("", view)).toBeUndefined();
  expect(lines[0]).toContain("cannot show");
  expect(await recap.run(" more ", view)).toContain("five short lines");
  await expect(recap.run("wrong", view)).rejects.toThrow("/recap");
  await receipt.run("", view);
  expect(lines.at(-1)).toContain("no tools");
  await receipt.run("", { ...view, summary: {} as NonNullable<ChatCommandView["summary"]> });
  expect(lines.at(-1)).toContain("4 tokens");
});

test("remember requires consent for the selected scope and treats options as text", async () => {
  const { view, amc, lines } = chat("n", "f", " F ", "e");
  await remember.run("", view);
  expect(lines.at(-1)).toContain("Say what to remember");
  await remember.run("no", view);
  await remember.run("no", { ...view, tools: "none" });
  expect(amc).not.toHaveBeenCalled();
  expect(lines.at(-1)).toBe("Nothing is kept.");
  await remember.run("--local", view);
  await remember.run("personal", view);
  expect(amc.mock.calls).toEqual([[["instructions", "add", "--", "--local"]], [["me", "add", "--from-chat", "--", "personal"]]]);
  expect(lines.at(-1)).toBe("saved");
});

test("rename requires a listed chat and leaves a pending copy alone", async () => {
  const { view, lines } = chat("", "  notes ");
  await expect(rename.run("a", { ...view, copyWaits: true })).rejects.toThrow("copy");
  await rename.run("", view);
  expect(lines).toEqual(["Nothing was changed."]);
  io.list
    .mockReturnValueOnce({ rows: [], notes: ["unreadable"] })
    .mockReturnValue({ rows: [{ sessionId: "other" }, { sessionId: "c d" }] });
  await expect(rename.run("a", view)).rejects.toThrow("unreadable");
  io.name.mockReturnValue("notes");
  await rename.run("", view);
  expect(io.name).toHaveBeenCalledWith(view.workspace, expect.anything(), { sessionId: "c d" }, "notes");
  expect(lines.at(-1)).toContain("notes");
});

test("research follows the edited plan and cites completed reads only", async () => {
  const { view, lines, send } = chat("invalid", "1 Check dates", "2", "+ Check fees", "");
  const events: Record<string, string>[] = [];
  io.projection.mockReturnValue({ events, ending: "complete" });
  send.mockImplementation((text: string) => {
    events.push({ kind: "user", text });
    if (text.startsWith("Part"))
      events.push(
        { kind: "tool", text: "fs.read", file: "rates.md", toolCallId: "read", status: "completed" },
        { kind: "tool", text: "fs.read", file: "other", toolCallId: "failed", status: "failed" }
      );
    events.push({ kind: "assistant", text: text.startsWith("Research:") ? "1. Dates\n2. Other" : "Fees apply [1]." });
  });
  await research.run("Terms?", view);
  expect(send).toHaveBeenCalledTimes(4);
  expect(send.mock.calls[1]?.[0]).toContain("Part 1 of 2: Check dates");
  expect(send.mock.calls[2]?.[0]).toContain("Part 2 of 2: Check fees");
  expect(send.mock.calls[3]?.[0]).toContain("1. File: rates.md");
  expect(send.mock.calls[3]?.[0]).not.toContain("other");
  expect(lines.join(" ")).toMatch(/did not understand.*Sources:.*rates.md/);
  await expect(research.run("", view)).rejects.toThrow("what you want");
});

test("research requires folder tools and confirmation before a file question", async () => {
  const { view, send, lines } = chat("stop");
  await expect(research.run("why", { ...view, tools: "none" })).rejects.toThrow("--tools workspace");
  io.projection.mockReturnValue({ events: [], ending: "complete" });
  await research.run("why", view);
  expect(lines.at(-1)).toContain("no plan");
  const text = String(send.mock.calls[0]?.[0]);
  io.projection.mockReturnValue({
    events: [
      { kind: "user", text },
      { kind: "assistant", text: "1. Read it" }
    ],
    ending: "complete"
  });
  await research.run("", view);
  expect(lines.at(-1)).toContain("Nothing starts");
  expect(send).toHaveBeenCalledTimes(1);
});

test("rules show how to change one here and run trials as the current agent", async () => {
  const { view, lines, amc } = chat();
  io.trial.mockReturnValue(["denied"]);
  for (const words of ["", "try git push", "never", "oops"]) await rules.run(words, view);
  expect(io.trial).toHaveBeenCalledWith(view.workspace, "git push", "a/b");
  expect(lines.join(" ")).toMatch(/rule one.*To change a rule here.*never git push.*it never runs.*denied.*Write it behind the word, for example \/rules never git push\..*rules try/);
  expect(amc).not.toHaveBeenCalled();
});

test("show selects steps by number, last or all and rejects zero", async () => {
  const { view, lines } = chat();
  io.steps.mockReturnValue(["step"]);
  for (const words of ["3", "", "all", "thinking", "0"]) await show.run(words, view);
  expect(io.steps.mock.calls.map((args) => args[2])).toEqual([3, "last", "all"]);
  expect(lines.slice(0, 4)).toEqual(["step", "step", "step", "thought a"]);
  expect(lines.at(-1)).toContain("/show 3");
});

test("style stays in this chat, requires a known choice and respects agent instructions", async () => {
  const { view, lines, change } = chat();
  io.way.mockReturnValue(null);
  await style.run("thorough", { ...view, style: null });
  await style.run("", view);
  await expect(style.run("unknown", view)).rejects.toThrow("short, thorough");
  await expect(style.run("own", view)).rejects.toThrow("No custom style");
  expect(change).not.toHaveBeenCalled();
  await style.run("THOROUGH", view);
  expect(change).toHaveBeenCalledWith({ style: "thorough" });
  io.way.mockReturnValue({ name: "Concise" });
  await style.run("own", view);
  expect(lines.join(" ")).toMatch(/own instruction.*Concise.*normal way/);
});

test("verify distinguishes a short check from incomplete or untrusted full output", async () => {
  const { view, amc, lines } = chat();
  amc
    .mockResolvedValueOnce(result("open\nrows"))
    .mockResolvedValueOnce(result("unknown signer", 1))
    .mockResolvedValue({ ...result("partial"), truncated: true });
  await verify.run("", view);
  expect(lines).toEqual(["open", "rows"]);
  expect(amc).toHaveBeenCalledWith(["session", "check", "--agent", "a/b", "--", "c d"]);
  await expect(verify.run("all", view)).rejects.toThrow("signature");
  await expect(verify.run("ALL", view)).rejects.toThrow("too long");
  await expect(inspect.run("", view)).rejects.toThrow("too long");
});

test("hooks distinguish disabled local hooks and required organisation hooks", async () => {
  const { view, lines } = chat();
  io.hooks
    .mockReturnValueOnce({ why: "none", hooks: [], organisation: null, state: "none", mine: { state: "none" } })
    .mockReturnValue({
      why: "local",
      hooks: [{ sentence: "read", misses: null, stopped: null, off: true }],
      mine: { state: "none" },
      state: "active",
      allOff: false,
      organisation: { why: "policy", hooks: [{ sentence: "log", misses: { words: "missing program" }, stopped: null }] }
    });
  await hooks.run("", view);
  expect(lines).not.toContain("Trust first");
  await hooks.run("", view);
  expect(lines.join(" ")).toMatch(/read.*switched off.*policy.*log missing program.*Trust first/);
});

test.each([true, false])("/hooks says whether personal hooks run in this folder (%s)", async here => {
  const { view, lines } = chat();
  io.hooks.mockReturnValueOnce({
    why: "No folder hooks.", hooks: [], organisation: null, state: "none",
    mine: { state: "active", here, leftOut: null, allOff: false, why: "One personal hook.",
      hooks: [{ sentence: "Check files.", misses: null, stopped: "File missing.", mayRefuse: true, off: false }] }
  });
  await hooks.run("", view);
  expect(lines).toContain(`Yours, in all folders. ${here ? "They are on here." : "They do not run here."} One personal hook.`);
  expect(lines).toContain("- Check files. AMC does not start it here, so it refuses everything that the hook checks. File missing.");
  expect(lines).toContain("Read, trust and switch these on the page Hooks.");
});

test.each([
  ["active", true, null, "They are on here."],
  ["active", false, null, "They do not run here."],
  ["off", false, null, "Switched off"],
  ["changed", false, null, "Changed"],
  ["broken", false, null, "Broken"],
  ["active", false, "Not allowed by the organisation", "Not allowed by the organisation"]
] as const)("hooks show personal state %s, active here %s, organisation choice %s", async (state, here, leftOut, expected) => {
  const { view, lines } = chat();
  io.hooks.mockReturnValueOnce({ state: "changed", why: "Folder hooks changed", hooks: [], organisation: null,
    mine: { state, here, leftOut, why: state === "off" ? "Switched off" : state === "changed" ? "Changed" : state === "broken" ? "Broken" : "Trusted",
      hooks: [{ sentence: "Check files", stopped: "No program", mayRefuse: true }] } });
  await hooks.run("", view);
  expect(lines[0]).toBe("Folder hooks changed");
  expect(lines[1]).toContain("Yours, in all folders.");
  expect(lines[1]).toContain(expected);
  expect(lines[2]).toContain("refuses everything that the hook checks");
});

const destination = { host: "git.local", owner: "pat", repository: "docs" };
const ready = { title: "Notes", text: "new notes", place: destination, branch: "my-change", push: "git push origin my-change",
  url: "https://git.local/pat/docs/compare/my-change", problem: null };
const delivery = { commit: "d".repeat(40), commits: 2, there: false, checks: true, problem: null };

test.each(["send", "yes", ""])("/pr send requires the word send after showing the destination and checks (%s)", async answer => {
  const { view, lines } = chat(answer);
  io.operator.mockReturnValue({ ok: true });
  io.draft.mockResolvedValueOnce({ ...ready, send: delivery });
  io.push.mockReset().mockImplementation(async (_where, _branch, _options, confirm: () => Promise<boolean>) => {
    expect(lines.join(" ")).toMatch(/git.local: owner pat, repository docs, branch my-change.*expects to send 2 commits.*git push origin my-change.*checks a branch/);
    return await confirm() ? { record: "sent" } : null;
  });
  await pr.run("send", view);
  expect(io.push).toHaveBeenCalledExactlyOnceWith({ workspace: view.workspace, sessionId: view.sessionId, person: "pat" },
    { ...destination, branch: ready.branch, commit: delivery.commit }, undefined, expect.any(Function));
  if (answer === "send") {
    expect(lines).toContain("Your branch is on git.local.");
    expect(lines.at(-1)).toBe("  " + ready.url);
  } else {
    expect(lines.at(-1)).toBe("Nothing was sent.");
    expect(lines.join(" ")).not.toContain(ready.url);
  }
});

test.each([true, false])("/pr send leaves a branch alone when it is already there or needs a manual push (%s)", async there => {
  const { view, lines } = chat("send");
  io.operator.mockReturnValue({ ok: true });
  io.push.mockReset();
  io.draft.mockResolvedValueOnce({ ...ready, send: { ...delivery, there, problem: there ? null : "Open the terminal." } });
  await pr.run("send", view);
  expect(lines.join(" ")).toContain(there ? "This computer last saw the same commit on git.local" : "Open the terminal.");
  expect(lines.includes("  " + ready.push)).toBe(!there);
  expect(lines.at(-1)).toBe("  " + ready.url);
  expect(io.push).not.toHaveBeenCalled();
});

test("only a person at the terminal can send a branch", async () => {
  const { view, lines } = chat();
  io.operator.mockReturnValueOnce({ ok: false });
  io.draft.mockClear();
  await pr.run("now", view);
  expect(lines).toEqual(["Type /pr to prepare a pull request, or /pr send to send your branch."]);
  await expect(pr.run("send", view)).rejects.toThrow("Only a person at a terminal can send a branch, and no terminal. Nothing was sent.");
  expect(io.draft).not.toHaveBeenCalled();
});

test.each(["e", "f"])("/remember %s uses the latest wish in the chosen place", async place => {
  const { view, amc } = chat();
  await remember.run(place, { ...view, own: { ...view.own, wish: () => "Short replies." } });
  expect(amc).toHaveBeenCalledExactlyOnceWith([...(place === "e" ? ["me", "add", "--from-chat"] : ["instructions", "add"]), "--", "Short replies."]);
});

test("a question clears the previous wish and no empty sentence is saved", async () => {
  const { view, lines, amc } = chat(), offers = chatOffers({ folder: () => true, helpers: () => false, aboutMe: () => true });
  expect(offers.under("Remember that I like tea")[0]).toContain("/remember f");
  expect(offers.under("Remember this film?")).toEqual([]);
  await remember.run("e", { ...view, own: { ...view.own, wish: offers.wish } });
  expect(lines.at(-1)).toContain("Say what to remember");
  expect(amc).not.toHaveBeenCalled();
});

test("the short offer keeps the whole sentence and explains helpers once", () => {
  const offers = chatOffers({ folder: () => true, helpers: () => false, aboutMe: () => true });
  const words = "I like " + "green ".repeat(20) + "tea";
  expect(offers.under("Remember that " + words)).toEqual([expect.stringContaining("…")]);
  expect(offers.wish()).toBe(words);
  expect(offers.under("Use a helper function")).toEqual([]);
  expect(offers.under("Use a helper")).toEqual([expect.stringContaining("amc chat --set chat.helpers=on")]);
  expect(offers.under("Use another helper")).toEqual([]);
});

test.each(["", "send"])("/pr %s can use the folder before the first question", async action => {
  const { view, lines } = chat("send");
  io.operator.mockReturnValue({ ok: true });
  io.draft.mockResolvedValueOnce({ ...ready, send: delivery });
  io.push.mockReset().mockResolvedValue({ commit: delivery.commit, there: false, record: "one" });
  await pr.run(action, { ...view, sessionId: null });
  expect(io.draft).toHaveBeenCalledWith(view.workspace, null);
  expect(lines.join(" ")).toContain(ready.branch);
  expect(io.push).toHaveBeenCalledTimes(action ? 1 : 0);
  if (action) expect(io.push.mock.calls[0]?.[0]).toMatchObject({ sessionId: null });
});

test.each(["EXIT", "Quit"])("%s leaves the chat and explains how to send the word", async word => {
  const { exit } = await import("../src/setup/chat-commands/exit.js");
  const { readLine } = await import("../src/setup/chat-commands/find.js");
  const { view, lines } = chat(), leave = vi.fn();
  Object.assign(view.own, { leave });
  const typed = readLine(word, [exit]);
  expect(typed).toMatchObject({ kind: "command", command: exit, words: word });
  if (typed.kind === "command") await typed.command!.run(typed.words, view);
  expect(leave).toHaveBeenCalledOnce();
  expect(lines[0]).toContain("write it in a sentence");
  expect(readLine(word + " here", [exit])).toEqual({ kind: "message" });
});

test.each([["plan", "you (plan)> "], ["small", "you (small changes run)> "], ["ask", "you> "]])("the prompt shows the %s setting", async (mode, sign) => {
  const { inputSign } = await import("../src/setup/chat-commands/mode.js");
  const { view } = chat();
  Object.assign(view.own, { plan: { on: mode === "plan" }, small: { waits: mode === "small" }, asking: { mode: "default" } });
  expect(inputSign({ ...view, sessionId: null })).toBe(sign);
});

test.each(["browser", "terminal"])("rename explains where the name of a %s chat appears with two accounts", async begun => {
  const { view, lines } = chat();
  io.list.mockReturnValue({ rows: [{ sessionId: view.sessionId, begun }] });
  io.name.mockReturnValue("Garden");
  await io.users.withImplementation(() => ({ users: [{ username: "pat" }, { username: "lee" }] }),
    async () => { await rename.run("Garden", view); });
  expect(lines[0]).toContain("Garden");
  expect(lines.join(" ").includes("stand only in the terminal")).toBe(begun === "terminal");
});

test("an offer to remember a sentence can be declined at the question", async () => {
  const { view, amc, lines } = chat("n");
  const question = vi.fn(view.question);
  await remember.run("", { ...view, question, own: { ...view.own, wish: () => "Call me Rosa." } });
  expect(question).toHaveBeenCalledWith('"Call me Rosa." Keep it for every chat (e), only in this folder (f), or not (n)? ');
  expect(amc).not.toHaveBeenCalled();
  expect(lines).toEqual(["Nothing is kept."]);
});

test.each(["e", "f"])("/remember %s before the first question asks for words", async place => {
  const { view, amc, lines } = chat();
  const offers = chatOffers({ folder: () => true, helpers: () => false, aboutMe: () => true });
  await remember.run(place, { ...view, own: { ...view.own, wish: offers.wish } });
  expect(lines).toEqual(["Say what to remember, for example: /remember I work in Hamburg."]);
  expect(amc).not.toHaveBeenCalled();
});

test("a chat without a folder offers only personal memory and no helpers", () => {
  const offers = chatOffers({ folder: () => false, helpers: () => false, aboutMe: () => true });
  expect(offers.under("Remember that I like tea")).toEqual(['Keep "I like tea" for every chat? /remember e']);
  expect(offers.under("Use a helper")).toEqual([]);
});
