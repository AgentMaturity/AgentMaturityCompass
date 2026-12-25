/** `/effort` in the terminal chat offers only what this AI has. */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));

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
const chat = (lines: string[], more: object) => talk(runNativeInteractiveSession, at, lines, more);
const gemini = { provider: "gemini", model: "gemini-3.6-flash", env: { GEMINI_API_KEY: "a-key-of-this-test" } };

test("a level by its name or from the list counts from the next question on, in a copy, and replaces a flag about thinking", async () => {
  const talked = await chat(["One", "/effort HIGH", "Two", "/effort", "3", "Three", "/effort", ""], { ...gemini, thinking: "enabled" });
  expect(flagIn(talked, "--effort")).toEqual([undefined, "high", "low"]);
  expect(flagIn(talked, "--thinking")).toEqual(["enabled", undefined, undefined]);
  expect(flagIn(talked, "--fork-from")).toEqual([undefined, "session-1", "session-2"]);
  expect(talked.said).toContain("high · Hard: this counts from your next question on.");
  expect(talked.said).toContain("1. auto · The AI decides 2. off · No thinking 3. low · A little");
  expect(talked.said).not.toContain("max · As hard as it can");
  expect(talked.said).toContain("Nothing was changed.");
}, 60_000);

test("a level that this AI lacks, and an AI without levels, are said", async () => {
  expect((await chat(["/effort max"], gemini)).problems).toEqual(["This AI has these levels: auto, off, low, medium, high."]);
  expect((await chat(["/effort"], { provider: "stub" })).problems).toEqual(["AMC cannot set this for this AI yet. The AI decides by itself."]);
  const mistral = await chat(["/effort high", "Hello"], { provider: "mistral", model: "mistral-large-latest", env: { MISTRAL_API_KEY: "a-key-of-this-test" } });
  expect(flagIn(mistral, "--effort")).toEqual(["high"]);
  const deepseek = await chat(["/effort high", "Hello"], { provider: "deepseek", model: "deepseek-v4-flash" });
  expect(deepseek.problems).toEqual([]);
  expect(flagIn(deepseek, "--effort")).toEqual(["high"]);
}, 60_000);
