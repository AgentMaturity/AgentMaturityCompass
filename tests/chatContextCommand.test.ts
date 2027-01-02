/** `/context` in the terminal chat: what fills it, in shares that add up to 100. */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));

import { shares } from "../src/setup/chat-commands/context.js";
import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { initWorkspace } from "../src/workspace.js";
import { seedChat } from "./helpers/recordedChat.js";
import { asTerminal, talk } from "./helpers/terminalChat.js";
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

const chat = (session: string) => talk(runNativeInteractiveSession, at, ["/context"], { provider: "anthropic", model: "claude-opus-5", session });

test("the parts of a chat add up to 100, and the largest results have names", async () => {
  seedChat(at.project, "one", "Read it", "Done", { result: "x".repeat(3_000) });
  const { said, problems } = await chat("one");
  expect(problems).toEqual([]);
  const parts = [...said.matchAll(/[█░]{20} +(\d+)%/g)].map(found => Number(found[1]));
  expect(parts).toHaveLength(5);
  expect(parts.reduce((sum, part) => sum + part, 0)).toBe(100);
  expect(parts[3]).toBeGreaterThan(90);
  expect(said).toContain("The largest results:   3 KB       read");
}, 60_000);

test("shares are whole, a part whose words were removed counts as empty, and an empty chat has none", () => {
  const entry = (role: "system" | "user" | "assistant" | "tool", kind: string, bytes: number | null) => ({ role, kind, bytes });
  expect(shares([entry("system", "text", 1), entry("user", "text", 1), entry("assistant", "thinking", 1)])).toEqual([34, 33, 33, 0, 0]);
  expect(shares([entry("user", "image", 10), entry("tool", "tool_result", null), entry("assistant", "tool_use", 30)])).toEqual([0, 0, 0, 75, 25]);
  expect(shares([entry("user", "text", null)])).toEqual([0, 0, 0, 0, 0]);
});

test("/context counts a delivered note with instructions and shows all five shares", async () => {
  seedChat(at.project, "one", "Read", "Done", { contextNote: "abcdefgh" });
  const { said, problems } = await chat("one");
  expect(problems).toEqual([]);
  expect(said).toMatch(/Instructions and notes +[█░]+ +50%/);
  expect(said).toMatch(/Your messages +[█░]+ +25%/);
  expect([...said.matchAll(/[█░]{20} +(\d+)%/g)].map(group => Number(group[1]))).toEqual([50, 25, 25, 0, 0]);
});

test("/context names the tool behind a large encrypted result", async () => {
  await (await import("./helpers/recordedChat.js")).protectChatRecords(at.project);
  seedChat(at.project, "one", "Read", "Done", { result: "x".repeat(3000) });
  const { said, problems } = await chat("one");
  expect(problems).toEqual([]);
  expect(said).toMatch(/The largest results: +3 KB +read/);
});

test("/context counts a short form copied without its delivery row as instructions", async () => {
  const { recordHandoffNote } = await import("../src/session/handoffNote.js");
  const recordUserMessage = vi.fn();
  recordHandoffNote({ recordUserMessage, recordProjectedEvidence: vi.fn() }, "Pay in March", "first");
  seedChat(at.project, "first", "What is due?", "A bill");
  seedChat(at.project, "copy", String(recordUserMessage.mock.calls[0]![0]), "OK", { parent: "first" });
  const { said, problems } = await chat("copy");
  expect(problems).toEqual([]);
  expect(said).toMatch(/Instructions and notes +[█░]+ +99%/);
  expect(said).toMatch(/Your messages +[█░]+ +0%/);
});
