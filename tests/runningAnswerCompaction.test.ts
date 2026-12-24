/**
 * One answer that is far longer than the memory of the AI. The company is played here: it counts the tokens of the
 * bytes it really gets, refuses what is larger than its memory, and holds the published order rule of its wire. The
 * loop, the adapters, the encoders, the signed record and its check are the real code. No real company is asked.
 */
import { createHash, randomUUID } from "node:crypto";
import { realpathSync, rmSync } from "node:fs";
import { afterEach, expect, test } from "vitest";
import { AgentDriver } from "../src/agent/agentDriver.js";
import { boundThoughts, oldestFinishedSteps, STEPS_BETWEEN_SUMMARIES } from "../src/agent/compaction/runningAnswer.js";
import { verifyAgentRun } from "../src/agent/runReport.js";
import { NO_HOOKS, type LoopNotification } from "../src/agent/loopTypes.js";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import type { LlmAdapter } from "../src/llm/adapter/adapterTypes.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import type { HttpResponse } from "../src/llm/adapter/transport.js";
import { anthropicAdapter } from "../src/llm/providers/anthropicAdapter.js";
import { geminiAdapter } from "../src/llm/providers/geminiAdapter.js";
import { openaiResponsesAdapter } from "../src/llm/providers/openaiResponsesAdapter.js";
import { compactionReceipt } from "../src/session/surfaceCompactionValidation.js";
import { extractEnvelope } from "../src/session/sessionTypes.js";
import { canonicalize } from "../src/utils/json.js";
import { geminiCallPart, geminiFrame, geminiResponse } from "./fixtures/nativeGeminiStream.js";
import { responsesImageStream } from "./fixtures/nativeResponsesImageStream.js";
import { FixedCredentials, loopHarness, ok, StubToolSeam, type LoopHarness } from "./helpers/agentLoopHarness.js";
import { pinnedTrust } from "./helpers/trustContext.js";

const WINDOW = 10_000, STEPS = 30, QUESTION = "Rewrite thirty files, and keep the sentence \"wörtlich\" in each.";
const SUMMARY = "Work so far: the first files are rewritten and their checks passed.";
/** Each step writes a file of about 1,000 tokens, so its call is long and its result short: nothing there can be pruned. */
const args = (step: number): string => JSON.stringify({ step, text: `file ${step} `.repeat(500) });

type Json = Record<string, unknown>;
type Answer = { readonly call: number } | { readonly text: string };
interface Company { readonly adapter: LlmAdapter; readonly params: Json; reply(body: Json, answer: Answer, tokens: number): HttpResponse; order(body: Json): string | null }

