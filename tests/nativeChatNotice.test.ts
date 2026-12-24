/** The sign that an answer is done or that AMC asks something: a tone or a message of the terminal, and the title of the window. */
import { expect, test, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());
vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));

import { changeSettings } from "../src/settings/settingsStore.js";
import { createChatNotice } from "../src/setup/nativeChatNotice.js";
import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { initWorkspace } from "../src/workspace.js";
import { THIS_COMPUTER } from "../src/you/personalFile.js";
import { asTerminal, talk } from "./helpers/terminalChat.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";
import { at, ownHome } from "./settings/home.js";

ownHome(); asTerminal();
const TONE = /(?<!\u001b\][^\u0007]*)\u0007/g, title = (words: string) => `\u001b]0;${words}\u0007`;
/** A terminal with a clock. */
function terminal(more: { readonly isTTY?: boolean; readonly env?: NodeJS.ProcessEnv } = {}) {
  let written = "", clock = 1_000_000;
  const notice = createChatNotice(at.project, { out: { isTTY: more.isTTY ?? true, write: text => written += text }, env: more.env ?? { TERM: "xterm" }, now: () => clock });
  return { notice, passes: (seconds: number) => { clock += seconds * 1000; }, take: () => { const was = written; written = ""; return was; } };
}

test("a tone comes after 20 seconds and not before, and the title follows the work", () => {
  const { notice, passes, take } = terminal();
  notice.works();
  expect(take()).toBe(`\u001b[22;0t${title("AMC works")}`);
  passes(19); notice.ends();
  expect(take()).toBe(title("AMC"));
  notice.works(); passes(20); take(); notice.ends();
  expect(take()).toBe(`${title("AMC")}\u0007`);
  notice.close();
  expect(take()).toBe("\u001b]0;\u0007\u001b[23;0t");
});

test("a question of AMC gives a tone only when the person did nothing for a while, and outside the work it gives none", () => {
  const { notice, passes, take } = terminal();
  notice.asks(); notice.answered();
  expect(take()).toBe("");
  notice.works(); passes(2); take(); notice.asks(); notice.asks();
  expect(take()).toBe(title("AMC asks"));
  notice.answered(); passes(30); notice.asks();
  expect(take()).toBe(`${title("AMC works")}${title("AMC asks")}\u0007`);
  // The person has just answered, so the end of the work is no news.
  notice.answered(); take(); passes(3); notice.ends();
  expect(take()).toBe(title("AMC"));
});

test("terminal.notice takes a message or nothing, and a script or a plain terminal gets nothing", () => {
  const all = (one: ReturnType<typeof terminal>) => { one.notice.works(); one.passes(30); one.notice.asks(); one.notice.answered(); one.passes(30); one.notice.ends(); one.notice.close(); return one.take(); };
  expect(all(terminal()).match(TONE)).toHaveLength(2);
  expect(all(terminal({ isTTY: false }))).toBe("");
  expect(all(terminal({ env: { TERM: "dumb" } }))).toBe("");
  changeSettings(THIS_COMPUTER, { "terminal.notice": "message" });
  const message = all(terminal());
  expect(message).toContain("\u001b]9;AMC asks you something.\u0007");
  expect(message).toContain("\u001b]9;AMC has an answer.\u0007");
  expect(message.match(TONE)).toBeNull();
  changeSettings(THIS_COMPUTER, { "terminal.notice": "off" });
  expect(all(terminal())).toBe("");
});

test("the chat gives the window its title and takes it back, without a word of the chat in it", async () => {
  initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" }); trustFolderForTest(at.project); vi.stubEnv("TERM", "xterm");
  await talk(runNativeInteractiveSession, at, ["The secret plan"], { provider: "anthropic", model: "claude-opus-5" });
  const codes = vi.mocked(process.stdout.write).mock.calls.map(([text]) => String(text)).join("").match(/\u001b\]0;[^\u0007]*\u0007|\u001b\[2[23];0t/g);
  expect(codes).toEqual(["\u001b[22;0t", title("AMC works"), title("AMC"), title(""), "\u001b[23;0t"]);
}, 60_000);
