/** `/mode` in the terminal chat: four ways of asking, on top of the signed rules of the folder. */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));

import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { applyStarterProfile } from "../src/setup/starterProfiles.js";
import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { initWorkspace } from "../src/workspace.js";
import { asTerminal, flagIn, talk } from "./helpers/terminalChat.js";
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
  const talked = await chat(["One", "/fork", "/mode small", "/fork cancel", "/mode", "1"]);
  expect(talked.problems).toEqual([]);
  expect(talked.said).toContain("From your next question on");
  expect(talked.said).toContain("There is no copy any more.");
  expect(talked.said).toContain("Ask as usual (now)");
  expect(talked.said).not.toContain("Small changes without a question (now)");
}, 60_000);
