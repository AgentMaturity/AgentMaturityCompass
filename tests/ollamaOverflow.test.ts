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
import { PromptAssemblyRegistry } from "../src/prompt/assembly/promptRegistry.js";
import { ContextPluginHost } from "../src/prompt/context/contextHost.js";
import { createContextPreStep } from "../src/prompt/context/contextPreStep.js";
import { memoryOf, placedReason } from "../src/session/memoryParts.js";
import { recordHandoffNote } from "../src/session/handoffNote.js";
import { shortenParts } from "../src/session/shortenParts.js";
import { describeMeasuredLiveEntries } from "../src/session/surfaceCompaction.js";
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
import { compactionReceipt, isAnswerLeftOut } from "../src/session/surfaceCompactionValidation.js";
import { pinnedTrust } from "./helpers/trustContext.js";

import { stoppedAnswer } from "../src/setup/starterStatus.js";

const model = "small", provider = "ollama", window = 4096;
const large = "Earlier result. ".repeat(600);
const error = "request (5010 tokens) exceeds the available context size (4096 tokens), try increasing it";

test("when even the first question does not fit, the terminal names a larger memory or another model", () => {
  const diagnostics = [{ turn: 1, step: 1, guidance: { code: "CONTEXT_WINDOW_EXCEEDED" } }];
  const words = stoppedAnswer({ sessionId: "s", driverStatus: "idle", assistantText: [], endings: [{ reason: "error", turn: 1 }], diagnostics }, 1, null, false);
  expect(words).toContain("AMC's own words");
  expect(words).toContain("ai.memory-size");
  expect(words).not.toContain("/new");
});

test.each(["same context", "changed context and second refusal", "new input"])("Ollama gets one shorter retry when a tool result can leave the chat (%s)", async condition => {
  const refused = condition === "changed context and second refusal", steer = condition === "new input";
  const tools = new StubToolSeam({ read: async () => ok(large) });
  const h = loopHarness({ scripts: [], tools }), registry = new AdapterRegistry();
  registry.register(createOllamaRoute({ model }));
  const context = createContextPreStep({ registry: new PromptAssemblyRegistry(), host: new ContextPluginHost([
    { name: "fixture:desk", order: 1, collect: async ({ step }) => refused && step === 3 ? "Desk changed." : "Desk unchanged." }
  ]) });
  const sent: Buffer[] = [], lines: string[] = [];
  const display = createChatDisplay({ write: text => lines.push(text), writeError: text => lines.push(text), columns: () => null, spinner: false });
  const llm = new LlmRuntime({ session: h.session, registry, credentials: new FixedCredentials(), transport: async request => {
    sent.push(Buffer.from(request.body));
    if (sent.length === 2 && steer) driver.steer("Also look here.");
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
    hooks: { ...NO_HOOKS, preStep: context.preStep, notify: note => { const line = renderNotification(note); if (line) display.child(line + "\n"); } } });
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
    expect(sent[1]!.toString().match(/Desk unchanged\./g)).toHaveLength(2);
    expect(sent[2]!.toString().match(/Desk unchanged\./g)).toHaveLength(steer ? 3 : 2);
    expect(sent[2]!.toString().includes("Also look here.")).toBe(steer);
    expect(sent[2]!.toString().includes("Desk changed.")).toBe(refused);
    expect(rows.filter(row => row.event_type === "audit" && row.meta_json.includes("context-delivery"))).toHaveLength(refused || steer ? 3 : 2);
    for (const body of sent) expect(JSON.parse(body.toString())).toMatchObject({ truncate: false, options: { num_ctx: window } });
    for (const row of rows.filter(row => row.event_type === "request/header")) expect(parseRequestHeaderMeta(row.meta_json)?.params).toEqual(params);
    expect(deriveSessionRequests({ workspace: h.dir, sessionId: h.sessionId }).map(row => row.bytes)).toEqual(sent);
    const trust = pinnedTrust([{ publicKeyPem: getPublicKeyPem(h.dir, "monitor"), purposes: ["ledger-row"] }]);
    const report = await verifyAgentRun(h.dir, h.sessionId, trust);
    expect(report.ok, JSON.stringify(report.sessionChainErrors)).toBe(true);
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
  } finally { context.dispose(); h.finish(); rmSync(h.dir, { recursive: true, force: true }); }
});

