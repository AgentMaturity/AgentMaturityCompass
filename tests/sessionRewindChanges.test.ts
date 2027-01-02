import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { Command } from "commander";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { registerSessionRewindCommand } from "../src/cli-session-rewind-command.js";
import { assertOwnerMode, setMode } from "../src/mode/mode.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { compared, sessionChanges } from "../src/session/sessionRewindChanges.js";
import { eraseSessionSpills } from "../src/session/spill/spillLifecycle.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
import { diff } from "../src/setup/chat-commands/diff.js";
import { lockVault } from "../src/vault/vault.js";
import { filesFolder, inOut, type FilesFolder } from "./helpers/chatWithFiles.js";

/**
 * What a chat changed in the files, read back from its signed record: one chat of eight answers, made once. The cases stand
 * in the order in which the folder changes under them, so the last ones find a changed file, deleted copies and an edited row.
 */
let folder: FilesFolder, chat: string;
const KEY = `ghp_${"a1B2".repeat(9)}`;
const started = process.cwd();
const patch = (...lines: string[]): Record<string, unknown> => ({ patch: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n") });
const files = (wanted = {}) => sessionChanges(folder.workspace, chat, wanted).files;
const file = (name: string, wanted = {}) => files(wanted).find((one) => one.path === inOut(name))!;

beforeAll(async () => {
  folder = filesFolder();
  writeFileSync(folder.out("note.txt"), "a\nb\nc\n");
  writeFileSync(folder.out("old.txt"), "same\n");
  chat = await folder.chat([
    ["fs.read", { path: inOut("note.txt") }],
    ["fs.write", { path: inOut("note.txt"), content: "a\nB\nc\n" }],
    ["fs.write", { path: inOut("new.txt"), content: `one\nkey ${KEY}\n` }],
    ["fs.write", { path: inOut("note.txt"), content: "a\nB\nC\n" }],
    ["fs.read", { path: inOut("old.txt") }],
    ["apply_patch", patch(`*** Update File: ${inOut("old.txt")}`, `*** Move to: ${inOut("moved.txt")}`, "@@", "-same", "+other", `*** Add File: ${inOut("added.txt")}`, "+first", "+second")],
    ["fs.write", { path: inOut("app.env"), content: "hello\n" }],
    ["bash", { command: "echo hi" }]
  ]);
  process.chdir(folder.workspace);
}, 180_000);
afterAll(() => { process.chdir(started); folder.close(); });
afterEach(() => { vi.restoreAllMocks(); process.exitCode = undefined; });

/** What the command prints, through the real command. */
async function run(...words: string[]): Promise<{ readonly out: string; readonly problem: string }> {
  const out: string[] = [], problem: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) => { out.push(String(line)); });
  vi.spyOn(console, "error").mockImplementation((line: unknown) => { problem.push(String(line)); });
  const program = new Command().exitOverride();
  registerSessionRewindCommand(program.command("session"));
  await program.parseAsync(["session", "changes", ...words], { from: "user" });
  return { out: out.join("\n"), problem: problem.join("\n") };
}
async function typed(words: string, sessionId: string | null = chat): Promise<string> {
  const said: string[] = [];
  const view = { workspace: folder.workspace, sessionId, say: (line: string) => { said.push(line); }, log: (line: string) => { said.push(line); } } as unknown as ChatCommandView;
  expect(await diff.run(words, view), "nothing that a command returns may become a question to the AI").toBeUndefined();
  return said.join("\n");
}

