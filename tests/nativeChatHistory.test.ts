/** Earlier questions of the terminal chat come from the signed record: real records, no list of its own. */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { LoopInbox } from "../src/agent/inbox.js";
import { addUser, initUsersConfig } from "../src/auth/authApi.js";
import { handoffDraftPrompt } from "../src/session/handoffDraft.js";
import { SessionService } from "../src/session/sessionService.js";
import { whereItStands } from "../src/setup/whereItStands.js";
import * as changes from "../src/session/sessionRewindChanges.js";
import { loadSessionEventHistory } from "../src/session/sessionEventHistory.js";
import { QUESTION_READY_AUDIT } from "../src/agent/handOver.js";
import { earlierQuestions, searchQuestions } from "../src/setup/nativeChatHistory.js";
import { listChats } from "../src/setup/nativeInteractiveNavigation.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";

const list = vi.hoisted(() => ({ asked: null as null | { source: (term?: string) => { name: string; value: number }[] }, answer: 0 as number | null }));
vi.mock("inquirer", () => ({ default: { createPromptModule: () => async ([question]: [typeof list.asked]) => {
  list.asked = question; if (list.answer === null) throw new Error("left"); return { taken: list.answer };
} } }));

let root: string;
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "history-fixture");
  root = mkdtempSync(join(tmpdir(), "amc-chat-history-")); initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

/** A chat as the engine leaves it: the question goes in through the signed queue, then into the conversation. */
function chat(questions: readonly string[], agentId = "default", auditType?: string): string {
  const session = new SessionService(root);
  session.open({ agentId, harnessVersion: "history", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") });
  const inbox = new LoopInbox(session, () => {});
  for (const question of questions) {
    inbox.insert("next-turn", question, "followup", { wake: true, demotedFrom: null });
    session.startTurn({ trigger: "user" });
    session.recordUserMessage("AMC says what the folder is.");
    session.recordUserMessage(question);
    if (auditType) session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType } });
    session.endTurn({ reason: "complete" }); session.sealTurn();
  }
  session.releaseWithoutClosing();
  return session.sessionId;
}

test("a chat left for three hours shows the last question and the file count on return", () => {
  const sessionId = chat(["First", "Read the notes"]);
  const last = loadSessionEventHistory({ workspace: root, sessionId }).events.filter(row => row.event_type === "loop/inbox").at(-1)!;
  const boundary = last.ts + 3 * 3_600_000;
  expect(whereItStands(root, sessionId, boundary - 1)?.away).toBe(false);
  expect(whereItStands(root, sessionId, boundary + 1)).toMatchObject({ away: true, line: expect.stringContaining('you asked "Read the notes". No file changed.') });
});

test("an empty chat has no recap", () => {
  expect(whereItStands(root, chat([]))).toBeNull();
});

test("the recap says when AMC cannot check the folder", () => {
  const id = chat(["Look"]);
  const failure = vi.spyOn(changes, "sessionChanges").mockImplementation(() => { throw new Error("unreadable"); });
  try { expect(whereItStands(root, id)?.line).toContain("AMC cannot say which files changed"); }
  finally { failure.mockRestore(); }
});

test.each([["NATIVE_PLAN_MODE", "A plan waits for your yes."], [QUESTION_READY_AUDIT, "The AI waits for your answer."]])(
  "the recap includes what waits after %s", (audit, line) => {
    expect(whereItStands(root, chat(["Look"], "default", audit))?.line).toContain(line);
  });

test("the newest question stands first, each one once, without what AMC adds and without other agents", () => {
  chat(["one", "two\nlines"]); chat(["of another agent"], "other"); chat(["three", "one", "look at @a.txt\n\nAttached file a.txt:\n```\nx\n```"]);
  expect(earlierQuestions(root, "default", null)).toEqual(["look at @a.txt", "one", "three", "two\nlines"]);
}, 60_000);

test("the question for a short form is AMC's own, so it stands neither among the questions nor among the chats", () => {
  chat(["one"]); const short = chat([handoffDraftPrompt("the numbers")]);
  expect(earlierQuestions(root, "default", null)).toEqual(["one"]);
  expect(listChats(root, "default").map(row => row.name)).toEqual(["one"]);
  expect(listChats(root, "default").some(row => row.chat.sessionId === short)).toBe(false);
}, 60_000);

test("with several accounts only an owner gets the questions of other chats", () => {
  const mine = chat(["mine"]); chat(["of somebody"]);
  initUsersConfig({ workspace: root, username: userInfo().username, password: "a-long-passphrase-1" });
  expect(earlierQuestions(root, "default", mine)).toEqual(["of somebody", "mine"]);
  addUser({ workspace: root, username: "second-person", roles: ["VIEWER"], password: "a-long-passphrase-2" });
  expect(earlierQuestions(root, "default", mine)).toEqual(["of somebody", "mine"]);
}, 60_000);

test("a person without that right gets the questions of this chat only", () => {
  const mine = chat(["mine"]); chat(["of somebody"]);
  initUsersConfig({ workspace: root, username: "the-owner", password: "a-long-passphrase-1" });
  addUser({ workspace: root, username: "second-person", roles: ["VIEWER"], password: "a-long-passphrase-2" });
  expect(whereItStands(root, mine)).toBeNull();
  expect(earlierQuestions(root, "default", mine)).toEqual(["mine"]);
  expect(earlierQuestions(root, "default", null)).toEqual([]);
}, 60_000);

test("a record that does not verify gives no questions", () => {
  chat(["one"]);
  const file = join(root, ".amc", "evidence.sqlite");
  expect(existsSync(file)).toBe(true);
  const db = new Database(file);
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all() as { name: string }[]) db.exec(`DROP TRIGGER "${name}"`);
  db.prepare("UPDATE evidence_events SET meta_json = replace(meta_json, '\"origin\":\"followup\"', '\"origin\":\"steer\"') WHERE event_type = 'loop/inbox'").run();
  db.close();
  expect(() => earlierQuestions(root, "default", null)).toThrow();
}, 60_000);

test("the list finds words in the whole question, shows one safe line each, and gives the question back", async () => {
  list.answer = 1;
  const questions = ["short", `first\nsecond \u001b[2J ${"x".repeat(300)} END`];
  await expect(searchQuestions(questions, new AbortController().signal)).resolves.toBe(questions[1]);
  expect(list.asked!.source("end").map(row => row.value)).toEqual([1]);
  expect(list.asked!.source()).toHaveLength(2);
  const { name } = list.asked!.source("END")[0]!;
  expect(name).toMatch(/^first second \\u001b\[2J x+\.\.\.$/);
  list.answer = null;
  await expect(searchQuestions(questions, new AbortController().signal)).resolves.toBeNull();
});