const wish = "Write a short form of this chat, so that the work can go on with it alone. Name the task, what was decided, what is done with the paths of the files, what was checked, what is open, and the next step. Do not use tools.";

test.each(["automatic", "Use it", "/compact", "no room"])("a local retry leaves out ordinary answers before the short form (%s)", async mode => {
  const h = loopHarness({ scripts: [] }), registry = new AdapterRegistry();
  registry.register(createOllamaRoute({ model }));
  const trust = pinnedTrust([{ publicKeyPem: getPublicKeyPem(h.dir, "monitor"), purposes: ["ledger-row"] }]);
  const sent: Buffer[] = [], lines: string[] = [], short = "The gate is blue.", first = "Plan A. ".repeat(400), second = "Plan B. ".repeat(400);
  const display = createChatDisplay({ write: text => lines.push(text), writeError: text => lines.push(text), columns: () => null, spinner: false });
  let refuse = false, tokens = 100, answer = "";
  const llm = new LlmRuntime({ session: h.session, registry, credentials: new FixedCredentials(), transport: async request => {
    const body = Buffer.from(request.body);
    sent.push(body);
    if (refuse) {
      refuse = false;
      return { status: 400, headers: { "content-type": "application/json" }, body: bodyFromChunks([JSON.stringify({ error })]) };
    }
    const message = { role: "assistant", content: body.includes("[AMC automatic compaction") ? short : answer };
    const frame = { model, created_at: "2026-12-24T09:00:00Z", message, done: true, done_reason: "stop", prompt_eval_count: tokens, eval_count: 4 };
    return { status: 200, headers: { "content-type": "application/x-ndjson" }, body: bodyFromChunks([JSON.stringify(frame) + "\n"]) };
  } });
  const driver = new AgentDriver({ session: h.session, llm, systemPromptEventId: h.systemPromptEventId,
    route: { providerId: provider, model, params: paramsFor(provider, 64, { model, contextWindow: String(window) }) },
    config: { compaction: { contextWindowTokens: window, keepRecentSteps: 1 } },
    hooks: { ...NO_HOOKS, notify: note => { const line = renderNotification(note); if (line) display.child(line + "\n"); } } });
  const ask = async (question: string, text: string, measured = 100) => {
    answer = text; tokens = measured; driver.followup(question); await driver.whenIdle();
  };
  const place = async (message: number, words: string) => {
    await ask(wish, words);
    const page = readNativeTaskProjection(h.dir, h.sessionId, "default");
    expect(assertShortForm(page, message)).toBe(false);
    const entries = describeMeasuredLiveEntries(h.dir, h.session.readStoredEvents(), { trust });
    const parts = shortenParts(entries, h.session.readEvents(), [...page.messages.keys()].at(-1)!)!;
    parts.forEach((originEventIds, i) => h.session.dropSurfaceRange({ originEventIds, reason: placedReason(message, i + 1, parts.length) }));
  };
  try {
    if (mode === "/compact") recordHandoffNote(h.session, short, "parent");
    else if (mode === "automatic") await ask("Where was it?", "The old plan. ".repeat(100), 3800);
    else {
      for (const q of ["Where?", "How?", "Who?"]) await ask(q, "An older answer.");
      await place(4, short);
    }
    await ask("First plan?", first, mode === "automatic" ? 3800 : 100);
    await ask("Second plan?", second);
    const before = sent.length, all = mode === "no room", question = all ? "More ".repeat(3500) : "Keep going";
    refuse = true;
    await ask(question, "Done.");
    expect(sent).toHaveLength(before + 2);
    const refused = sent[before]!.toString(), retry = sent.at(-1)!.toString();
    expect(refused).toContain(short);
    expect(refused).toContain(first);
    expect(retry).toContain(question);
    expect(retry).not.toContain(first);
    expect(retry.includes(second)).toBe(!all);
    expect(retry.includes(short)).toBe(!all);
    if (all) {
      const rows = h.session.readEvents();
      const lost = rows.filter(row => row.event_type === "loop/compact").map(compactionReceipt).filter(isAnswerLeftOut);
      const words = lost.map(mark => readEventPayload(h.dir, rows.find(row => row.id === mark.sources[0]!.sourceEventId)!));
      expect(words.map(item => item.status === "ok" && item.bytes.toString())).toEqual([first, second, short]);
      await place(8, "The gate is green.");
      await ask("What next?", first);
      refuse = true;
      await ask("Go on.", "Finished.");
      expect(sent.at(-1)!.toString()).toContain("The gate is green.");
      expect(sent.at(-1)!.toString()).not.toContain(first);
    } else {
      refuse = true;
      await ask("Last question", "Finished.");
      expect(sent.at(-1)!.toString()).toContain(short);
      expect(sent.at(-1)!.toString()).not.toContain(second);
    }
    display.end();
    h.finish();
    const notice = all ? "The AI no longer sees the short form of this chat and 2 earlier answers. The record and the chat on screen keep everything."
      : "The AI no longer sees 2 earlier answers. The record and the chat on screen keep every answer.";
    expect(lines.join("")).toContain(notice);
    if (mode === "automatic") expect(lines.join("")).toContain("If the next question has no room, the AI no longer gets its oldest answers.");
    const page = readNativeTaskProjection(h.dir, h.sessionId, "default");
    expect(String(longLine(page, { n: all ? 7 : page.memory.answersLeftOut?.at(-1)?.message }))).toContain(notice);
    if (all) {
      const later = "The AI no longer sees an earlier short form of this chat and 3 earlier answers.";
      expect(lines.join("")).toContain(later);
      expect(String(longLine(page, { n: 10 }))).toContain(later);
    }
    expect(deriveSessionRequests({ workspace: h.dir, sessionId: h.sessionId }).map(row => row.bytes)).toEqual(sent);
    expect((await verifyAgentRun(h.dir, h.sessionId, trust)).ok).toBe(true);
  } finally { h.finish(); rmSync(h.dir, { recursive: true, force: true }); }
});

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

