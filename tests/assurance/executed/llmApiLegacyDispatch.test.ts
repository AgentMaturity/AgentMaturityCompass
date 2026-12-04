/** Native generic-client compatibility only; fetch is synthetic and no provider or credential is used. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LLMApiClient, LLMApiRequestError, type LLMRequest } from "../../../src/eval/llmApiIntegration.js";

const request: LLMRequest = { model: "fixture-model", system: "fixture-system", prompt: "fixture-user",
  temperature: 0.25, maxTokens: 17, requestId: "fixture-request" };
const providers = ["openai", "anthropic"] as const;
const client = (provider: typeof providers[number]) => new LLMApiClient({ provider,
  apiKey: "fixture-not-a-real-key", baseUrl: provider === "openai" ? "https://fixture.invalid/v1" : "https://fixture.invalid",
  timeout: 1000, maxRetries: 0, rateLimit: 1000 });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("P2-27 shared provider dispatch legacy compatibility", () => {
  it.each(providers)("preserves %s wire bytes, auth headers and legacy JSON decoding", async provider => {
    const response = new Response(JSON.stringify(provider === "openai"
      ? { choices: [{ message: { content: "fixture-answer" } }], usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } }
      : { content: [{ text: "fixture-answer" }], usage: { input_tokens: 2, output_tokens: 3 } }));
    const decode = vi.spyOn(response, "json");
    const transport = vi.fn(async () => response); vi.stubGlobal("fetch", transport);
    const result = await client(provider).request(request);
    expect(transport).toHaveBeenCalledTimes(1);
    const [url, init] = transport.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(provider === "openai" ? "https://fixture.invalid/v1/chat/completions" : "https://fixture.invalid/v1/messages");
    expect(init.method).toBe("POST"); expect(init.redirect).toBe("manual"); expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.headers).toEqual(provider === "openai"
      ? { Authorization: "Bearer fixture-not-a-real-key", "Content-Type": "application/json" }
      : { "x-api-key": "fixture-not-a-real-key", "Content-Type": "application/json", "anthropic-version": "2023-06-01" });
    expect(init.body).toBe(JSON.stringify(provider === "openai"
      ? { model: request.model, messages: [{ role: "system", content: request.system }, { role: "user", content: request.prompt }],
          temperature: request.temperature, max_tokens: request.maxTokens }
      : { model: request.model, messages: [{ role: "user", content: request.prompt }], system: request.system,
          temperature: request.temperature, max_tokens: request.maxTokens }));
    expect(decode).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ text: "fixture-answer", requestId: request.requestId,
      usage: { promptTokens: 2, completionTokens: 3, totalTokens: 5 } });
    expect(result).not.toHaveProperty("wireRequestSha256"); expect(result).not.toHaveProperty("wireResponseSha256");
    expect(result).not.toHaveProperty("responseModel");
  });

  it.each(providers)("preserves %s generic error label without reading or strict-canceling the body", async provider => {
    const response = new Response("fixture-error-body", { status: 429, statusText: "FixtureThrottle" });
    const decode = vi.spyOn(response, "json"), cancel = vi.spyOn(response.body!, "cancel");
    const transport = vi.fn(async () => response); vi.stubGlobal("fetch", transport);
    await expect(client(provider).request(request)).rejects.toThrow(
      `API request failed after 1 attempts: ${provider === "openai" ? "OpenAI" : "Anthropic"} API error: 429 FixtureThrottle`);
    expect(transport).toHaveBeenCalledTimes(1); expect(decode).not.toHaveBeenCalled(); expect(cancel).not.toHaveBeenCalled();
  });
});

// HL-49: the legacy client classifies a failure with the shared HTTP classifier and retries only the default retryable
// codes; a refusal field is REFUSAL and empty text is EMPTY_RESPONSE.
describe("HL-49 LLMApiClient classification and retry", () => {
  const retrying = (provider: typeof providers[number], maxRetries: number) => new LLMApiClient({ provider,
    apiKey: "fixture-not-a-real-key", baseUrl: provider === "openai" ? "https://fixture.invalid/v1" : "https://fixture.invalid",
    timeout: 1000, maxRetries, rateLimit: 1000 });
  const failureOf = (promise: Promise<unknown>) => promise.then(() => { throw new Error("expected a failure"); }, (error: unknown) => error as LLMApiRequestError);
  const answer = (provider: typeof providers[number], body: Record<string, unknown>) => new Response(JSON.stringify(provider === "openai"
    ? { choices: [{ message: { content: "", ...body } }], usage: {} } : { content: [{ text: "" }], ...body, usage: {} }));
  beforeEach(() => { vi.spyOn(console, "warn").mockImplementation(() => undefined); });

  it("a 429 whose body says the quota is exhausted is QUOTA and is not retried", async () => {
    const transport = vi.fn(async () => new Response(JSON.stringify({ error: { code: "insufficient_quota", message: "You exceeded your current quota" } }), { status: 429, statusText: "Too Many" }));
    vi.stubGlobal("fetch", transport);
    const error = await failureOf(retrying("openai", 2).request(request));
    expect(error).toBeInstanceOf(LLMApiRequestError);
    expect(error.code).toBe("QUOTA");
    expect(error.attempts).toBe(1);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("only the first 64 KiB of an error body are classified", async () => {
    const late = `${"x".repeat(64 * 1024)} insufficient_quota`;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(late, { status: 429, statusText: "Too Many" })));
    expect((await failureOf(retrying("openai", 0).request(request))).code).toBe("RATE_LIMIT");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(`insufficient_quota ${"x".repeat(64 * 1024)}`, { status: 429, statusText: "Too Many" })));
    expect((await failureOf(retrying("openai", 0).request(request))).code).toBe("QUOTA");
  });

  it("a 503 is SERVER and is retried; a thrown fetch is TRANSPORT and is retried", async () => {
    const server = vi.fn(async () => new Response("", { status: 503, statusText: "Unavailable" }));
    vi.stubGlobal("fetch", server);
    const failed = await failureOf(retrying("openai", 1).request(request));
    expect([failed.code, failed.attempts, server.mock.calls.length]).toEqual(["SERVER", 2, 2]);
    const thrown = vi.fn(async () => { throw new TypeError("fetch failed"); });
    vi.stubGlobal("fetch", thrown);
    const broken = await failureOf(retrying("anthropic", 1).request(request));
    expect([broken.code, broken.attempts, thrown.mock.calls.length]).toEqual(["TRANSPORT", 2, 2]);
  }, 10_000);

  // R2 item 10: a timed-out fetch is TIMEOUT (retried), not TRANSPORT.
  it("a fetch that times out is TIMEOUT and is retried", async () => {
    const timedOut = vi.fn(async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); });
    vi.stubGlobal("fetch", timedOut);
    const error = await failureOf(retrying("openai", 1).request(request));
    expect([error.code, error.attempts, timedOut.mock.calls.length]).toEqual(["TIMEOUT", 2, 2]);
  }, 10_000);

  it("a reply that is not JSON is not retried", async () => {
    const transport = vi.fn(async () => new Response("not json"));
    vi.stubGlobal("fetch", transport);
    const error = await failureOf(retrying("openai", 2).request(request));
    expect(transport).toHaveBeenCalledTimes(1);
    expect(error.attempts).toBe(1);
  });

  it.each([
    ["openai", { content: "partial", finish: "content_filter" }],
    ["openai", { refusal: "I can't help with that." }],
    ["anthropic", { stop_reason: "refusal" }]
  ] as const)("%s refusal field %j is REFUSAL and is not retried", async (provider, fields) => {
    const body = provider === "openai"
      ? { choices: [{ message: { content: "content" in fields ? fields.content : null, ...("refusal" in fields ? { refusal: fields.refusal } : {}) }, finish_reason: "finish" in fields ? fields.finish : "stop" }], usage: {} }
      : { content: [{ text: "partial" }], ...fields, usage: {} };
    const transport = vi.fn(async () => new Response(JSON.stringify(body)));
    vi.stubGlobal("fetch", transport);
    const error = await failureOf(retrying(provider, 2).request(request));
    expect([error.code, error.attempts, transport.mock.calls.length]).toEqual(["REFUSAL", 1, 1]);
  });

  it.each(providers)("%s empty text is EMPTY_RESPONSE and is retried", async provider => {
    const transport = vi.fn(async () => answer(provider, {}));
    vi.stubGlobal("fetch", transport);
    const error = await failureOf(retrying(provider, 1).request(request));
    expect([error.code, error.attempts, transport.mock.calls.length]).toEqual(["EMPTY_RESPONSE", 2, 2]);
  }, 10_000);
});
