/** A local chat through the driver and both views. Only the HTTP replies and the tool's result are scripted. */
import { rmSync } from "node:fs";
import { expect, test } from "vitest";
import { AgentDriver } from "../src/agent/agentDriver.js";
import { NO_HOOKS } from "../src/agent/loopTypes.js";
import { projectNativeRunDiagnostics } from "../src/agent/nativeFailureGuidance.js";
import { paramsFor, renderNotification } from "../src/cli-agent-options.js";
import { endedBadly, failCard } from "../src/console/assets/chat/fails.js";
import { longLine } from "../src/console/assets/chat/near.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import { bodyFromChunks } from "../src/llm/adapter/transport.js";
import { createOllamaRoute } from "../src/llm/providers/ollamaRoute.js";
import { deriveSessionRequests } from "../src/llm/request/deriveRequest.js";
import { memoryOf } from "../src/session/memoryParts.js";
import { parseRequestHeaderMeta } from "../src/session/requestHeaderMeta.js";
import { createChatDisplay } from "../src/setup/nativeChatDisplay.js";
import { whyNoAnswer } from "../src/setup/nativeChatFailure.js";
import { lastAiFailure } from "../src/studio/nativePlanChat.js";
import { readNativeTaskProjection } from "../src/studio/nativeTaskProjection.js";
import { assertShortForm, placeShortForm } from "../src/studio/nativeTaskShorten.js";
import type { Entry } from "../src/studio/nativeTaskEntry.js";
import { FixedCredentials, loopHarness, ok, StubToolSeam } from "./helpers/agentLoopHarness.js";

import { verifyAgentRun } from "../src/agent/runReport.js";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { handoffDraftPrompt, writeHandoffDraft } from "../src/session/handoffDraft.js";
import { compactionReceipt } from "../src/session/surfaceCompactionValidation.js";
import { pinnedTrust } from "./helpers/trustContext.js";

import { stoppedAnswer } from "../src/setup/starterStatus.js";

const model = "small", provider = "ollama", window = 4096;
const large = "Earlier result. ".repeat(600);
const error = "request (5010 tokens) exceeds the available context size (4096 tokens), try increasing it";

test("when even the first question does not fit, the terminal names a larger memory or another model", () => {
  const diagnostics = [{ turn: 1, step: 1, guidance: { code: "CONTEXT_WINDOW_EXCEEDED" } }];
  const words = stoppedAnswer({ sessionId: "s", driverStatus: "idle", assistantText: [], endings: [{ reason: "error", turn: 1 }], diagnostics }, 1, null);
  expect(words).toContain("AMC's own words");
  expect(words).toContain("ai.memory-size");
  expect(words).not.toContain("/new");
});

test.each([false, true])("Ollama gets one shorter retry when a tool result can leave the chat (second refusal %s)", async refused => {
  const tools = new StubToolSeam({ read: async () => ok(large) });
  const h = loopHarness({ scripts: [], tools }), registry = new AdapterRegistry();
  registry.register(createOllamaRoute({ model }));
  const sent: Buffer[] = [], lines: string[] = [];
  const display = createChatDisplay({ write: text => lines.push(text), writeError: text => lines.push(text), columns: () => null, spinner: false });
  const llm = new LlmRuntime({ session: h.session, registry, credentials: new FixedCredentials(), transport: async request => {
    sent.push(Buffer.from(request.body));
    if (sent.length === 2 || refused && sent.length > 2) {
      return { status: 400, headers: { "content-type": "application/json" }, body: bodyFromChunks([JSON.stringify({ error })]) };
    }
    const message = sent.length === 1 ? { role: "assistant", content: "", tool_calls: [{ function: { name: "read", arguments: {} } }] }
      : { role: "assistant", content: "Done." };
    const frame = { model, created_at: "2026-12-24T09:00:00Z", message, done: true, done_reason: "stop", prompt_eval_count: 120, eval_count: 3 };
    return { status: 200, headers: { "content-type": "application/x-ndjson" }, body: bodyFromChunks([JSON.stringify(frame) + "\n"]) };
  } });
  const params = paramsFor(provider, 64, { model, contextWindow: String(window) });
  const driver = new AgentDriver({ session: h.session, llm, tools, systemPromptEventId: h.systemPromptEventId,
    route: { providerId: provider, model, params }, config: { compaction: { contextWindowTokens: window } },
    hooks: { ...NO_HOOKS, notify: note => { const line = renderNotification(note); if (line) display.child(line + "\n"); } } });
  try {
    driver.followup("Read the notes.");
    await driver.whenIdle();
    display.end();
    h.finish();
    const rows = h.events();
    expect(sent).toHaveLength(3);
    expect(sent[1]!.toString()).toContain(large);
    expect(sent[2]!.toString()).not.toContain(large);
    expect(sent[2]!.toString()).toContain("Read the notes.");
    for (const body of sent) expect(JSON.parse(body.toString())).toMatchObject({ truncate: false, options: { num_ctx: window } });
    for (const row of rows.filter(row => row.event_type === "request/header")) expect(parseRequestHeaderMeta(row.meta_json)?.params).toEqual(params);
    expect(deriveSessionRequests({ workspace: h.dir, sessionId: h.sessionId }).map(row => row.bytes)).toEqual(sent);
    expect(lines.join("").match(/AMC made the older part shorter and asks again\./g)).toHaveLength(1);
    expect(readNativeTaskProjection(h.dir, h.sessionId, "default").memory).not.toHaveProperty("answersLeftOut");
    const entry = { descriptor: { provider, sessionId: h.sessionId, agentId: "default" } } as Entry;
    const failure = lastAiFailure(h.dir, entry, null, 1);
    if (!refused) {
      expect(failure).toBeNull();
      expect(rows.filter(row => row.event_type === "turn/end").map(row => JSON.parse(row.meta_json).reason)).toEqual(["complete"]);
      return;
    }
    const diagnostics = projectNativeRunDiagnostics(rows, h.sessionId);
    const words = whyNoAnswer({ sessionId: h.sessionId, driverStatus: "idle", assistantText: [], endings: [{ reason: "error", turn: 1 }], diagnostics }, 1, display.failure());
    expect(words).toContain("This chat is too long for this AI. /compact makes it shorter");
    expect(failure).toMatchObject({ code: "CHAT_TOO_LONG" });
    const { canShorten } = await import("../src/console/assets/chat/shorten.js");
    const ai = { provider, model }, task = { ...ai, failure, state: "released", memory: memoryOf(rows) };
    const kind = endedBadly(task, null), short = canShorten({ readOnly: false }, task);
    const fail = { kind, ai, short };
    const card = String(failCard(fail));
    expect(card).toContain("This chat is too long");
    expect(card).toContain("Shorten now");
    expect(card).not.toContain(error);
  } finally { h.finish(); rmSync(h.dir, { recursive: true, force: true }); }
});

