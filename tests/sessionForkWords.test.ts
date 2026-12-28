import { mkdtempSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LoopInbox } from "../src/agent/inbox.js";
import { recordNativeOrderedMessage } from "../src/agent/nativeOrderedMessage.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { recoverSession } from "../src/session/sessionRecovery.js";
import { forkSession } from "../src/session/sessionResume.js";
import { SessionService } from "../src/session/sessionService.js";
import { foldSurfaceEntries } from "../src/session/surfaceProjection.js";
import type { EvidenceEvent } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { imageInput } from "./fixtures/nativeAcpImageRuntime.js";

const identity = { agentId: "default", harnessVersion: "fork-words", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") };
const claimant = { pid: process.pid, hostId: hostname(), bootId: "fork-words", startedAt: 1_700_000_000 };
const roots: string[] = [], services: SessionService[] = [];
beforeEach(() => {
  for (const name of ["AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_NO_SIGN"]) vi.stubEnv(name, undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "disposable-fork-words-fixture");
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const service of services.splice(0)) { try { service.disposeWithoutClosing(); } catch { /* already closed */ } }
  for (const root of roots.splice(0)) { lockVault(root); rmSync(root, { recursive: true, force: true }); }
  vi.unstubAllEnvs();
});

function chat(backend: "sqlite" | "jsonl" = "sqlite"): { root: string; old: SessionService } {
  vi.stubEnv("AMC_SESSION_STORE", backend);
  const root = mkdtempSync(join(tmpdir(), "amc-fork-words-")), old = new SessionService(root);
  roots.push(root); initWorkspace({ workspacePath: root, agentId: "default", trustBoundaryMode: "isolated" });
  services.push(old); old.open(identity);
  return { root, old };
}
/** One message and its answer, as the runtime records them: the context of the step after the message, and a thought first. */
function say(session: SessionService, text: string, answer: string | null = `Answer to: ${text}`, reason: Parameters<SessionService["endTurn"]>[0]["reason"] = "complete", gemini = false): void {
  session.startTurn({ trigger: "user" }); session.recordUserMessage(text); session.recordUserMessage("Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\ncwd: /work"); session.startStep();
  const mark = (partIndex: number, partJson: string) => gemini ? { gemini: { version: 1 as const, responseId: "response", partIndex, partJson, headerEventId: "header" } } : {};
  session.recordAssistantBlock({ blockIndex: 0, blockKind: "thinking", content: "A thought.", stopReason: null, ...mark(0, '{"text":"A thought.","thought":true}') });
  if (answer !== null) session.recordAssistantBlock({ blockIndex: 1, blockKind: "text", content: answer, stopReason: "end_turn", ...mark(1, JSON.stringify({ text: answer })) });
  session.endStep({ stopReason: "end_turn", usage: null }); session.endTurn(reason === "cancelled" ? { reason, cause: { kind: "user" } } : { reason }); session.sealTurn();
}
function tool(session: SessionService): void {
  session.startTurn({ trigger: "user" }); session.recordUserMessage("Read the file."); session.startStep();
  session.recordToolCall({ toolCallId: "call", toolName: "fs.read", args: "{}", dispatch: "native", parentToken: null });
  session.recordToolResult({ toolCallId: "call", content: "text", outcome: "OK", exitCode: 0, timedOut: false, denied: false });
  session.endStep({ stopReason: "end_turn", usage: null }); session.endTurn({ reason: "complete" }); session.sealTurn();
}
function picture(session: SessionService): void {
  session.startTurn({ trigger: "user" }); session.startStep();
  const inbox = new LoopInbox(session, () => {});
  inbox.insert("next-turn", "", "followup", { wake: false, demotedFrom: null, parts: [{ type: "text", text: "What is this?" }, { type: "image", image: imageInput() }] });
  recordNativeOrderedMessage(session, inbox.claim("next-turn")[0]!);
  session.endStep({ stopReason: "end_turn", usage: null }); session.endTurn({ reason: "complete" }); session.sealTurn();
}
function rowsOf(root: string, sessionId?: string): EvidenceEvent[] {
  const store = openSessionEventStore(root, undefined, { readOnly: true });
  try { return [...(sessionId === undefined ? store.readAllEvents() : store.readSessionEvents(sessionId))]; } finally { store.close(); }
}
/** What an AI reads of a chat, one line for each part. */
function read(root: string, sessionId: string): string[] {
  const rows = rowsOf(root, sessionId), byId = new Map(rows.map(row => [row.id, row]));
  return foldSurfaceEntries(rows).map(entry => {
    const payload = readEventPayload(root, byId.get(entry.sourceEventId)!);
    return `${entry.role}: ${payload.status === "ok" ? payload.bytes.toString("utf8") : payload.status}`;
  });
}
function copy(root: string, parentSessionId: string, upTo?: number) {
  const { service, parent } = forkSession({ workspace: root, parentSessionId, claimant, ...identity, words: upTo === undefined ? {} : { upTo } });
  services.push(service);
  return { service, parent, sessionId: service.sessionId, words: read(root, service.sessionId) };
}
/** The refusal, after a look that it left nothing behind. */
function refusal(root: string, action: () => unknown): string {
  const before = rowsOf(root), opened = vi.spyOn(SessionService.prototype, "open");
  let message = "";
  try { action(); } catch (error) { message = (error as Error).message; }
  expect(message).not.toBe(""); expect(opened).not.toHaveBeenCalled(); expect(rowsOf(root)).toEqual(before);
  opened.mockRestore();
  return message;
}