describe("what a chat changed in the files", () => {
  it("shows two changes of one file as one difference, and one answer alone", () => {
    expect(file("note.txt")).toMatchObject({ kind: "changed", added: 2, removed: 2, edits: false, answers: [2, 4], text: "@@ -1,3 +1,3 @@\n a\n-b\n-c\n+B\n+C" });
    // The text after answer 2 is the copy that AMC kept before answer 4.
    expect(file("note.txt", { answer: 2 })).toMatchObject({ added: 1, removed: 1, text: "@@ -1,3 +1,3 @@\n a\n-b\n+B\n c" });
    expect(files({ answer: 1 })).toEqual([]);
    expect(files({ path: inOut("note.txt") })).toHaveLength(1);
    expect(() => files({ answer: 99 })).toThrow("This chat has no answer 99. Its last answer is number 8.");
  });

  it("shows new, moved and removed files, hides keys, and names a closed file without its text", () => {
    expect(file("new.txt")).toMatchObject({ kind: "new", added: 2, removed: 0 });
    expect(file("new.txt").text).toContain("+key [AMC_REDACTED:");
    expect(file("added.txt")).toMatchObject({ kind: "new", added: 2, text: "@@ -0,0 +1,2 @@\n+first\n+second" });
    expect(file("old.txt")).toMatchObject({ kind: "removed", removed: 1, added: 0 });
    expect(file("moved.txt")).toMatchObject({ kind: "new", added: 1 });
    expect(file("app.env")).toMatchObject({ kind: "new", text: null, added: null, why: expect.stringContaining("only the name") });
    expect(JSON.stringify(files())).not.toContain(KEY);
    expect(JSON.stringify(files())).not.toContain("hello");
  });

  it("says how a file is that has no lines to show", () => {
    expect(compared("x", Buffer.from([0, 1]), Buffer.from("a\n"))).toMatchObject({ text: null, why: "This file is not text, so there are no lines to show." });
    expect(compared("x", Buffer.alloc(0), Buffer.alloc(0))).toMatchObject({ text: null, added: 0, why: "The file is empty." });
    expect(compared("x", Buffer.alloc(0), Buffer.from("a\n".repeat(50_001)))).toMatchObject({ text: null, why: "This file has too many lines to compare." });
    expect(compared("x", Buffer.alloc(0), Buffer.from("a\n".repeat(500)))).toMatchObject({ added: null, cut: true });
    expect(compared("x", Buffer.alloc(0), Buffer.from("a\n".repeat(500)), 1_000)).toMatchObject({ added: 500, cut: false });
  });

  it("answers in the terminal chat, for the last answer, one answer, and the whole chat", async () => {
    expect(await typed("")).toContain("Answer 8 changed no file with AMC's file tools. The whole chat: /diff chat");
    const one = await typed("2");
    expect(one).toContain("What answer 2 changed: 1 file");
    expect(one).toMatch(/workspace\/output\/note\.txt {2}\+1 −1\n {5}1 {3}a\n {5}2 - b\n {5}2 \+ B\n {5}3 {3}c/);
    expect(await typed("chat")).toContain("What this chat changed: 6 files");
    expect(await typed("", null)).toBe("Nothing changed in this chat yet.");
    await expect(typed("everything")).rejects.toThrow("Type /diff for the last answer");
  });

  it("answers as a command, for the newest chat and as JSON, and refuses what it does not know", async () => {
    expect((await run()).out).toContain("What this chat changed: 6 files");
    const { out } = await run(chat, "--answer", "4", "--json");
    expect(JSON.parse(out)).toMatchObject({ sessionId: chat, answer: 4, answers: 8, files: [{ path: inOut("note.txt"), added: 1, removed: 1 }] });
    const empty = mkdtempSync(join(tmpdir(), "amc-no-chat-"));
    process.chdir(empty);
    try { expect((await run()).problem).toContain("There is no chat in this folder yet. Start one with: amc"); }
    finally { process.chdir(folder.workspace); rmSync(empty, { recursive: true }); }
    expect(JSON.parse((await run(chat.slice(0, 4), "--json")).out)).toMatchObject({ sessionId: chat });
    expect((await run("no-such-chat")).problem).toContain("AMC has no chat with this number in this folder. To see the whole number of each chat, type: amc sessions list --full");
    expect((await run(chat, "--answer", "x")).problem).toContain("--answer takes the number of an answer, or last.");
    expect((await run(chat, "--git")).problem).toContain("leave out the chat");
    expect(process.exitCode).toBe(1);
  });

  it("is for the person: an agent in agent mode does not get the kept text of files", () => {
    expect(() => assertOwnerMode(folder.workspace, "session changes")).not.toThrow();
    setMode(folder.workspace, "agent");
    try { expect(() => assertOwnerMode(folder.workspace, "session changes")).toThrow(/blocked in agent mode/); }
    finally { setMode(folder.workspace, "owner"); }
  });

  it("shows the single changes when the file is another one now, and says it when the copies are gone too", () => {
    writeFileSync(folder.out("note.txt"), "written by the person\n");
    expect(file("note.txt")).toMatchObject({ edits: true, added: 2, removed: 2, text: "@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n@@ -1,3 +1,3 @@\n a\n B\n-c\n+C" });
    expect(readFileSync(folder.out("note.txt"), "utf8")).toBe("written by the person\n");
    expect(eraseSessionSpills({ workspace: folder.workspace, events: readNativeSessionEvents(folder.workspace, chat), scope: { sessionIds: [chat] }, reason: "fixture: the copies of this chat go" }).ok).toBe(true);
    expect(file("note.txt")).toMatchObject({ edits: true, added: 2, removed: 2 });
    expect(file("old.txt")).toMatchObject({ kind: "removed", text: null, why: expect.stringContaining("AMC did not keep the text of this file. Reason:") });
  });

  it("shows nothing from a record that is locked or was edited", async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
    lockVault(folder.workspace);
    expect(() => files()).toThrow("AMC could not read the record of this chat");
    const store = new Database(join(folder.workspace, ".amc", "evidence.sqlite"));
    store.exec("DROP TRIGGER IF EXISTS evidence_events_no_update");
    try {
      for (const { name } of store.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]) store.exec(`DROP TRIGGER "${name}"`);
      expect(store.prepare("UPDATE evidence_events SET meta_json = replace(meta_json, 'fs.write', 'fs.edit') WHERE session_id = ?").run(chat).changes).toBeGreaterThan(0);
    } finally { store.close(); }
    // MUTATION: read the rows without checking them, and the edited record is shown.
    expect(() => files()).toThrow("AMC could not check the record of this chat, so it shows and changes nothing. In a terminal, amc session check shows why.");
    expect((await run()).problem).toContain("AMC could not check the record of the chats in this folder.");
  });
});

