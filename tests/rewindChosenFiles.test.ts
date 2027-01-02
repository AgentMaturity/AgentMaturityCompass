import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { Command } from "commander";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { registerSessionRewindCommand } from "../src/cli-session-rewind-command.js";
import { setMode } from "../src/mode/mode.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { describeSessionRewinds, rewindForFork, rewindVerificationErrors } from "../src/session/sessionRewindEvidence.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
import { rewind } from "../src/setup/chat-commands/rewind.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { filesFolder, inOut, type FilesFolder } from "./helpers/chatWithFiles.js";

/** Chosen files go back, in a terminal: `amc session rewind --file`, and /rewind in the open chat. The cases stand in the order in which the folder changes. */
let folder: FilesFolder, chat: string;
const started = process.cwd(), text = (name: string) => readFileSync(folder.out(name), "utf8");

beforeAll(async () => {
  folder = filesFolder();
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, "");
  writeFileSync(folder.out("a.txt"), "a0\n");
  chat = await folder.chat([
    ["fs.read", { path: inOut("a.txt") }],
    ["fs.write", { path: inOut("a.txt"), content: "a2\n" }],
    ["fs.write", { path: inOut("b.txt"), content: "b3\n" }],
    ["fs.write", { path: inOut("a.txt"), content: "a4\n" }],
    ["fs.write", { path: inOut("c.txt"), content: "c5\n" }]
  ]);
  process.chdir(folder.workspace);
  Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
}, 180_000);
afterAll(() => { process.chdir(started); delete (process.stdin as { isTTY?: boolean }).isTTY; folder.close(); });
afterEach(() => { vi.restoreAllMocks(); process.exitCode = undefined; });

async function command(answer: string | null, ...words: string[]): Promise<{ out: string; problem: string }> {
  const out: string[] = [], problem: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) => { out.push(String(line)); });
  vi.spyOn(console, "error").mockImplementation((line: unknown) => { problem.push(String(line)); });
  const program = new Command().exitOverride();
  registerSessionRewindCommand(program.command("session"), () => Promise.resolve(answer));
  await program.parseAsync(["session", "rewind", chat, ...words], { from: "user" });
  return { out: out.join("\n"), problem: problem.join("\n") };
}
async function typed(words: string, answer: string | null, which = rewind, sessionId: string | null = chat): Promise<string> {
  const said: string[] = [], line = (words: string): void => { said.push(words); };
  const view = { workspace: folder.workspace, sessionId, say: line, log: line, error: line, question: (ask: string) => { line(ask); return Promise.resolve(answer); } } as unknown as ChatCommandView;
  expect(await which.run(words, view), "nothing that a command returns may become a question to the AI").toBeUndefined();
  return said.join("\n");
}

test("the command puts back the one file that was named, and the record says that it was a choice", async () => {
  const none = await command("rewind", "--to-turn", "1", "--file", inOut("other.txt"));
  expect(none.problem).toContain(`No file tool of this session changed ${inOut("other.txt")} after turn 1. Nothing was changed.`);
  const { out, problem } = await command("rewind", "--to-turn", "4", "--file", inOut("c.txt"));
  expect(problem).toBe("");
  expect(out).not.toContain("--fork-from");
  expect([existsSync(folder.out("c.txt")), text("a.txt"), text("b.txt")]).toEqual([false, "a4\n", "b3\n"]);
  const rows = readNativeSessionEvents(folder.workspace, chat);
  expect(rewindVerificationErrors(folder.workspace, chat, rows)).toEqual([]);
  expect(rewindForFork(folder.workspace, chat, rows)).toBeNull();
  expect(describeSessionRewinds(folder.workspace, chat, rows).join("\n")).toMatch(/Chosen files rewound to turn 4 .*\(at a terminal, no sign-in\).*the session goes on as it is/);
}, 60_000);

test("/rewind shows the files, names the later answer that goes too, and changes nothing without the word", async () => {
  for (const answer of ["yes", "", null]) {
    const said = await typed("2", answer);
    expect(said).toContain(`${inOut("a.txt")}: the text from before comes back. What answer 4 wrote in it goes too.`);
    expect(said).toContain("What the AI wrote in these files is gone afterwards.");
    expect(said).toMatch(/No file was changed\.$/);
  }
  expect(text("a.txt")).toBe("a4\n");
  const first = await typed("1", "rewind");
  expect(first.split("\n")[0]).toBe("Answer 1 changed no file with the file tools of AMC.");
  expect(first).toContain("With both, what later answers changed goes back:");
  expect(first).toContain(`${inOut("a.txt")}: the text from before comes back.`);
  expect(first).toContain(`${inOut("b.txt")}: goes away, the AI made it.`);
  expect(first).toContain(`${inOut("c.txt")}: is back already.`);
  expect(first).toContain("chat: only the chat goes back, in a copy. The files stay as they are now.");
  expect(first).toMatch(/No file was changed\.$/);
  expect(text("a.txt")).toBe("a4\n");
  expect(await typed("", "rewind", rewind, null)).toBe("Nothing changed in this chat yet.");
  await expect(typed("all", "rewind")).rejects.toThrow("Type /rewind for the last answer, /rewind 2 for answer 2, or /rewind chat for the whole chat.");
});

test("a program that an AI started, a program without a person and agent mode are refused", async () => {
  vi.stubEnv("CLAUDECODE", "1");
  await expect(typed("2", "rewind")).rejects.toThrow("Only a person at a terminal can put files back");
  vi.stubEnv("CLAUDECODE", "");
  Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: false });
  await expect(typed("2", "rewind")).rejects.toThrow("Only a person at a terminal can put files back");
  Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
  setMode(folder.workspace, "agent");
  try { await expect(typed("2", "rewind")).rejects.toThrow("this workspace is in agent mode"); } finally { setMode(folder.workspace, "owner"); }
  expect(text("a.txt")).toBe("a4\n");
});

test("/rewind puts the files of an answer back and leaves what a person wrote since", async () => {
  const said = await typed("2", "rewind");
  expect(said).toContain(`Put back: ${inOut("a.txt")}.`);
  expect(said).toContain("I put these files back to the state before your answer 2.");
  expect([text("a.txt"), text("b.txt"), process.cwd()]).toEqual(["a0\n", "b3\n", folder.workspace]);
  writeFileSync(folder.out("b.txt"), "mine\n");
  const whole = await typed("chat", "rewind");
  expect(whole).toContain(`${inOut("b.txt")}: It changed after this answer, by you or by a program`);
  expect(whole).toContain("Nothing to put back.");
  expect(text("b.txt")).toBe("mine\n");
}, 60_000);

test("/rewind accepts a unique short name and asks for the path when two files share it", async () => {
  mkdirSync(folder.out("other"), { recursive: true });
  const id = await folder.chat([
    ["fs.write", { path: inOut("keep.txt"), content: "keep" }],
    ["fs.write", { path: inOut("chosen.txt"), content: "answer two" }],
    ["fs.write", { path: inOut("other/keep.txt"), content: "other" }]
  ]);
  await expect(typed("chat keep.txt", "rewind", rewind, id)).rejects.toThrow("More than one file has this name");
  expect(await typed("2 chosen.txt", "rewind", rewind, id)).toContain("Taken away, because the AI had made it: " + inOut("chosen.txt"));
  expect(existsSync(folder.out("chosen.txt"))).toBe(false);
  expect([text("keep.txt"), text("other/keep.txt")]).toEqual(["keep", "other"]);
}, 60_000);