describe("the words of a chat in a new chat", () => {
  test.each(["sqlite", "jsonl"] as const)("are the messages and the finished answers, each with the place it was copied from (%s)", backend => {
    const { root, old } = chat(backend);
    old.recordSystemPrompt("Instructions of the old chat.");
    say(old, "  First, with spaces. \n"); say(old, "Second.", "Answer from Google.", "complete", true);
    old.close({ reason: "completed" });
    const before = rowsOf(root, old.sessionId), { service, parent, words } = copy(root, old.sessionId);
    expect(words).toEqual(["user:   First, with spaces. \n", "assistant: Answer to:   First, with spaces. \n", "user: Second.", "assistant: Answer from Google."]);
    expect(parent).toEqual({ sessionId: old.sessionId, finalEventHash: before.at(-1)!.event_hash, seq: before.length - 1, forkTurn: 2 });
    const rows = service.readEvents(), copied = rows.filter(row => row.event_type === "user/message" || row.event_type === "assistant/block");
    expect(copied.map(row => (JSON.parse(row.meta_json) as { gemini?: unknown }).gemini)).toEqual([undefined, undefined, undefined, undefined]);
    const from = rows.flatMap(row => { const { forkSource, copiedEventId } = JSON.parse(row.meta_json) as { forkSource?: { eventId: string; eventHash: string }; copiedEventId?: string }; return forkSource ? [{ ...forkSource, copiedEventId }] : []; });
    expect(from.map(source => source.copiedEventId)).toEqual(copied.map(row => row.id));
    for (const [index, { eventId, eventHash }] of from.entries()) {
      const source = before.find(row => row.id === eventId)!;
      expect(source.event_hash).toBe(eventHash); expect(source.payload_sha256).toBe(copied[index]!.payload_sha256);
    }
    expect(rowsOf(root, old.sessionId)).toEqual(before);
  });

  test("end after the message that the person chose, also inside words that were copied before", () => {
    const { root, old } = chat();
    for (const text of ["One.", "Two.", "Three."]) say(old, text);
    old.close({ reason: "completed" });
    const upTo = (sessionId: string, message: number) => copy(root, sessionId, message);
    expect(upTo(old.sessionId, 0)).toMatchObject({ words: [], parent: { forkTurn: 0 } });
    expect(upTo(old.sessionId, 1)).toMatchObject({ words: ["user: One.", "assistant: Answer to: One."], parent: { forkTurn: 1 } });
    expect(upTo(old.sessionId, 3).words).toEqual(copy(root, old.sessionId).words);
    const second = upTo(old.sessionId, 2);
    say(second.service, "Another three.");
    expect(upTo(second.sessionId, 3).words).toEqual([...second.words, "user: Another three.", "assistant: Answer to: Another three."]);
    expect(upTo(second.sessionId, 2).words).toEqual(second.words);
    expect(upTo(second.sessionId, 1)).toMatchObject({ words: ["user: One.", "assistant: Answer to: One."], parent: { sessionId: second.sessionId, forkTurn: 0 } });
    expect(upTo(second.sessionId, 0).words).toEqual([]);
  });

  test("leave out an answer that was not finished, and keep the message", () => {
    const { root, old } = chat();
    say(old, "One.", "Half an answer", "error"); say(old, "Two.", null, "error"); say(old, "Three.", "As long as you allowed", "max_tokens");
    old.close({ reason: "completed" });
    expect(copy(root, old.sessionId).words).toEqual(["user: One.", "user: Two.", "user: Three.", "assistant: As long as you allowed"]);
  });

  test("count what the person added during an answer to the message before it", () => {
    const { root, old } = chat();
    old.startTurn({ trigger: "user" }); old.recordUserMessage("One."); old.startStep(); old.recordUserMessage("And shorter.");
    old.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "Short.", stopReason: "end_turn" });
    old.endStep({ stopReason: "end_turn", usage: null }); old.endTurn({ reason: "complete" }); old.sealTurn();
    say(old, "Two."); old.close({ reason: "completed" });
    expect(copy(root, old.sessionId, 1).words).toEqual(["user: One.", "user: And shorter.", "assistant: Short."]);
  });

  test("wait for the answer that is being written, and go on without one whose program ended", () => {
    const { root, old } = chat();
    say(old, "One."); old.startTurn({ trigger: "user" }); old.recordUserMessage("Two."); old.startStep();
    old.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "Half", stopReason: null });
    expect(refusal(root, () => copy(root, old.sessionId))).toMatch(/still alive/);
    expect(copy(root, old.sessionId, 1).words).toEqual(["user: One.", "assistant: Answer to: One."]);
    old.simulateCrash();
    vi.spyOn(process, "kill").mockImplementation(() => { throw Object.assign(new Error("no such process"), { code: "ESRCH" }); });
    expect(copy(root, old.sessionId)).toMatchObject({ words: ["user: One.", "assistant: Answer to: One.", "user: Two."], parent: { forkTurn: 1 } });
  });

  test.each([["a tool", tool], ["a picture", picture]] as const)("are refused when the copied part used %s, before a new chat exists", (_what, other) => {
    const { root, old } = chat();
    say(old, "One."); other(old); old.close({ reason: "completed" });
    expect(refusal(root, () => copy(root, old.sessionId))).toMatch(/AMC can copy only words\. Go on from an earlier message/);
    expect(copy(root, old.sessionId, 1).words).toEqual(["user: One.", "assistant: Answer to: One."]);
  });

  test.each([-1, 1.5, Number.NaN])("are refused for the message number %s", upTo => {
    const { root, old } = chat();
    say(old, "One."); old.close({ reason: "completed" });
    expect(refusal(root, () => copy(root, old.sessionId, upTo))).toMatch(/whole number from 0/);
  });
});

test.each(["blocked", "max_steps", "cancelled", "error"] as const)("a words copy keeps the question when an answer ended with %s", reason => {
  const { root, old } = chat();
  say(old, "Question", "Answer", reason);
  old.close({ reason: "completed" });
  expect(copy(root, old.sessionId).words).toEqual(["blocked", "max_steps"].includes(reason)
    ? ["user: Question", "assistant: Answer"] : ["user: Question"]);
});

test("a recovered interrupted answer leaves only its question in the copy", () => {
  const { root, old } = chat();
  old.startTurn({ trigger: "user" });
  old.recordUserMessage("Question");
  old.startStep();
  old.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "Partial", stopReason: null });
  old.simulateCrash();
  vi.spyOn(process, "kill").mockImplementation(() => { throw Object.assign(new Error("gone"), { code: "ESRCH" }); });
  expect(recoverSession({ workspace: root, sessionId: old.sessionId, claimant, force: true, close: true }).verdict).toBe("RECOVERED");
  expect(copy(root, old.sessionId).words).toEqual(["user: Question"]);
});
