/** A local chat through the driver and both views. Only the HTTP replies and the tool's result are scripted. */
import { rmSync } from "node:fs";
import { expect, test } from "vitest";
import { AgentDriver } from "../src/agent/agentDriver.js";
import { NO_HOOKS } from "../src/agent/loopTypes.js";
import { projectNativeRunDiagnostics } from "../src/agent/nativeFailureGuidance.js";
import { paramsFor, renderNotification } from "../src/cli-agent-options.js";
import { endedBadly, failCard } from "../src/console/assets/chat/fails.js";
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
import type { Entry } from "../src/studio/nativeTaskEntry.js";
import { FixedCredentials, loopHarness, ok, StubToolSeam } from "./helpers/agentLoopHarness.js";

const model = "small", provider = "ollama", window = 4096;
const large = "Earlier result. ".repeat(600);
const error = "request (5010 tokens) exceeds the available context size (4096 tokens), try increasing it";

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
