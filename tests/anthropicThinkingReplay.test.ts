/**
 * HP-53 (history rule 2): Claude thinking blocks go back only within the current tool-use turn, exactly as received.
 * Only the HTTP transport is scripted: the Anthropic adapter, recorder, request assembly, anthropic-messages@6 encoder,
 * signed ledger and re-derivation are the real code. NOT checked against Anthropic's live API; the request shape is
 * checked against the documented rules (thinking before tool_use in the same assistant message, passed back unchanged
 * within a tool-use turn, redacted thinking passed back as received, earlier turns' thinking may be left out from the
 * front of the history).
 */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { LocalCredentialsService } from "../src/credentials/localCredentialsService.js";
import { SessionService } from "../src/session/sessionService.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime, type LlmCallSpec, type PreparedCall } from "../src/llm/adapter/llmRuntime.js";
import type { HttpRequest, HttpResponse, HttpTransport } from "../src/llm/adapter/transport.js";
import { anthropicAdapter } from "../src/llm/providers/anthropicAdapter.js";
import { deriveSessionRequests } from "../src/llm/request/deriveRequest.js";
import type { ToolSchema } from "../src/llm/request/requestSpec.js";
import type { StreamChunk } from "../src/llm/streamChunk.js";
import { stepUsage } from "./helpers/stepUsage.js";