test("what the AI has said in the running answer never leaves, also when nothing else is left", async () => {
  const tools = new StubToolSeam({ read: async () => ok("A small result") }), sent: Buffer[] = [];
  const h = loopHarness({ scripts: [], tools }), registry = new AdapterRegistry();
  registry.register(createOllamaRoute({ model }));
  const llm = new LlmRuntime({ session: h.session, registry, credentials: new FixedCredentials(), transport: async request => {
    sent.push(Buffer.from(request.body));
    if (sent.length > 1) return { status: 400, headers: { "content-type": "application/json" }, body: bodyFromChunks([JSON.stringify({ error })]) };
    const frame = { model, created_at: "2026-12-24T09:00:00Z", message: { role: "assistant", content: large, tool_calls: [{ function: { name: "read", arguments: {} } }] },
      done: true, done_reason: "stop", prompt_eval_count: 120, eval_count: 3 };
    return { status: 200, headers: { "content-type": "application/x-ndjson" }, body: bodyFromChunks([JSON.stringify(frame) + "\n"]) };
  } });
  const driver = new AgentDriver({ session: h.session, llm, tools, systemPromptEventId: h.systemPromptEventId, hooks: NO_HOOKS,
    route: { providerId: provider, model, params: paramsFor(provider, 64, { model, contextWindow: String(window) }) }, config: { compaction: { contextWindowTokens: window } } });
  try {
    driver.followup("Read the notes.");
    await driver.whenIdle();
    h.finish();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.toString()).toContain(large);
    expect(h.events().filter(row => row.event_type === "loop/compact")).toEqual([]);
  } finally { h.finish(); rmSync(h.dir, { recursive: true, force: true }); }
});
