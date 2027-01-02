/**
 * llmFailure.ts edges: LlmError option validation, rate-limit reset headers, HTTP classification (quota before 429,
 * overflow vs output excess, missing-model 404 shapes), Retry-After parsing, and normalization of hostile throws.
 */
import { describe, expect, it } from "vitest";
import {
  httpFailureCode, isContextWindowExceededDetail, isQuotaExceededDetail, LLM_FAILURE_CODE, LlmError, normalizeLlmFailure,
  parseProviderRetryAfterMs, parseRateLimitResetMs
} from "../src/llm/llmFailure.js";

describe("LlmError options", () => {
  it("refuses each invalid option and keeps the valid ones on the failure", () => {
    expect(() => new LlmError("", "X")).toThrow("message must be a non-empty string");
    expect(() => new LlmError("m", "")).toThrow("code must be a non-empty string");
    for (const status of [99, 600, 200.5]) expect(() => new LlmError("m", "X", { status })).toThrow("status must be an integer");
    for (const ms of [0, -1, Number.POSITIVE_INFINITY]) expect(() => new LlmError("m", "X", { providerRetryAfterMs: ms })).toThrow("providerRetryAfterMs");
    expect(() => new LlmError("m", "X", { requestId: "" })).toThrow("requestId must be a non-empty string");
    expect(() => new LlmError("m", "X", { providerDelayHeader: "retry-after" })).toThrow("providerDelayHeader");
    expect(() => new LlmError("m", "X", { providerDelayHeader: "Retry-After", providerRetryAfterMs: 5 })).toThrow("providerDelayHeader");
    const error = new LlmError("m", "X", { status: 429, providerRetryAfterMs: 5, providerDelayHeader: "retry-after", requestId: "req-1" });
    expect(error.failure).toEqual({ message: "m", code: "X", status: 429, providerRetryAfterMs: 5, providerDelayHeader: "retry-after", requestId: "req-1" });
    expect(new LlmError("m", "X").failure).toEqual({ message: "m", code: "X" });
  });
});

