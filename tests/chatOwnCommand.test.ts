/** `!command` typed in the chat of the terminal: AMC runs it, and the next message to the AI carries its output. */
import { expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));
const ran = vi.hoisted(() => [] as string[]);
vi.mock("../src/sandbox/fencedRun.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/sandbox/fencedRun.js")>(),
  shellFence: () => ({ kind: "seatbelt", available: () => ({ ok: true }), run: () => { throw new Error("no command of this test runs"); } }),
  fencedRun: async ({ command }: { readonly command: string }): Promise<SandboxOutcome> => {
    ran.push(command);
    return { confined: true, backend: "seatbelt", failure: null, exitCode: 0, timedOut: false, stdout: `output of ${command}\n`, stderr: "", writableRoots: [], treeExitProven: true };
  }
}));

import type { SandboxOutcome } from "../src/sandbox/sandboxTypes.js";
import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { commandFolder, rowsNamed, signCommands } from "./helpers/commandFolder.js";
import { asTerminal, talk } from "./helpers/terminalChat.js";

const at = commandFolder();
asTerminal();

test("the output goes along with the next message, !! stays out, and a ! in the middle is text", async () => {
  signCommands(at());
  const { questions, said, problems } = await talk(runNativeInteractiveSession, at(), ["!git status", "!!git log", "What changed? Look!", "Thanks"], { provider: "anthropic", model: "claude-opus-5" });
  expect(problems).toEqual([]);
  expect(ran).toEqual(["git status", "git log"]);
  expect(questions).toHaveLength(2);
  expect(questions[0]).toMatch(/^What changed\? Look!\n\n\[amc: output of commands that the person ran [\s\S]*\$ git status\noutput of git status\n/);
  expect(questions[0]).not.toContain("git log");
  expect(questions[1]).toBe("Thanks");
  expect(said).toContain("output of git log");
  expect(rowsNamed(at(), "PERSON_COMMAND").map(row => row.via)).toEqual(["chat", "chat"]);
}, 60_000);
