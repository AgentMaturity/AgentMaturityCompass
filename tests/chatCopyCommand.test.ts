/** `/copy` in the terminal chat. The programs that fill the clipboard are small ones of this test, never the real ones. */
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));

import { copyText } from "../src/setup/chat-commands/copy.js";
import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { LoopInbox } from "../src/agent/inbox.js";
import { initWorkspace } from "../src/workspace.js";
import { seedChat } from "./helpers/recordedChat.js";
import { asTerminal, talk } from "./helpers/terminalChat.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

asTerminal();
let root = "", bin = "", at = { project: "", home: "" };
const clipboard = () => existsSync(join(root, "clipboard")) ? readFileSync(join(root, "clipboard"), "utf8") : null;
/** Every name of a clipboard program is this small program, so the test holds on each system. */
function standIns(lines = `import("node:fs").then(fs => { fs.writeFileSync(process.env.CLIPBOARD_OF_TEST, fs.readFileSync(0)); fs.writeFileSync(process.env.CLIPBOARD_OF_TEST + ".env", JSON.stringify(Object.keys(process.env))); });`): void {
  for (const name of ["pbcopy", "wl-copy", "xclip"]) { const file = join(bin, name); writeFileSync(file, `#!${process.execPath}\n${lines}\n`); chmodSync(file, 0o755); }
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-copy-"))); bin = join(root, "bin"); mkdirSync(bin);
  at = { project: join(root, "project"), home: join(root, "home") };
  for (const [name, value] of Object.entries({ PATH: bin, CLIPBOARD_OF_TEST: join(root, "clipboard"), DISPLAY: ":0", WAYLAND_DISPLAY: "", SSH_CONNECTION: "", SSH_TTY: "", TERM: "xterm",
    AMC_VAULT_PASSPHRASE: "a-passphrase-of-this-test", AMC_HOME: at.home })) vi.stubEnv(name, value);
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); vi.unstubAllEnvs(); });

const written: string[] = [], write = (words: string) => { written.push(words); };
const chat = (session: string | undefined, ...lines: string[]) => talk(runNativeInteractiveSession, at, lines, { provider: "anthropic", model: "claude-opus-5", ...(session === undefined ? {} : { session }) });

test("the last answer goes to the clipboard as the AI wrote it, and a number takes one before it", async () => {
  standIns();
  initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" }); trustFolderForTest(at.project);
  const empty = await chat(undefined, "/copy");
  expect(empty.problems).toEqual(["There is no answer to copy yet.", "failed"]);
  const first = "## Räume\n\n| a | b |\n|---|---|\n| 1 | **2** |\n", session = seedChat(at.project, "old", "The rooms", first, { end: "active" });
  new LoopInbox(session, () => {}).insert("next-turn", "And now?", "followup", { wake: true, demotedFrom: null });
  session.startTurn({ trigger: "user" }); session.startStep(); session.recordUserMessage("And now?");
  session.recordAssistantBlock({ blockIndex: 0, blockKind: "text", stopReason: null, content: "I will look." });
  session.recordToolCall({ toolCallId: "one", toolName: "ls", dispatch: "native", parentToken: null, args: "{}" });
  session.recordToolResult({ toolCallId: "one", outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: "a" });
  session.endStep({ stopReason: "tool_use", usage: null }); session.startStep();
  session.recordAssistantBlock({ blockIndex: 0, blockKind: "text", stopReason: "end_turn", content: "Two\u001b[201~ rooms." });
  session.endStep({ stopReason: "end_turn", usage: null }); session.endTurn({ reason: "complete" }); session.sealTurn(); session.releaseWithoutClosing();

  const before = await chat("old", "/copy 2");
  expect([before.problems, before.said]).toEqual([[], expect.stringContaining("Copied: 5 lines, as the AI wrote them.")]);
  expect(clipboard()).toBe(first);
  const last = await chat("old", "/copy");
  expect(last.said).toContain("Copied: 1 line, as the AI wrote it.");
  // What the AI said before its step is not the answer, and no sign that steers a terminal goes along.
  expect(clipboard()).toBe("Two[201~ rooms.");
  expect((await chat("old", "/copy 3", "/copy it")).problems).toEqual(["This chat has 2 answers.", "failed", "Type /copy, or /copy 2 for the answer before.", "failed"]);
  expect(JSON.parse(readFileSync(join(root, "clipboard.env"), "utf8"))).not.toContain("AMC_VAULT_PASSPHRASE");
}, 60_000);

test("without a program, with one that fails, and over ssh the terminal itself gets the text", () => {
  const words = `Zürich ${randomUUID()}`, osc = `\u001b]52;c;${Buffer.from(words).toString("base64")}\u0007`;
  expect(copyText(words, process.env, write)).toBe("handed");
  standIns("process.stdin.resume(); process.exit(1);");
  expect(copyText(words, process.env, write)).toBe("handed");
  standIns();
  expect(copyText(words, { ...process.env, SSH_CONNECTION: "1.2.3.4 1 5.6.7.8 22" }, write)).toBe("handed");
  expect(written.splice(0)).toEqual([osc, osc, osc]);
  expect(clipboard()).toBeNull();
  expect(copyText("x".repeat(60_000), { ...process.env, SSH_TTY: "/dev/ttys1" }, write)).toBe("too-long");
  expect(copyText(words, { ...process.env, SSH_TTY: "/dev/ttys1", TERM: "dumb" }, write)).toBe("no-way");
  expect(written).toEqual([]);
});