it.each(["before", "between", "after"])("/diff explains a goal %s the answers", async when => {
  const { seedChat } = await import("./helpers/recordedChat.js");
  const fresh = filesFolder(), { workspace } = fresh;
  try {
    const goal = () => {
      const writer = seedChat(workspace, "goal", "Count", "One", { end: "active" });
      writer.recordLoopEvent({ kind: "delegation-started", childRunAs: "goal-round", childSessionId: "round-one",
        governedAs: "default", depth: 1, packetId: "goal-round-one" });
      writer.releaseWithoutClosing();
    };
    if (when === "before") goal();
    const writer = seedChat(workspace, "mine", "Read", "Done", { end: "active" });
    if (when === "between") goal();
    writer.startTurn({ trigger: "user" });
    writer.recordUserMessage("And now?");
    writer.endTurn({ reason: "complete" });
    writer.sealTurn();
    writer.releaseWithoutClosing();
    if (when === "after") goal();
    const lines: string[] = [], say = (line: string) => { lines.push(line); };
    await diff.run("", { workspace, sessionId: "mine", log: say, say } as unknown as ChatCommandView);
    expect(lines.join(" ").includes("A goal ran in this folder after the last answer.")).toBe(when === "after");
    expect(lines.join(" ").includes("/diff git shows all open changes")).toBe(when === "after");
  } finally { fresh.close(); }
});

it.each([false, true])("/diff git shows the folder before the first answer (open files %s)", async changed => {
  const git = await import("../src/toolhub/gitChanges.js");
  const note = { path: "goal.txt", kind: "new" as const, added: 1, removed: 0, text: "+Done", cut: false, edits: false, why: null, answers: [] };
  const read = vi.spyOn(git, "openGitChanges").mockResolvedValue({ files: changed ? [note] : [], more: false, filtered: new Set() });
  try {
    const shown = await typed("git", null);
    expect(read).toHaveBeenCalledWith(folder.workspace, {});
    if (changed) {
      expect(shown).toContain("Open changes of this Git folder, also those that you or a command made: 1 file");
      expect(shown).toContain("goal.txt");
    } else expect(shown).toBe("Nothing is open in this Git folder. Every change is in a commit.");
  } finally { read.mockRestore(); }
});