const wish = "Write a short form of this chat, so that the work can go on with it alone. Name the task, what was decided, what is done with the paths of the files, what was checked, what is open, and the next step. Do not use tools.";

test.each(["ordinary", "draft", "Shorten now", "Use it", "size unknown", "small tool", "limit", "words too long", "disabled", "remote", "cloud"])(
  "Ollama keeps every question and records each answer when a chat reaches its limit (%s)", async mode => {
    const tools = new StubToolSeam({ read: async () => ok("A small result") });
    const h = loopHarness({ scripts: [], tools }), registry = new AdapterRegistry();
    const trust = pinnedTrust([{ publicKeyPem: getPublicKeyPem(h.dir, "monitor"), purposes: ["ledger-row"] }]);
    const name = mode === "cloud" ? "small:cloud" : model;
    registry.register(createOllamaRoute({ model: name, ...(mode === "remote" ? { baseUrl: "https://example.invalid" } : {}) }));
    const sent: Buffer[] = [], lines: string[] = [];
    const display = createChatDisplay({ write: text => lines.push(text), writeError: text => lines.push(text), columns: () => null, spinner: false });
    const answers = ["First " + large, "Second " + large], questions = ["First question", "Second question"];
    const llm = new LlmRuntime({ session: h.session, registry, credentials: new FixedCredentials(), transport: async request => {
      sent.push(Buffer.from(request.body));
      if (request.body.length > 4 * window) {
        return { status: 400, headers: { "content-type": "application/json" }, body: bodyFromChunks([JSON.stringify({ error })]) };
      }
      const message = mode === "small tool" && sent.length === 1 ? { role: "assistant", content: "", tool_calls: [{ function: { name: "read", arguments: {} } }] }
        : { role: "assistant", content: answers[sent.length - (mode === "small tool" ? 2 : 1)] ?? "Done." };
      const frame = { model: name, created_at: "2026-12-24T09:00:00Z", message,
        done: true, done_reason: "stop", prompt_eval_count: Math.ceil(request.body.length / 4), eval_count: 3 };
      return { status: 200, headers: { "content-type": "application/x-ndjson" }, body: bodyFromChunks([JSON.stringify(frame) + "\n"]) };
    } });
    const known = mode !== "size unknown";
    const params = paramsFor(provider, 64, { model: name, ...(known ? { contextWindow: String(window) } : {}) });
    const driver = new AgentDriver({ session: h.session, llm, ...(mode === "small tool" ? { tools } : {}), systemPromptEventId: h.systemPromptEventId,
      route: { providerId: provider, model: name, params }, config: known ? { ...(mode === "limit" ? { maxStepsPerTurn: 1 } : {}), compaction: { contextWindowTokens: mode === "disabled" ? null : window } } : {},
      hooks: { ...NO_HOOKS, notify: note => { const line = renderNotification(note); if (line) display.child(line + "\n"); } } });
    const ask = async (question: string): Promise<void> => { driver.followup(question); await driver.whenIdle(); };
    try {
      for (const [index, question] of questions.entries()) {
        if (mode === "draft") {
          // A fork carries the earlier words outside its own turns.
          h.session.recordUserMessage(question);
          h.session.recordAssistantBlock({ blockIndex: index, blockKind: "text", content: answers[index]!, stopReason: null });
        } else await ask(question);
      }
      const before = sent.length, last = mode === "draft" ? handoffDraftPrompt() : mode === "Shorten now" ? wish : mode === "words too long" ? "More ".repeat(4000) : "Continue";
      await ask(last);
      display.end();
      const retry = !["disabled", "remote", "cloud", "limit"].includes(mode), done = retry && mode !== "words too long";
      expect(sent.length - before).toBe(retry ? 2 : 1);
      expect(sent[before]!.toString()).toContain(answers[0]);
      if (retry) {
        const body = sent.at(-1)!.toString();
        for (const question of [...questions, last]) expect(body).toContain(JSON.stringify(question).slice(1, -1));
        expect(body).not.toContain(answers[0]);
        if (mode === "small tool") expect(body).toContain("A small result");
        expect(body.includes(answers[1]!)).toBe(done);
        expect(lines.join("")).toContain(done ? "1 earlier answer" : "2 earlier answers");
        expect(lines.join("")).toContain("record and the chat on screen");
        if (done && mode === "ordinary") {
          await ask("One more");
          expect(sent.at(-1)!.toString()).not.toContain(answers[0]);
        }
      }
      if (mode === "Use it") {
        await ask(wish);
        expect(sent.at(-1)!.toString()).toContain(wish);
        expect(sent.at(-1)!.toString()).not.toContain(answers[0]);
        h.session.releaseWithoutClosing();
        h.abandon();
      }
      h.finish();
      if (mode === "draft") {
        const draft = writeHandoffDraft(h.dir, "parent", { route: { provider, model }, log: () => {} },
          () => ({ status: 0, stdout: JSON.stringify({ sessionId: h.sessionId }), stderr: "" }));
        expect(draft.leftOut).toBe(1);
      }
      const rows = h.events(), receipts = rows.filter(row => row.event_type === "loop/compact").map(compactionReceipt);
      if (mode === "Shorten now" || mode === "ordinary" || mode === "words too long") {
        const count = done ? 1 : 2, notice = `The AI no longer sees ${count} earlier answer${done ? "" : "s"}. The record and the chat on screen keep every answer.`;
        expect(lines.join("")).toContain(notice);
        const page = readNativeTaskProjection(h.dir, h.sessionId, "default");
        expect(page.memory.answersLeftOut).toEqual([{ message: 3, count }]);
        expect(String(longLine(page, { n: 3 }))).toContain(notice);
        expect(String(longLine(page, { n: 2 }))).toBe("");
        expect(readNativeTaskProjection(h.dir, h.sessionId, "default").memory).toEqual(page.memory);
        if (mode === "ordinary") {
          const { chatsEntrance, someone } = await import("./helpers/chatsEntrance.js");
          const studio = await chatsEntrance(h.dir, someone("3f0c2a52-6d1f-4c0a-9a53-0f3c5f1d2b77"));
          try {
            const opened = await studio.send("GET", `/terminal/${h.sessionId}?agentId=default`);
            expect(opened).toMatchObject({ status: 200, data: { memory: { answersLeftOut: page.memory.answersLeftOut } } });
          } finally { await studio.close(); }
        }
      }
      if (mode === "limit") expect(rows.some(row => row.event_type === "audit" && row.meta_json.includes("step limit leaves no room"))).toBe(true);
      expect(receipts).toHaveLength(done ? 1 : retry ? 2 : 0);
      for (const receipt of receipts) expect(receipt).toMatchObject({ mode: "drop", v: 2, trigger: { kind: "overflow", contextWindowTokens: known ? window : null } });
      const kept = rows.filter(row => row.event_type === "assistant/block" && JSON.parse(row.meta_json).blockKind === "text").map(row => readEventPayload(h.dir, row));
      expect(kept.slice(0, 2).map(item => item.status === "ok" && item.bytes.toString())).toEqual(answers);
      expect(JSON.parse(rows.filter(row => row.event_type === "turn/end").at(-1)!.meta_json).reason).toBe(done ? "complete" : "error");
      expect(deriveSessionRequests({ workspace: h.dir, sessionId: h.sessionId }).map(row => row.bytes)).toEqual(sent);
      const report = await verifyAgentRun(h.dir, h.sessionId, trust);
      expect(report.ok, JSON.stringify(report.sessionChainErrors)).toBe(true);
      if (mode === "Use it") {
        const before = readNativeTaskProjection(h.dir, h.sessionId, "default");
        expect(assertShortForm(before, 4)).toBe(false);
        placeShortForm(h.dir, h.sessionId, before, 4, trust);
        const reopened = readNativeTaskProjection(h.dir, h.sessionId, "default");
        expect(assertShortForm(reopened, 4)).toBe(true);
        expect(reopened.memory).toMatchObject({ placed: 4, answersLeftOut: [{ message: 3, count: 1 }] });
        expect(reopened.events.filter(event => event.kind === "assistant")).toHaveLength(4);
        expect((await verifyAgentRun(h.dir, h.sessionId, trust)).ok).toBe(true);
      }
    } finally { h.finish(); rmSync(h.dir, { recursive: true, force: true }); }
  });
