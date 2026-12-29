/**
 * SH-PROVIDERS-04: a provider-requested wait has its own ceiling, rate-limit reset headers name the wait when
 * Retry-After is absent, and the header the wait came from is a recorded fact.
 *
 * Mutation checks: clamp the provider hint to `maxDelayMs` again → (2) fails; read a reset header whose remaining
 * counter is not 0 → (3) fails; consult reset headers on a non-429 → (4) fails; drop `providerDelayHeader` from the
 * settle rebuild in llmRuntime → (5) fails on the loop/retry reason; default maxProviderDelayMs below maxDelayMs → (1) fails.
 */
import { rmSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { acpRouteFor, type AcpStdioInit } from "../src/acp/acpStdioMain.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { decideRetry } from "../src/agent/requestRetry.js";
import { nativeRouteFor } from "../src/cli-agent-options.js";
import { classifyResponseFailure } from "../src/llm/adapter/responseFailure.js";
import { bodyFromChunks, type HttpResponse, type HttpTransport } from "../src/llm/adapter/transport.js";
import { LlmError, parseRateLimitResetMs } from "../src/llm/llmFailure.js";
import { openaiAdapter } from "../src/llm/providers/openaiAdapter.js";
import { resolveRetryPolicy } from "../src/llm/retryPolicy.js";
import { readLoopRetryMeta } from "../src/session/loopEventMeta.js";
import { lastAiFailure } from "../src/studio/nativePlanChat.js";
import type { Entry } from "../src/studio/nativeTaskEntry.js";
import { LOOP_PROVIDER, loopHarness, recordingRetryRuntime, textStep, type LoopHarness } from "./helpers/agentLoopHarness.js";

const NOW = Date.parse("2026-11-07T12:00:00Z");

describe("SH-PROVIDERS-04 provider-driven retry delays", () => {
  const open: LoopHarness[] = [];
  afterEach(() => {
    for (const harness of open.splice(0)) { try { harness.finish(); } catch { /* closed */ } rmSync(harness.dir, { recursive: true, force: true }); }
  });

  test("Studio chats use the route wait and make a second request after silence", async () => {
    const chat = { workspace: "/unused", agentId: "default", systemPrompt: "Hello", steeringTaskId: "a".repeat(64), model: "fixture" };
    const company = acpRouteFor({ ...chat, providerId: "openai" });
    expect(company).toMatchObject({ studioChat: true, connectTimeoutMs: 300_000, firstByteTimeoutMs: 300_000, streamIdleTimeoutMs: 300_000 });
    const local = acpRouteFor({ ...chat, providerId: "lmstudio" });
    expect(local).toMatchObject({ studioChat: true, connectTimeoutMs: 900_000, firstByteTimeoutMs: 900_000, streamIdleTimeoutMs: 900_000 });
    expect(acpRouteFor({ ...chat, providerId: "lmstudio", steeringTaskId: undefined })).not.toHaveProperty("studioChat");
    const registry = new AdapterRegistry();
    if ("error" in local) throw new Error(local.error);
    registry.register(local);
    const { studioChat } = registry.pin({ providerId: "lmstudio", model: "fixture" });
    const register = AdapterRegistry.prototype.register;
    const spy = vi.spyOn(AdapterRegistry.prototype, "register").mockImplementation(function(this: AdapterRegistry, config) {
      return register.call(this, { ...config, ...(studioChat ? { studioChat } : {}) });
    });
    try {
      const silent = loopHarness({ scripts: [textStep("never")], retryRuntime: recordingRetryRuntime(),
        transport: async () => { throw new LlmError("model stream first-byte timeout after 300000ms", "TIMEOUT"); } });
      open.push(silent);
      silent.driver.followup("hello");
      await silent.driver.whenIdle();
      silent.finish();
      expect(silent.events().filter(e => e.event_type === "request/header")).toHaveLength(2);
      const entry = { descriptor: { provider: LOOP_PROVIDER, sessionId: silent.sessionId, agentId: "default" } } as Entry;
      expect(lastAiFailure(silent.dir, entry, null, 1)).toEqual({ kind: "ai", revision: 1, code: "NO_CONTACT" });
      expect(entry.silence).toBe("The AI sent nothing for 5 minutes. AMC asked twice.");
      const ending = silent.events().filter(e => e.event_type === "request/failure").at(-1)!;
      expect(lastAiFailure(silent.dir, entry, ending.id, 2)).toBeNull();
    } finally { spy.mockRestore(); }
  });

  test("(1) the provider ceiling defaults to 60 s, never below the local ceiling, and is validated", () => {
    expect(resolveRetryPolicy(undefined, "t").maxProviderDelayMs).toBe(60_000);
    expect(resolveRetryPolicy({ mode: "normal", backoff: { maxDelayMs: 100_000 } }, "t").maxProviderDelayMs).toBe(100_000);
    expect(resolveRetryPolicy({ mode: "always", backoff: { maxProviderDelayMs: 90_000 } }, "t").maxProviderDelayMs).toBe(90_000);
    expect(() => resolveRetryPolicy({ mode: "normal", backoff: { maxDelayMs: 5_000, maxProviderDelayMs: 1_000 } }, "t")).toThrow(/maxProviderDelayMs/);
    expect(() => resolveRetryPolicy({ mode: "normal", backoff: { maxProviderDelayMs: Number.NaN } }, "t")).toThrow(/maxProviderDelayMs/);
  });

  test("(2) Retry-After: 30 is honoured beyond the 10 s backoff ceiling; a day is clamped to the provider ceiling and the clamp is in the reason", () => {
    const policy = resolveRetryPolicy(undefined, "t");
    const honoured = decideRetry(policy, { message: "x", code: "RATE_LIMIT", providerRetryAfterMs: 30_000, providerDelayHeader: "retry-after" }, 1, () => 0.5);
    expect(honoured).toMatchObject({ decision: "retry", delayMs: 30_000, delaySource: "provider" });
    expect(honoured.reason).toBe("retryable RATE_LIMIT; the provider asked for 30000ms (retry-after)");
    const clamped = decideRetry(policy, { message: "x", code: "RATE_LIMIT", providerRetryAfterMs: 86_400_000 }, 1, () => 0.5);
    expect(clamped).toMatchObject({ delayMs: 60_000, delaySource: "provider" });
    expect(clamped.reason).toMatch(/asked for 86400000ms, clamped to the route's 60000ms provider ceiling/);
    // Local backoff still respects its own, lower ceiling.
    expect(decideRetry(policy, { message: "x", code: "SERVER" }, 5, () => 0.5).delayMs).toBe(8_000);
  });

  test("(3) a reset header counts only when its remaining counter is 0; durations and RFC 3339 instants; the longest exhausted one wins", () => {
    expect(parseRateLimitResetMs({ "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "6m0s" }, NOW)).toEqual({ ms: 360_000, header: "x-ratelimit-reset-requests" });
    expect(parseRateLimitResetMs({ "x-ratelimit-remaining-tokens": "0", "x-ratelimit-reset-tokens": "20ms" }, NOW)).toEqual({ ms: 20, header: "x-ratelimit-reset-tokens" });
    expect(parseRateLimitResetMs({ "x-ratelimit-remaining-tokens": "0", "x-ratelimit-reset-tokens": "1.5s" }, NOW)).toEqual({ ms: 1500, header: "x-ratelimit-reset-tokens" });
    expect(parseRateLimitResetMs({ "x-ratelimit-remaining-requests": "12", "x-ratelimit-reset-requests": "6m0s" }, NOW)).toBeUndefined();
    expect(parseRateLimitResetMs({ "x-ratelimit-reset-requests": "6m0s" }, NOW)).toBeUndefined();
    expect(parseRateLimitResetMs({ "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "soon" }, NOW)).toBeUndefined();
    expect(parseRateLimitResetMs({ "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "-5s" }, NOW)).toBeUndefined();
    expect(parseRateLimitResetMs({ "anthropic-ratelimit-requests-remaining": "0", "anthropic-ratelimit-requests-reset": "2026-11-07T12:00:02Z" }, NOW))
      .toEqual({ ms: 2000, header: "anthropic-ratelimit-requests-reset" });
    expect(parseRateLimitResetMs({ "anthropic-ratelimit-requests-remaining": "0", "anthropic-ratelimit-requests-reset": "2026-11-07T11:00:00Z" }, NOW)).toBeUndefined();
    expect(parseRateLimitResetMs({ "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "2s",
      "x-ratelimit-remaining-tokens": "0", "x-ratelimit-reset-tokens": "9s" }, NOW)).toEqual({ ms: 9000, header: "x-ratelimit-reset-tokens" });
  });

  test("(4) classification names the header: Retry-After first, a reset only on a 429 without it, nothing on a 500", () => {
    const classify = (status: number, headers: Record<string, string>) =>
      classifyResponseFailure({ adapter: openaiAdapter, response: { status, headers }, bodyText: "", now: () => NOW }).failure;
    expect(classify(429, { "retry-after": "3", "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "9s" }))
      .toMatchObject({ code: "RATE_LIMIT", providerRetryAfterMs: 3000, providerDelayHeader: "retry-after" });
    expect(classify(429, { "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "9s" }))
      .toMatchObject({ code: "RATE_LIMIT", providerRetryAfterMs: 9000, providerDelayHeader: "x-ratelimit-reset-requests" });
    const server = classify(500, { "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "9s" });
    expect(server.providerRetryAfterMs).toBeUndefined();
    expect(server.providerDelayHeader).toBeUndefined();
    expect(classify(429, {}).providerDelayHeader).toBeUndefined();
    // The fact is validated at the boundary: a header name without a delay, or a non-header name, is refused.
    expect(() => new LlmError("x", "RATE_LIMIT", { providerDelayHeader: "retry-after" })).toThrow(/providerDelayHeader/);
    expect(() => new LlmError("x", "RATE_LIMIT", { providerRetryAfterMs: 1, providerDelayHeader: "Retry After" })).toThrow(/providerDelayHeader/);
  });

  test("(5) through the real loop: a 429 with only a reset header waits that long, the signed rows name the header, and --max-retries 0 gives up at once", async () => {
    let seen = 0;
    const transport: HttpTransport = async (): Promise<HttpResponse> => {
      seen += 1;
      if (seen === 1) return { status: 429, headers: { "content-type": "application/json", "x-ratelimit-remaining-tokens": "0", "x-ratelimit-reset-tokens": "2s" }, body: bodyFromChunks(["{}"]) };
      return { status: 200, headers: { "content-type": "text/event-stream" }, body: bodyFromChunks([]) };
    };
    const retry = recordingRetryRuntime();
    const harness = loopHarness({ scripts: [textStep("second attempt")], transport, retryRuntime: retry });
    open.push(harness);
    harness.driver.followup("hello");
    await harness.driver.whenIdle();
    harness.finish();
    const events = harness.events();
    const retryRow = readLoopRetryMeta(events.find((event) => event.event_type === "loop/retry")!.meta_json)!;
    expect(retryRow).toMatchObject({ decision: "retry", delayMs: 2000, delaySource: "provider" });
    expect(retryRow.reason).toContain("(x-ratelimit-reset-tokens)");
    expect(retry.waits).toEqual([2000]);
    const failure = JSON.parse(events.find((event) => event.event_type === "request/failure")!.meta_json) as { failure: Record<string, unknown> };
    expect(failure.failure).toMatchObject({ providerRetryAfterMs: 2000, providerDelayHeader: "x-ratelimit-reset-tokens" });

    // --max-retries 0 from the command line becomes a route policy that gives up on the first failure.
    expect(nativeRouteFor("stub", { maxRetries: "0", retryMaxDelay: "2000" }, undefined).retry).toEqual({ mode: "normal", maxRetries: 0, backoff: { maxDelayMs: 2000 } });
    expect(() => nativeRouteFor("stub", { maxRetries: "-1" }, undefined)).toThrow(/--max-retries/);
    // Skeptic fix: the bounds resolveRetryPolicy enforces are checked at the flag, so the refusal names the flag rather
    // than a config path (or, on run, a swallowed composition error).
    for (const raw of ["0", "100", "499", "2147483648", "1.5"]) expect(() => nativeRouteFor("stub", { retryMaxDelay: raw }, undefined)).toThrow(/--retry-max-delay must be an integer of milliseconds from 500/);
    expect(nativeRouteFor("stub", { retryMaxDelay: "500" }, undefined).retry).toEqual({ mode: "normal", backoff: { maxDelayMs: 500 } });
    const none = loopHarness({ scripts: [textStep("never")], transport, retry: { mode: "normal", maxRetries: 0 }, retryRuntime: recordingRetryRuntime() });
    open.push(none);
    seen = 0;
    none.driver.followup("hello");
    await none.driver.whenIdle();
    none.finish();
    const rows = none.events();
    expect(rows.filter((event) => event.event_type === "request/header")).toHaveLength(1);
    expect(readLoopRetryMeta(rows.find((event) => event.event_type === "loop/retry")!.meta_json)).toMatchObject({ decision: "give-up", attemptsRemaining: 0 });
  });

  // Skeptic fix: a surface with a turn deadline (the SDK's 120 s prompt timeout, Studio through it) bounds provider waits
  // itself. Mutation check: let --retry-max-provider-delay below the local ceiling through → the refusal assertion fails.
  test("(6) --retry-max-provider-delay sets the provider ceiling, never below the local one, and a 10 s ceiling clamps a Retry-After of 30", () => {
    expect(nativeRouteFor("stub", { retryMaxProviderDelay: "10000" }, undefined).retry).toEqual({ mode: "normal", backoff: { maxProviderDelayMs: 10_000 } });
    expect(nativeRouteFor("stub", { retryMaxDelay: "20000", retryMaxProviderDelay: "20000" }, undefined).retry)
      .toEqual({ mode: "normal", backoff: { maxDelayMs: 20_000, maxProviderDelayMs: 20_000 } });
    expect(() => nativeRouteFor("stub", { retryMaxProviderDelay: "9999" }, undefined)).toThrow(/--retry-max-provider-delay must be an integer of milliseconds from the local ceiling \(10000, --retry-max-delay\)/);
    expect(() => nativeRouteFor("stub", { retryMaxDelay: "20000", retryMaxProviderDelay: "15000" }, undefined)).toThrow(/local ceiling \(20000/);
    expect(() => nativeRouteFor("stub", { retryMaxProviderDelay: "2147483648" }, undefined)).toThrow(/--retry-max-provider-delay/);
    const policy = resolveRetryPolicy(nativeRouteFor("stub", { retryMaxProviderDelay: "10000" }, undefined).retry, "t");
    const clamped = decideRetry(policy, { message: "x", code: "RATE_LIMIT", providerRetryAfterMs: 30_000, providerDelayHeader: "retry-after" }, 1, () => 0.5);
    expect(clamped).toMatchObject({ decision: "retry", delayMs: 10_000, delaySource: "provider" });
    expect(clamped.reason).toMatch(/asked for 30000ms \(retry-after\), clamped to the route's 10000ms provider ceiling/);
  });

  // Opus fix: every ACP client has a prompt deadline the child cannot see (the TypeScript and Python SDKs and Studio time
  // out at 120 s), so `amc acp` keeps the local ceiling for provider waits unless the client raises it; the Python SDK
  // forwards no ceiling, and 5 x 60 s outlived its deadline. Mutation: drop the default in acpRouteFor → (7) fails.
  test("(7) amc acp bounds provider waits by the local ceiling unless raised; agent-loop run keeps 60 s", () => {
    const acp = (extra: Partial<AcpStdioInit>) => {
      const route = acpRouteFor({ workspace: "/unused", agentId: "default", providerId: "stub", systemPrompt: "x", ...extra });
      if ("error" in route) throw new Error(route.error);
      return resolveRetryPolicy(route.retry, "t");
    };
    expect(acp({})).toMatchObject({ maxDelayMs: 10_000, maxProviderDelayMs: 10_000, maxRetries: 5 });
    expect(acp({ retryMaxDelay: "20000" }).maxProviderDelayMs).toBe(20_000);
    expect(acp({ retryMaxProviderDelay: "45000" }).maxProviderDelayMs).toBe(45_000);
    expect(acp({ maxRetries: "0" })).toMatchObject({ maxRetries: 0, maxProviderDelayMs: 10_000 });
    expect(acpRouteFor({ workspace: "/unused", agentId: "default", providerId: "stub", systemPrompt: "x", retryMaxDelay: "100" }))
      .toEqual({ error: expect.stringContaining("--retry-max-delay must be an integer") });
    expect(resolveRetryPolicy(nativeRouteFor("stub", {}, undefined).retry, "t").maxProviderDelayMs).toBe(60_000);
  });
});

test.each([
  { local: true, retries: undefined, slow: false, attempts: 3 },
  { local: false, retries: undefined, slow: false, attempts: 6 },
  { local: true, retries: 1, slow: false, attempts: 2 },
  { local: true, retries: undefined, slow: true, attempts: 6 }
])("a transport failure follows the retry policy with local $local, retries $retries and silence $slow", async ({ local, retries, slow, attempts }) => {
  const register = AdapterRegistry.prototype.register;
  const route = vi.spyOn(AdapterRegistry.prototype, "register").mockImplementation(function(this: AdapterRegistry, config) {
    return register.call(this, { ...config, baseUrl: local ? "http://127.0.0.1:50123" : "https://other.invalid" });
  });
  const transport: HttpTransport = async () => {
    if (slow) throw new LlmError("model stream first-byte timeout after 300000ms", "TIMEOUT");
    throw Object.assign(new Error("connect"), { code: "ECONNREFUSED" });
  };
  let harness: LoopHarness | undefined;
  try {
    harness = loopHarness({ scripts: [textStep("never")], retryRuntime: recordingRetryRuntime(), transport,
      ...(retries === undefined ? {} : { retry: { mode: "normal", maxRetries: retries } }) });
    harness.driver.followup("hello");
    await harness.driver.whenIdle();
    const events = harness.events();
    expect(events.filter(row => row.event_type === "request/header")).toHaveLength(attempts);
    const failures = events.filter(row => row.event_type === "request/failure");
    expect(failures).toHaveLength(attempts);
    expect(failures.every(row => row.meta_json.includes("ECONNREFUSED"))).toBe(!slow);
  } finally {
    route.mockRestore();
    if (harness) { harness.finish(); rmSync(harness.dir, { recursive: true, force: true }); }
  }
});

test.each([false, true])("the connection notice distinguishes a reply that began before the program stopped (%s)", async begun => {
  const { projectNativeRunDiagnostics } = await import("../src/agent/nativeFailureGuidance.js");
  const { programAwayWords } = await import("../src/llm/programAway.js");
  const register = AdapterRegistry.prototype.register;
  const route = vi.spyOn(AdapterRegistry.prototype, "register").mockImplementation(function(this: AdapterRegistry, config) {
    return register.call(this, { ...config, baseUrl: "http://127.0.0.1:50123" });
  });
  let calls = 0;
  const transport: HttpTransport = async () => {
    if (begun && calls++ === 0) return { status: 200, headers: { "content-type": "text/event-stream" }, body: bodyFromChunks([]) };
    throw Object.assign(new Error("connect"), { code: "ECONNREFUSED" });
  };
  const interrupted = async function* () {
    yield* textStep("The first words").slice(0, 3);
    throw new LlmError("stream interrupted", "TRANSPORT");
  };
  const harness = loopHarness({ scripts: [interrupted], retryRuntime: recordingRetryRuntime(), transport });
  try {
    harness.driver.followup("Read the note");
    await harness.driver.whenIdle();
    const rows = projectNativeRunDiagnostics(harness.events(), harness.sessionId);
    expect(programAwayWords(rows.at(-1))).toContain(begun ? "50123 now." : "50123, so nothing was sent.");
  } finally {
    route.mockRestore();
    harness.finish();
    rmSync(harness.dir, { recursive: true, force: true });
  }
});
