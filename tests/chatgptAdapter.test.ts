/// <reference types="node" />
import { expect, test } from "vitest";
import { chatgptAdapter as adapter } from "../src/llm/providers/chatgptAdapter.js";
import { responsesImageStream } from "./fixtures/nativeResponsesImageStream.js";
import { randomUUID } from "node:crypto";
import { aiWords, recordedAiFailure } from "../src/llm/aiFailures.js";

const input = [{ role: "user", content: "first" }, { role: "assistant", content: "answer" }, { role: "user", content: [
  { type: "input_text", text: "next" }, { type: "input_image", detail: "auto", image_url: "data:image/png;base64,AAAA" }] }];
const data = { store: false, stream: true, model: "m", instructions: "system", input };
const envelope = { baseUrl: "https://api.openai.com", model: "m", credential: randomUUID(), extraHeaders: {}, body: Buffer.from(JSON.stringify(data)) };
test("personal chats send only the exact signed Responses body", () => {
  const request = adapter.envelope(envelope);
  expect(request.body).toBe(envelope.body);
  expect(request.url).toBe("https://api.openai.com/v1/responses");
  for (const name of ["tools", "metadata", "temperature", "top_p", "max_output_tokens", "previous_response_id", "include"])
    expect(() => adapter.envelope({ ...envelope, body: Buffer.from(JSON.stringify({ ...data, [name]: [] })) })).toThrow();
  for (const bad of [{ baseUrl: "https://example.org" }, { extraHeaders: { location: "elsewhere" } }, { credential: null }])
    expect(() => adapter.envelope({ ...envelope, ...bad })).toThrow();
});
test("words arrive before the finish, a cut or unknown event fails", async () => {
  const chunks = [];
  for await (const chunk of adapter.decode(responsesImageStream({ text: "visible", reasoning: "rs" }))) chunks.push(chunk);
  expect(chunks.findIndex(c => c.type === "text-delta")).toBeGreaterThan(0);
  expect(chunks.at(-1)?.type).toBe("finish");
  for (const line of ["", 'data: {"type":"response.future"}\n\n']) {
    const stream = adapter.decode({ ...responsesImageStream(), body: (async function* () { yield Buffer.from(line); })() });
    await expect(stream[Symbol.asyncIterator]().next()).rejects.toMatchObject({ code: "TRANSPORT" });
  }
});
test.each([
  ["usage_limit_exceeded", "QUOTA"], ["usage_unavailable", "SERVER"], ["user_unavailable", "SERVER"],
  ["unsupported_capability", "INVALID_REQUEST"], ["invalid_user", "AUTH"], ["not_eligible", "AUTH"],
  ["route_not_supported", "AUTH"], ["insufficient_scope", "AUTH"]
])("the same safe failure for %s before and during streaming", async (suffix, code) => {
  const error = { code: "chatgpt_" + suffix, message: randomUUID() };
  const hint = adapter.describeFailure!({ status: 400, bodyText: JSON.stringify({ error }), headers: {} });
  expect(hint.code).toBe(code);
  expect(hint.message?.includes(error.message)).toBe(false);
  const frame = { type: "response.failed", response: { id: "id", error } };
  const response = { ...responsesImageStream(), body: (async function* () { yield Buffer.from("data: " + JSON.stringify(frame) + "\n\n"); })() };
  const chunks = [];
  for await (const part of adapter.decode(response)) chunks.push(part);
  expect(chunks.at(-1)).toMatchObject({ type: "finish", reason: { kind: "error", failure: hint } });
});

function sent(change: (frame: Record<string, unknown>) => Record<string, unknown>) {
  const response = responsesImageStream({ text: "visible", reasoning: "rs" });
  return { ...response, body: (async function* () {
    let text = "";
    for await (const bytes of response.body as AsyncIterable<Uint8Array>) text += Buffer.from(bytes).toString();
    for (const line of text.split("\n").filter(l => l.startsWith("data: ")))
      yield Buffer.from("data: " + JSON.stringify(change(JSON.parse(line.slice(6)))) + "\n\n");
  })() };
}
async function last(response: ReturnType<typeof sent>) {
  const chunks = [];
  for await (const chunk of adapter.decode(response)) chunks.push(chunk);
  return chunks;
}
test("an answer that OpenAI stopped for its rules is a refusal, not a lost connection", async () => {
  const chunks = await last(sent(frame => frame.type === "response.completed"
    ? { ...frame, type: "response.incomplete", response: { ...frame.response as object, status: "incomplete", incomplete_details: { reason: "content_filter" } } } : frame));
  expect(chunks.at(-1)).toMatchObject({ type: "finish", reason: { kind: "error", failure: { code: "REFUSAL" } } });
  expect(aiWords({ code: recordedAiFailure(true, "REFUSAL", "")! }, true)).toMatch(/^The AI stopped this answer because of its own rules/);
});
test("a chat that is too long says so, and a time on another day carries its date", () => {
  const hint = adapter.describeFailure!({ status: 400, bodyText: JSON.stringify({ error: { code: "context_length_exceeded" } }), headers: {} });
  expect(recordedAiFailure(true, hint.code!, hint.message!)).toBe("CHAT_TOO_LONG");
  expect(aiWords({ code: "PLAN_USED_UP", returnsAt: Date.now() + 1 }, true)).toMatch(/ again at \d\d:\d\d\.$/);
  const later = new Date(2030, 0, 7, 9, 5).getTime();
  expect(aiWords({ code: "PLAN_USED_UP", returnsAt: later }, true)).toMatch(/OpenAI says: again on Monday.? 7 January at 09:05\.$/);
});