describe("rate-limit reset headers", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  it("reads only exhausted counters and takes the longest wait", () => {
    expect(parseRateLimitResetMs({ "x-ratelimit-remaining-requests": "1", "x-ratelimit-reset-requests": "5s" }, now)).toBeUndefined();
    expect(parseRateLimitResetMs({ "x-ratelimit-remaining-requests": "0" }, now)).toBeUndefined();
    expect(parseRateLimitResetMs({ "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "soon" }, now)).toBeUndefined();
    expect(parseRateLimitResetMs({ "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "0s" }, now)).toBeUndefined();
    expect(parseRateLimitResetMs({
      "x-ratelimit-remaining-requests": " 0 ", "x-ratelimit-reset-requests": "1h2m3s20ms",
      "x-ratelimit-remaining-tokens": "0", "x-ratelimit-reset-tokens": "1.5s"
    }, now)).toEqual({ ms: 3_723_020, header: "x-ratelimit-reset-requests" });
    expect(parseRateLimitResetMs({
      "x-ratelimit-remaining-tokens": "0", "x-ratelimit-reset-tokens": "1.5s",
      "anthropic-ratelimit-requests-remaining": "0", "anthropic-ratelimit-requests-reset": "2026-01-01T00:00:10Z",
      "anthropic-ratelimit-input-tokens-remaining": "0", "anthropic-ratelimit-input-tokens-reset": "2025-12-31T00:00:00Z",
      "anthropic-ratelimit-output-tokens-remaining": "0", "anthropic-ratelimit-output-tokens-reset": "not a date"
    }, now)).toEqual({ ms: 10_000, header: "anthropic-ratelimit-requests-reset" });
  });
});

describe("HTTP failure classification", () => {
  it("maps auth, too-large, quota before rate limit, server and other statuses", () => {
    expect(httpFailureCode(401)).toBe(LLM_FAILURE_CODE.AUTH);
    expect(httpFailureCode(403)).toBe(LLM_FAILURE_CODE.AUTH);
    expect(httpFailureCode(413)).toBe(LLM_FAILURE_CODE.INVALID_REQUEST);
    expect(httpFailureCode(429, "insufficient_quota")).toBe(LLM_FAILURE_CODE.QUOTA);
    expect(httpFailureCode(429)).toBe(LLM_FAILURE_CODE.RATE_LIMIT);
    expect(httpFailureCode(503)).toBe(LLM_FAILURE_CODE.SERVER);
    expect(httpFailureCode(418)).toBe("HTTP_418");
    expect(httpFailureCode(400, "bad field")).toBe(LLM_FAILURE_CODE.INVALID_REQUEST);
    expect(httpFailureCode(400, JSON.stringify({ error: { code: "context_length_exceeded", message: "too long" } }))).toBe(LLM_FAILURE_CODE.CONTEXT_WINDOW_EXCEEDED);
  });

  it("recognises each quota wording", () => {
    for (const detail of ["Insufficient balance", "usage limit reached", "You exceeded your current quota", "credits depleted", "out of budget"]) {
      expect(isQuotaExceededDetail(detail)).toBe(true);
    }
    expect(isQuotaExceededDetail("slow down")).toBe(false);
  });

  it("tells a prompt overflow from an output excess, in every body shape", () => {
    expect(isContextWindowExceededDetail("prompt is too long: 300 tokens > 200 maximum")).toBe(true);
    expect(isContextWindowExceededDetail(JSON.stringify([{ error: { message: "Your input exceeds the context window of this model" } }]))).toBe(true);
    expect(isContextWindowExceededDetail(JSON.stringify({ message: "The input length exceeds the context length", code: 7 }))).toBe(true);
    expect(isContextWindowExceededDetail(JSON.stringify({ error: { message: "max_tokens is too large" } }))).toBe(false);
    expect(isContextWindowExceededDetail(JSON.stringify({ error: { message:
      "This model's maximum context length is 100 tokens. However, you requested 300 tokens (50 in the messages, 250 in the completion)." } }))).toBe(false);
    expect(isContextWindowExceededDetail(JSON.stringify({ error: { message:
      "This model's maximum context length is 100 tokens. However, you requested 300 tokens (290 in the messages, 10 in the completion)." } }))).toBe(true);
    expect(isContextWindowExceededDetail("null")).toBe(false);
    expect(isContextWindowExceededDetail(JSON.stringify({ error: null, message: 7 }))).toBe(false);
  });

  it("calls a 404 a missing model only for the providers' own shapes", () => {
    const missing = [
      { error: { code: "model_not_found", message: "x" } },
      { error: { type: "not_found_error", message: "model: claude-x" } },
      { error: { status: "NOT_FOUND", message: "models/gemini-x is not found for API version" } },
      { error: { message: "Model Not Exist" } }
    ];
    for (const body of missing) expect(httpFailureCode(404, JSON.stringify(body))).toBe(LLM_FAILURE_CODE.MODEL_UNAVAILABLE);
    for (const detail of ["not json", "null", JSON.stringify({ error: "text" }), JSON.stringify({ error: { message: 3 } }),
      JSON.stringify({ error: { type: "not_found_error", message: "no such model here" } }),
      JSON.stringify({ error: { status: "NOT_FOUND", message: "page not found" } }), JSON.stringify({ error: { message: "the model is busy" } })]) {
      expect(httpFailureCode(404, detail)).toBe("HTTP_404");
    }
  });
});

describe("Retry-After", () => {
  it("accepts delta-seconds and HTTP-dates in the future, nothing else", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(parseProviderRetryAfterMs(null)).toBeUndefined();
    expect(parseProviderRetryAfterMs("   ")).toBeUndefined();
    expect(parseProviderRetryAfterMs(" 3 ")).toBe(3000);
    expect(parseProviderRetryAfterMs("0")).toBeUndefined();
    expect(parseProviderRetryAfterMs("Thu, 01 Jan 2026 00:00:05 GMT", now)).toBe(5000);
    expect(parseProviderRetryAfterMs("garbage", now)).toBeUndefined();
  });
});

describe("failure normalization", () => {
  it("keeps an LlmError's own failure and codes a plain error UNKNOWN", () => {
    const error = new LlmError("rate", LLM_FAILURE_CODE.RATE_LIMIT, { status: 429 });
    expect(normalizeLlmFailure(error)).toEqual(error.failure);
    const altered = new LlmError("altered", LLM_FAILURE_CODE.SERVER);
    Object.defineProperty(altered, "failure", { value: { message: "", code: "SERVER" } });
    expect(normalizeLlmFailure(altered)).toEqual({ message: "altered", code: LLM_FAILURE_CODE.SERVER });
    expect(normalizeLlmFailure(new Error("boom"))).toEqual({ message: "boom", code: LLM_FAILURE_CODE.UNKNOWN });
  });

  it("renders non-Error throws, including empty and hostile ones", () => {
    expect(normalizeLlmFailure("text")).toEqual({ message: "text", code: "UNKNOWN" });
    expect(normalizeLlmFailure("")).toEqual({ message: "LLM adapter failed", code: "UNKNOWN" });
    const hostile = { toString() { throw new Error("no"); } };
    expect(normalizeLlmFailure(hostile)).toEqual({ message: "LLM adapter failed", code: "UNKNOWN" });
  });

  it("adopts a carried failure only when valid and matching the own code", () => {
    const carry = (failure: unknown, code: unknown = "RATE_LIMIT") => Object.assign(new Error("sdk"), { code, failure });
    const good = { message: "m", code: "RATE_LIMIT", status: 429, providerRetryAfterMs: 10, providerDelayHeader: "retry-after", requestId: "r" };
    expect(normalizeLlmFailure(carry(good))).toEqual(good);
    expect(normalizeLlmFailure(carry({ message: "m", code: "RATE_LIMIT" }))).toEqual({ message: "m", code: "RATE_LIMIT" });
    expect(normalizeLlmFailure(carry(good, "OTHER"))).toEqual({ message: "sdk", code: "UNKNOWN" });
    for (const bad of [null, "x", { ...good, message: "" }, { ...good, code: "" }, { ...good, status: 42 }, { ...good, providerRetryAfterMs: -1 },
      { ...good, requestId: "" }, { ...good, providerDelayHeader: "Bad Header" }]) {
      expect(normalizeLlmFailure(carry(bad))).toEqual({ message: "sdk", code: "UNKNOWN" });
    }
    const throwingFailure = new Proxy({}, { get() { throw new Error("trap"); } });
    expect(normalizeLlmFailure(carry(throwingFailure))).toEqual({ message: "sdk", code: "UNKNOWN" });
  });

  it("never invokes accessors for code, failure or message", () => {
    const error = new Error("x");
    Object.defineProperty(error, "code", { get() { throw new Error("code getter"); } });
    Object.defineProperty(error, "failure", { get() { throw new Error("failure getter"); } });
    Object.defineProperty(error, "message", { get() { throw new Error("message getter"); } });
    expect(normalizeLlmFailure(error)).toEqual({ message: "LLM adapter failed", code: "UNKNOWN" });
    const descriptorTrap = new Proxy(new Error("y"), { getOwnPropertyDescriptor() { throw new Error("trap"); } });
    expect(normalizeLlmFailure(descriptorTrap)).toEqual({ message: "y", code: "UNKNOWN" });
    const codeTrap = new Proxy(Object.assign(new Error("z"), { code: "RATE_LIMIT", failure: { message: "m", code: "RATE_LIMIT" } }), {
      getOwnPropertyDescriptor(target, key) { if (key === "code") throw new Error("trap"); return Reflect.getOwnPropertyDescriptor(target, key); }
    });
    expect(normalizeLlmFailure(codeTrap)).toEqual({ message: "z", code: "UNKNOWN" });
    const empty = new Error("");
    expect(normalizeLlmFailure(empty).message).toBe("LLM adapter failed");
  });
});

import { programAwayWords, unknownAiWords } from "../src/llm/programAway.js";

it.each([{ code: 400, message: "desk/unknown is not a valid model ID." }, { message: "Model Not Exist" }])("a provider names an unavailable model in a 400 response (%s)", error => {
  expect(httpFailureCode(400, JSON.stringify({ error }))).toBe(LLM_FAILURE_CODE.MODEL_UNAVAILABLE);
  expect(httpFailureCode(400, JSON.stringify({ error: { ...error, message: "Invalid option" } }))).toBe(LLM_FAILURE_CODE.INVALID_REQUEST);
});

it.each(["ollama", "openai-compatible"])("a plain 404 identifies the address or model for %s", provider => {
  const guidance = { code: httpFailureCode(404, "Not found") };
  expect(unknownAiWords({ asked: { provider, model: "desk" }, guidance })).toContain(provider === "ollama" ? "amc models address" : "does not have desk");
});

it.each([false, true])("the local program notice accounts for a request already begun (%s)", begun => {
  const line = programAwayWords({ programAway: "ollama", origin: "http://127.0.0.1:50123/api", begun });
  expect(line).toContain(begun ? "50123 now." : "50123, so nothing was sent.");
});