function sse(frames: readonly [string, Json][]): HttpResponse {
  const bytes = Buffer.from(frames.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`).join(""));
  return { status: 200, headers: { "content-type": "text/event-stream" }, body: (async function* () { yield bytes; })() };
}
function refusal(message: string): HttpResponse {
  const body = Buffer.from(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } }));
  return { status: 400, headers: { "content-type": "application/json" }, body: (async function* () { yield body; })() };
}

/** What Claude signs into a thought: everything before it, without other thoughts and cache marks. */
function before(body: Json, messages: readonly Json[], own: readonly Json[]): string {
  const bare = (value: unknown): unknown => Array.isArray(value)
    ? value.filter(part => (part as Json | null)?.type !== "thinking").map(bare)
    : typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== "cache_control").map(([key, item]) => [key, bare(item)])) : value;
  return createHash("sha256").update(canonicalize(bare({ system: body.system ?? null, tools: body.tools ?? null, messages, own }) as Json)).digest("hex");
}
const claude: Company = {
  adapter: anthropicAdapter, params: { max_tokens: 256, stream: true, thinking: { type: "adaptive" } },
  reply: (body, answer, tokens) => sse([["message_start", { message: { usage: { input_tokens: tokens, output_tokens: 0 } } }],
    ...("call" in answer ? [["content_block_start", { index: 0, content_block: { type: "thinking", thinking: "" } }],
      ["content_block_delta", { index: 0, delta: { type: "signature_delta", signature: before(body, body.messages as Json[], []) } }], ["content_block_stop", { index: 0 }],
      ["content_block_start", { index: 1, content_block: { type: "tool_use", id: `call-${answer.call}`, name: "write", input: {} } }],
      ["content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: args(answer.call) } }], ["content_block_stop", { index: 1 }]] as [string, Json][]
      : [["content_block_start", { index: 0, content_block: { type: "text", text: "" } }], ["content_block_delta", { index: 0, delta: { type: "text_delta", text: answer.text } }],
        ["content_block_stop", { index: 0 }]] as [string, Json][]),
    ["message_delta", { delta: { stop_reason: "call" in answer ? "tool_use" : "end_turn" }, usage: { output_tokens: 5 } }], ["message_stop", {}]]),
  order: body => {
    const messages = body.messages as (Json & { content: Json[] | string })[];
    for (const [at, message] of messages.entries()) {
      if (typeof message.content === "string") continue;
      for (const [part, block] of message.content.entries()) {
        if (block.type === "thinking" && block.signature !== before(body, messages.slice(0, at), message.content.slice(0, part))) {
          return `messages.${at}.content.${part}: thinking block is bound to a different conversation`;
        }
      }
    }
    return null;
  }
};
const openai: Company = {
  adapter: openaiResponsesAdapter, params: {},
  reply: (_body, answer, inputTokens) => responsesImageStream("call" in answer
    ? { reasoning: `rs-${answer.call}`, toolName: "write", rawArguments: args(answer.call), callId: `call-${answer.call}`, inputTokens }
    : { phase: "final_answer", text: answer.text, inputTokens }),
  order: body => {
    const items = body.input as Json[], open = new Set<unknown>();
    for (const [at, item] of items.entries()) {
      if (item.type === "reasoning" && items[at + 1]?.type !== "function_call") return "a reasoning item stands without the item that followed it";
      if (item.type === "function_call") open.add(item.call_id);
      if (item.type === "function_call_output" && !open.delete(item.call_id)) return "a result has no call";
    }
    return open.size === 0 ? null : "a call has no result";
  }
};
const gemini: Company = {
  adapter: geminiAdapter, params: { generationConfig: { maxOutputTokens: 256 } },
  reply: (_body, answer, tokens) => geminiResponse([geminiFrame(["call" in answer ? geminiCallPart("write", `call-${answer.call}`, args(answer.call)) : JSON.stringify({ text: answer.text })],
    "call" in answer ? `response-${answer.call}` : `text-${createHash("sha256").update(answer.text + tokens).digest("hex").slice(0, 8)}`, "STOP",
    { promptTokenCount: tokens, candidatesTokenCount: 4, totalTokenCount: tokens + 4 })]),
  order: body => {
    const contents = body.contents as { role: string; parts: Json[] }[];
    for (const [at, content] of contents.entries()) {
      const calls = content.parts.filter(part => part.functionCall !== undefined);
      if (calls.length === 0) continue;
      if (calls[0]!.thoughtSignature === undefined) return "a function call lacks its thought signature";
      if (contents[at + 1]?.parts.filter(part => part.functionResponse !== undefined).length !== calls.length) return "a function call lacks its response";
    }
    return null;
  }
};

const open: LoopHarness[] = [];
afterEach(() => { for (const h of open.splice(0)) { h.finish(); rmSync(realpathSync(h.dir), { recursive: true, force: true }); } });

test.each([["Claude", claude], ["OpenAI", openai], ["Gemini", gemini]] as const)("%s: thirty long steps fit into one answer of an AI that holds seven of them", async (_name, company) => {
  const notes: LoopNotification[] = [], sent: { body: Json; tokens: number }[] = [], problems: string[] = [];
  const tools = new StubToolSeam({ write: async () => ok("Written. The check passed.") });
  const h = loopHarness({ scripts: [], tools }); open.push(h);
  let step = 0, greeted = false;
  const registry = new AdapterRegistry();
  registry.register({ providerId: "played", adapter: company.adapter, baseUrl: "https://played.invalid", credentialRef: credentialRef("AMC_LOOP_TEST_KEY"), models: ["played-model"] });
  const llm = new LlmRuntime({ session: h.session, registry, credentials: new FixedCredentials(), transport: async request => {
    const body = JSON.parse(Buffer.from(request.body).toString("utf8")) as Json, tokens = Math.ceil(request.body.length / 4);
    sent.push({ body, tokens });
    const wrong = tokens > WINDOW ? "prompt is too long: the context window is full" : company.order(body);
    if (wrong !== null) { problems.push(wrong); return refusal(wrong); }
    if (JSON.stringify(body).includes("Reply with the summary only.")) return company.reply(body, { text: SUMMARY }, tokens);
    if (!greeted) { greeted = true; return company.reply(body, { text: "Hello." }, tokens); }
    return company.reply(body, step < STEPS ? { call: ++step } : { text: "All thirty files are rewritten." }, tokens);
  } });
  const driver = new AgentDriver({ session: h.session, llm, tools, systemPromptEventId: h.systemPromptEventId, hooks: { ...NO_HOOKS, notify: note => { notes.push(note); },
    // A chat with a folder gets such a snapshot from AMC before every step. It stands between the steps.
    preStep: async (input, next) => {
      const decision = await next();
      return decision.kind === "enter" ? { ...decision, messages: [...decision.messages, { messageId: randomUUID(), origin: "inject" as const, contextSnapshot: true as const,
        text: `Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\nturn ${input.turn} step ${input.step}` }] } : decision;
    } },
    route: { providerId: "played", model: "played-model", params: company.params }, config: { compaction: { contextWindowTokens: WINDOW, threshold: 0.75, reserveTokens: null } } });
  // The short first answer is not worth a short form. That must not stop AMC from shortening the long one.
  for (const words of ["Hello", QUESTION]) { driver.followup(words); await driver.whenIdle(); }

  expect(problems).toEqual([]);
  expect(notes.filter(note => note.kind === "error")).toEqual([]);
  expect(tools.calls.map(call => call.callId)).toEqual(Array.from({ length: STEPS }, (_, index) => `call-${index + 1}`));
  // The question of the person is in every request, word for word. Only the short form went away with the steps.
  expect(sent.slice(1).every(({ body }) => JSON.stringify(body).includes(JSON.stringify(QUESTION).slice(1, -1)))).toBe(true);
  expect(JSON.stringify(sent.at(-1)!.body)).toContain(SUMMARY);
  const rows = h.events(), summaries = rows.filter(row => row.event_type === "loop/compact" && compactionReceipt(row).mode === "summarize");
  const at = summaries.map(row => { const receipt = compactionReceipt(row); return receipt.v === 2 ? extractEnvelope(rows.find(item => item.id === receipt.summarizer!.requestHeaderEventId)!.meta_json)!.step! : 0; });
  expect(summaries.every(row => compactionReceipt(row).sources.length >= 4)).toBe(true); // several steps at once, not only the newest of them
  expect(summaries.length).toBeGreaterThan(2);
  expect(at.slice(1).every((value, index) => value - at[index]! >= STEPS_BETWEEN_SUMMARIES)).toBe(true);
  h.finish();
  const report = await verifyAgentRun(h.dir, h.sessionId, pinnedTrust([{ publicKeyPem: getPublicKeyPem(h.dir, "monitor"), purposes: ["ledger-row"] }]));
  expect(report.ok, JSON.stringify(report).slice(0, 2_000)).toBe(true);
  expect(report.requests.every(request => request.status === "reconstructed")).toBe(true);
}, 180_000);

test("whole steps are taken, never the newest ones, and manual thinking keeps its thoughts", () => {
  const entry = (id: string, role: "user" | "assistant" | "tool", kind: "text" | "thinking" | "tool_use" | "tool_result") =>
    ({ originEventId: id, sourceEventId: id, sourceEventHash: "", slot: "", role, kind, sha256: "" });
  const live = [entry("q0", "user", "text"), entry("a0", "assistant", "text"), entry("q", "user", "text"),
    ...[1, 2, 3].flatMap(step => [entry(`t${step}`, "assistant", "thinking"), entry(`u${step}`, "assistant", "tool_use"), entry(`r${step}`, "tool", "tool_result")])];
  const at = new Map(live.map(item => [item.originEventId, item.originEventId.endsWith("0") ? { turn: 1, step: 1 }
    : { turn: 2, step: item.originEventId === "q" ? null : Number(item.originEventId.slice(1)) }] as const));
  expect(oldestFinishedSteps(live, at, 2, [{ turn: 2, step: 2 }, { turn: 2, step: 3 }]).map(item => item.originEventId)).toEqual(["q", "t1", "u1", "r1"]);
  const rows = ["t1", "t2", "t3"].map(id => ({ id, event_type: "assistant/block", meta_json: JSON.stringify({ anthropic: {} }) })) as never;
  expect(boundThoughts(live, rows, at, 2, {})).toEqual([["t1"], ["t2"], ["t3"]]);
  expect(boundThoughts(live, rows, at, 2, { thinking: { type: "enabled", budget_tokens: 1024 } })).toEqual([]);
  expect(boundThoughts(live, [], at, 2, {})).toEqual([]);
});
