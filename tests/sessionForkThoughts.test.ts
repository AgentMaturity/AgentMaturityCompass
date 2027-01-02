/**
 * A copied chat whose AI had been thinking can go on. The thought is copied for the record. It goes back only to the
 * company whose AI had it, and only where that company takes whole thoughts of earlier answers back.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { deriveSessionRequests } from "../src/llm/request/deriveRequest.js";
import { prepareRequest } from "../src/llm/request/prepareRequest.js";
import { forkSession } from "../src/session/sessionResume.js";
import { SessionService } from "../src/session/sessionService.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";

const identity = { agentId: "default", harnessVersion: "fork-thoughts", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") };
const claimant = { pid: process.pid, hostId: hostname(), bootId: "fork-thoughts", startedAt: 1_700_000_000 };
const THOUGHT = "The person wants the short way.";
const read = { name: "fs.read", description: "Read a file", parameters: { type: "object", properties: {} } };
/** A company, its AI, and the format in which AMC asks it. */
const claude = { providerId: "anthropic", model: "claude-opus-5-6", encoderId: "anthropic-messages", encoderVersion: 6, params: { max_tokens: 64 } };
const openaiChat = { providerId: "openai", model: "gpt-5", encoderId: "openai-chat", encoderVersion: 6, params: { max_tokens: 64 } };
const openaiResponses = { providerId: "openai-responses", model: "gpt-5", encoderId: "openai-responses", encoderVersion: 5, params: { max_output_tokens: 64 } };
const deepseek = { providerId: "deepseek", model: "deepseek-chat", encoderId: "deepseek-chat", encoderVersion: 2, params: { max_tokens: 64, thinking: { type: "enabled" } } };
const deepseekPlain = { ...deepseek, params: { max_tokens: 64, thinking: { type: "disabled" } } };
const ollama = { providerId: "ollama", model: "qwen3", encoderId: "ollama-chat", encoderVersion: 1, params: { max_tokens: 64 } };
type Ai = Omit<typeof claude, "params"> & { readonly params: Record<string, unknown> };

let root = "";
const services: SessionService[] = [];
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "amc-fork-thoughts-"));
  initWorkspace({ workspacePath: root, agentId: "default", trustBoundaryMode: "isolated" });
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const service of services.splice(0)) { try { service.disposeWithoutClosing(); } catch { /* already closed */ } }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Asks an AI in this chat, and gives back what goes out, as AMC builds it again later from the signed rows. */
function ask(chat: SessionService, ai: Ai, tools: readonly typeof read[] | null): string {
  const system = chat.recordSystemPrompt("Be short.");
  chat.startTurn({ trigger: "user" }); chat.recordUserMessage("A question."); chat.startStep();
  prepareRequest(chat, { ...ai, tools, systemPromptEventId: system.eventId });
  const again = deriveSessionRequests({ workspace: chat.workspace, sessionId: chat.sessionId }).at(-1)!;
  expect(again.status).toBe("reconstructed");
  return again.bytes!.toString("utf8");
}
function finish(chat: SessionService): string {
  chat.endStep({ stopReason: "end_turn", usage: null }); chat.endTurn({ reason: "complete" }); chat.sealTurn();
  const id = chat.sessionId; chat.close({ reason: "completed" });
  return id;
}
/** A finished chat with one answer. The AI thought first, and used a tool when `tools` offers one. */
function thinkingChat(ai: Ai, tools: readonly typeof read[] | null): string {
  const chat = new SessionService(root); services.push(chat); chat.open(identity);
  ask(chat, ai, tools);
  chat.recordAssistantBlock({ blockIndex: 0, blockKind: "thinking", content: THOUGHT, stopReason: null });
  if (tools) {
    chat.recordToolCall({ toolCallId: "call-1", toolName: "fs.read", args: "{}", dispatch: "native", parentToken: null });
    chat.recordToolResult({ toolCallId: "call-1", content: "text", outcome: "OK", exitCode: 0, timedOut: false, denied: false });
  } else chat.recordAssistantBlock({ blockIndex: 1, blockKind: "text", content: "An answer.", stopReason: "end_turn" });
  return finish(chat);
}
function copy(parentSessionId: string): SessionService {
  const { service } = forkSession({ workspace: root, parentSessionId, claimant, ...identity });
  services.push(service);
  return service;
}
function thoughts(chat: SessionService): number {
  return chat.readEvents().filter(row => row.event_type === "assistant/block" && (JSON.parse(row.meta_json) as { blockKind: string }).blockKind === "thinking").length;
}

describe("a copy of a chat whose AI had been thinking", () => {
  test.each([
    ["Claude, with a tool", claude, [read], false],
    ["Claude, without tools", claude, null, false],
    ["OpenAI, with a tool", openaiChat, [read], false],
    ["OpenAI's newer way, with a tool", openaiResponses, [read], false],
    ["DeepSeek, with a tool", deepseek, [read], true],
    ["an AI on this computer, without tools", ollama, null, true]
  ] as const)("goes on with the same AI: %s", (_, ai, tools, goesBack) => {
    const copied = copy(thinkingChat(ai, tools));
    expect(thoughts(copied)).toBe(1);
    expect(ask(copied, ai, tools).includes(THOUGHT)).toBe(goesBack);
  });

  test("goes on without tools at DeepSeek, which takes thoughts back only together with tools", () => {
    const copied = copy(thinkingChat(deepseekPlain, null));
    expect(ask(copied, deepseekPlain, null)).not.toContain(THOUGHT);
  });

  test.each([
    ["DeepSeek to Claude", deepseek, claude],
    ["Claude to an AI on this computer", claude, ollama],
    ["an AI on this computer to DeepSeek", ollama, deepseekPlain]
  ] as const)("goes on with an AI of another company, which never gets the thought: %s", (_, before, after) => {
    const copied = copy(thinkingChat(before, null));
    expect(ask(copied, after, null)).not.toContain(THOUGHT);
    expect(thoughts(copied)).toBe(1);
  });

  test("stays the same in a copy of the copy", () => {
    const first = copy(thinkingChat(deepseek, [read]));
    first.startTurn({ trigger: "user" }); first.recordUserMessage("Only words."); first.startStep();
    const second = copy(finish(first));
    expect(ask(second, deepseek, [read])).toContain(THOUGHT);
  });

  test("a copy from before this mark is read as it was then: refused, and not guessed", () => {
    const original = SessionService.prototype.recordProjectedEvidence;
    vi.spyOn(SessionService.prototype, "recordProjectedEvidence").mockImplementation(function (this: SessionService, row) {
      const { copiedThought: _, ...meta } = row.meta as { copiedThought?: true };
      return original.call(this, { ...row, meta });
    });
    const copied = copy(thinkingChat(claude, null));
    expect(() => ask(copied, claude, null)).toThrow("no recorded provider signature");
  });
});

import { copyOfRows, placeInCopy } from "../src/session/chatCopyRow.js";

test.each(["whole", "words"])("a %s copy of the chat keeps its folder copy", kind => {
  const chat = new SessionService(root);
  services.push(chat);
  chat.open(identity);
  placeInCopy(chat, "garden");
  ask(chat, claude, null);
  chat.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "An answer.", stopReason: "end_turn" });
  const parentSessionId = finish(chat);
  const { service } = forkSession({ workspace: root, parentSessionId, claimant, ...identity, ...(kind === "words" && { words: {} }) });
  services.push(service);
  expect(copyOfRows(service.readEvents())).toBe("garden");
});