const MODEL = "claude-fixture-a", OTHER_MODEL = "claude-fixture-b";
const folders: string[] = [];
const writers = new Set<SessionService>();
const stores: LocalCredentialsService[] = [];
afterEach(async () => {
  for (const writer of writers) writer.disposeWithoutClosing();
  writers.clear();
  for (const store of stores.splice(0)) await store.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

type Thinking = { readonly text?: string; readonly signature?: string; readonly redacted?: string };
type Then = { readonly tool: string } | { readonly text: string };

/** One SSE response: an optional thinking (or redacted thinking) block, then a tool call or text. */
function sse(thinking: Thinking | null, then: Then): HttpResponse {
  const frames: [string, Record<string, unknown>][] = [["message_start", { message: { usage: { input_tokens: 9, output_tokens: 0 } } }]];
  let index = 0;
  if (thinking !== null) {
    if (thinking.redacted !== undefined) {
      frames.push(["content_block_start", { index, content_block: { type: "redacted_thinking", data: thinking.redacted } }]);
    } else {
      frames.push(["content_block_start", { index, content_block: { type: "thinking", thinking: "" } }]);
      if (thinking.text !== undefined && thinking.text.length > 0) {
        frames.push(["content_block_delta", { index, delta: { type: "thinking_delta", thinking: thinking.text.slice(0, 5) } }]);
        frames.push(["content_block_delta", { index, delta: { type: "thinking_delta", thinking: thinking.text.slice(5) } }]);
      }
      if (thinking.signature !== undefined) {
        // Split across two deltas: the recorder must join them, not keep the last one.
        frames.push(["content_block_delta", { index, delta: { type: "signature_delta", signature: thinking.signature.slice(0, 4) } }]);
        frames.push(["content_block_delta", { index, delta: { type: "signature_delta", signature: thinking.signature.slice(4) } }]);
      }
    }
    frames.push(["content_block_stop", { index }]);
    index += 1;
  }
  if ("tool" in then) {
    frames.push(["content_block_start", { index, content_block: { type: "tool_use", id: then.tool, name: "echo", input: {} } }]);
    frames.push(["content_block_delta", { index, delta: { type: "input_json_delta", partial_json: "{\"text\":\"ping\"}" } }]);
  } else {
    frames.push(["content_block_start", { index, content_block: { type: "text", text: "" } }]);
    frames.push(["content_block_delta", { index, delta: { type: "text_delta", text: then.text } }]);
  }
  frames.push(["content_block_stop", { index }]);
  frames.push(["message_delta", { delta: { stop_reason: "tool" in then ? "tool_use" : "end_turn" }, usage: { output_tokens: 5 } }]);
  frames.push(["message_stop", {}]);
  const bytes = Buffer.from(frames.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`).join(""));
  return { status: 200, headers: { "content-type": "text/event-stream" }, body: (async function* () { yield bytes; })() };
}

const echo: ToolSchema = { name: "echo", description: "Echo text back", parameters: { type: "object", properties: { text: { type: "string" } } } };

function harness(script: HttpResponse[]) {
  const workspace = mkdtempSync(join(tmpdir(), "amc-anthropic-thinking-"));
  folders.push(workspace);
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  const session = new SessionService(workspace);
  writers.add(session);
  session.open({ agentId: "default", harnessVersion: "thinking-fixture", compositionDigest: "thinking-fixture-composition", policyDigest: "thinking-fixture-policy" });
  const system = session.recordSystemPrompt("Use the echo tool when asked.");
  session.startTurn({ trigger: "user" });
  session.recordUserMessage("Echo ping twice, then answer.");
  session.startStep();
  const credentials = new LocalCredentialsService({ env: {}, homeDir: join(workspace, "empty-credentials"), projectDir: null, workspace: null, includeDotenv: false, watch: false });
  stores.push(credentials);
  const sent: HttpRequest[] = [];
  const transport: HttpTransport = async request => {
    sent.push({ ...request, body: Buffer.from(request.body) });
    const next = script.shift();
    if (!next) throw new Error("Unexpected fixture transport dispatch");
    return next;
  };
  const registry = new AdapterRegistry();
  registry.register({ providerId: "fixture-anthropic", adapter: anthropicAdapter, baseUrl: "https://anthropic.invalid", credentialRef: null, models: [MODEL, OTHER_MODEL] });
  const runtime = new LlmRuntime({ session, credentials, registry, transport });
  const spec = (model = MODEL): LlmCallSpec => ({ providerId: "fixture-anthropic", model, params: { max_tokens: 64, stream: true }, tools: [echo], systemPromptEventId: system.eventId });
  const calls: PreparedCall[] = [];
  const step = async (model = MODEL): Promise<PreparedCall> => {
    const call = runtime.prepare(spec(model));
    calls.push(call);
    const chunks: StreamChunk[] = [];
    for await (const chunk of call.stream()) chunks.push(chunk);
    for (const chunk of chunks) {
      if (chunk.type === "block-end" && chunk.block.kind === "tool_use") {
        session.recordToolResult({ toolCallId: chunk.block.id, outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: "pong" });
      }
    }
    session.endStep({ stopReason: call.settled?.assembly.finishReason?.kind ?? "error", usage: stepUsage(call.settled?.assembly.usage) });
    session.startStep();
    return call;
  };
  const laterUser = (text: string) => {
    session.endStep({ stopReason: "stop", usage: null });
    session.endTurn({ reason: "complete" }); session.sealTurn();
    session.startTurn({ trigger: "user" }); session.recordUserMessage(text); session.startStep();
  };
  const close = () => {
    session.endStep({ stopReason: "stop", usage: null });
    session.endTurn({ reason: "complete" }); session.sealTurn();
    session.close({ reason: "fixture-completed" });
    writers.delete(session);
  };
  return { workspace, session, sent, calls, step, laterUser, close, spec, runtime };
}

type Body = { messages: { role: string; content: Record<string, unknown>[] }[] };
const body = (request: HttpRequest): Body => JSON.parse(request.body.toString("utf8")) as Body;
const types = (request: HttpRequest) => body(request).messages.map(message => `${message.role}:${message.content.map(part => part.type).join(",")}`);
const headerMeta = (h: ReturnType<typeof harness>, call: PreparedCall) =>
  JSON.parse(h.session.readEvents().find(row => row.id === call.headerEventId)!.meta_json) as Record<string, unknown>;
const thinkingRows = (h: ReturnType<typeof harness>) =>
  h.session.readEvents().filter(row => row.event_type === "assistant/block" && JSON.parse(row.meta_json).blockKind === "thinking");

/** Cold re-derivation of every request from the closed workspace, compared with the bytes actually sent. */
function assertCold(h: ReturnType<typeof harness>): void {
  const derived = deriveSessionRequests({ workspace: h.workspace, sessionId: h.session.sessionId });
  expect(derived).toHaveLength(h.sent.length);
  derived.forEach((row, index) => {
    const digest = createHash("sha256").update(h.sent[index]!.body).digest("hex");
    expect(row).toMatchObject({ status: "reconstructed", headerEventId: h.calls[index]!.headerEventId, recordedDigest: digest, derivedDigest: digest, inconsistencies: [] });
  });
  const verified = verifyLedgerIntegrity(h.workspace);
  expect(verified.chain, verified.chain.errors.join("\n")).toEqual({ ok: true, errors: [] });
}

describe("HP-53: signed thinking replay within the current tool-use turn (not live acceptance)", () => {
  test("two tool rounds in one turn send every current-turn block back unchanged before its tool_use; the next turn sends none", async () => {
    const h = harness([
      sse({ text: "First private reasoning.", signature: "SIG-AAAA-1" }, { tool: "toolu_one" }),
      sse({ text: "Second private reasoning.", signature: "SIG-BBBB-2" }, { tool: "toolu_two" }),
      sse({ text: "Third private reasoning.", signature: "SIG-CCCC-3" }, { text: "Both echoes returned pong." }),
      sse(null, { text: "Done." })
    ]);
    const first = await h.step(), second = await h.step(), third = await h.step();
    h.laterUser("Anything else?");
    const fourth = await h.step();

    // Recording: the text is the payload, the joined signature is in the signed meta with the producing header.
    const rows = thinkingRows(h);
    expect(rows.map(row => JSON.parse(row.meta_json).anthropic)).toEqual([
      { version: 1, signature: "SIG-AAAA-1", headerEventId: first.headerEventId },
      { version: 1, signature: "SIG-BBBB-2", headerEventId: second.headerEventId },
      { version: 1, signature: "SIG-CCCC-3", headerEventId: third.headerEventId }]);
    const payload = readEventPayload(h.workspace, rows[0]!);
    expect(payload.status === "ok" && payload.bytes.toString("utf8")).toBe("First private reasoning.");

    // Request 2: the first round's thinking, unchanged, precedes its tool_use in the same assistant message.
    expect(types(h.sent[1]!)).toEqual(["user:text", "assistant:thinking,tool_use", "user:tool_result"]);
    expect(body(h.sent[1]!).messages[1]!.content[0]).toEqual({ type: "thinking", thinking: "First private reasoning.", signature: "SIG-AAAA-1" });
    // Request 3: both rounds, in their original positions.
    expect(types(h.sent[2]!)).toEqual(["user:text", "assistant:thinking,tool_use", "user:tool_result", "assistant:thinking,tool_use", "user:tool_result"]);
    expect(body(h.sent[2]!).messages[3]!.content[0]).toEqual({ type: "thinking", thinking: "Second private reasoning.", signature: "SIG-BBBB-2" });
    // Request 4 (a later user turn): no thinking at all, the tool calls and text remain.
    expect(types(h.sent[3]!)).toEqual(["user:text", "assistant:tool_use", "user:tool_result", "assistant:tool_use", "user:tool_result", "assistant:text", "user:text"]);
    expect(h.sent[3]!.body.toString("utf8")).not.toContain("private reasoning");
    expect(h.sent[3]!.body.toString("utf8")).not.toContain("SIG-");

    // Headers: rule 2, encoder @6, and the producing header joins a current-turn request's sources.
    for (const call of [first, second, third, fourth]) expect(headerMeta(h, call)).toMatchObject({ historyRule: 2, encoderId: "anthropic-messages", encoderVersion: 6 });
    expect(headerMeta(h, second).sourceEventIds).toEqual(expect.arrayContaining([first.headerEventId, rows[0]!.id]));
    expect(headerMeta(h, third).sourceEventIds).toEqual(expect.arrayContaining([first.headerEventId, second.headerEventId]));
    expect(headerMeta(h, fourth).sourceEventIds).not.toContain(rows[0]!.id);
    expect(headerMeta(h, fourth).sourceEventIds).not.toContain(first.headerEventId);
    h.close(); assertCold(h);
  });

  test("a redacted thinking block is recorded with empty text and its data in meta, and goes back as received", async () => {
    const h = harness([sse({ redacted: "EqQBCgIYAhIMredacted" }, { tool: "toolu_r" }), sse(null, { text: "ok" })]);
    await h.step(); await h.step();
    const row = thinkingRows(h)[0]!;
    expect(JSON.parse(row.meta_json).anthropic).toMatchObject({ version: 1, redactedData: "EqQBCgIYAhIMredacted" });
    const payload = readEventPayload(h.workspace, row);
    expect(payload.status === "ok" && payload.bytes.length).toBe(0);
    expect(body(h.sent[1]!).messages[1]!.content).toEqual([
      { type: "redacted_thinking", data: "EqQBCgIYAhIMredacted" },
      { type: "tool_use", id: "toolu_r", name: "echo", input: { text: "ping" } }]);
    h.close(); assertCold(h);
  });

  test("an empty-text signed block (display omitted) goes back with thinking \"\" and its signature", async () => {
    const h = harness([sse({ signature: "SIG-EMPTY-0" }, { tool: "toolu_e" }), sse(null, { text: "ok" })]);
    await h.step(); await h.step();
    expect(body(h.sent[1]!).messages[1]!.content[0]).toEqual({ type: "thinking", thinking: "", signature: "SIG-EMPTY-0" });
    h.close(); assertCold(h);
  });

  test("REFUSED: an unsigned current-turn thinking block is never sent; no header is written", async () => {
    const h = harness([sse({ text: "Reasoning with no signature." }, { tool: "toolu_u" }), sse(null, { text: "never" })]);
    await h.step();
    expect(JSON.parse(thinkingRows(h)[0]!.meta_json)).not.toHaveProperty("anthropic");
    const headers = () => h.session.readEvents().filter(row => row.event_type === "request/header").length;
    expect(headers()).toBe(1);
    expect(() => h.runtime.prepare(h.spec())).toThrow(/no recorded provider signature/);
    expect(headers()).toBe(1);
    expect(h.sent).toHaveLength(1);
    h.close(); assertCold(h);
  });

  test("REFUSED: current-turn thinking from one Claude model is never sent to another", async () => {
    const h = harness([sse({ text: "Reasoning by model A.", signature: "SIG-MODEL-A" }, { tool: "toolu_m" })]);
    await h.step();
    expect(() => h.runtime.prepare(h.spec(OTHER_MODEL))).toThrow(`This turn holds thinking from Claude model ${MODEL}; it is never sent to model ${OTHER_MODEL}.`);
    expect(h.sent).toHaveLength(1);
    h.close(); assertCold(h);
  });

  test("REFUSED: a thinking row whose recorded signature does not resolve to the request that produced it", async () => {
    const h = harness([sse(null, { tool: "toolu_f" })]);
    const first = await h.step();
    // A row nobody's response recorded, claiming an earlier request as its source.
    h.session.recordAssistantBlock({ blockIndex: 9, blockKind: "thinking", stopReason: null, content: "forged",
      anthropic: { version: 1, signature: "SIG-FORGED", headerEventId: first.headerEventId } });
    expect(() => h.runtime.prepare(h.spec())).toThrow(/does not resolve to its original signed block and earlier request/);
    expect(h.sent).toHaveLength(1);
    h.close();
  });
});
