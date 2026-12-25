/** How hard an AI can think: what AMC offers for each AI, what it takes as known, and which flag each level becomes. */
import { describe, expect, test } from "vitest";
import { effortLevels } from "../../src/llm/effortLevels.js";
import { effortFlags, reasoningParamsFor } from "../../src/llm/reasoningParams.js";

const ALL = ["off", "low", "medium", "high", "xhigh", "max"], THINKS = ALL.slice(1), GEMINI = ALL.slice(0, 4);

describe("the levels of an AI", () => {
  const basic = ["low", "medium", "high"], local = [...GEMINI, "max"], deep = ["off", "low", "high", "max"];
  test.each<[string, string | null, string[], string[], string | null]>([
    ["anthropic", "claude-opus-5", ALL, ALL, "high"],
    ["anthropic", "claude-haiku-5-5", ALL, ALL, "medium"],
    ["anthropic", "claude-opus-5-5", THINKS, THINKS, "medium"],
    ["anthropic", "claude-sonnet-5-5", THINKS, THINKS, "high"],
    ["anthropic", "claude-opus-4-5-20251101", GEMINI, GEMINI, "high"],
    ["anthropic", "claude-of-tomorrow", THINKS, basic, null],
    ["anthropic", null, ALL, [], null],
    ["gemini", "gemini-3-pro-preview", GEMINI, ["low", "high"], null],
    ["gemini", "gemini-3.8-flash", GEMINI, basic, "medium"],
    ["gemini", "gemini-4-carbon", GEMINI, basic, "medium"],
    ["gemini", "gemini-3.8-flash-of-tomorrow", GEMINI, [], null],
    ["gemini", null, GEMINI, [], null],
    ["gemini-audio", "gemini-3.6-flash", GEMINI, basic, "medium"],
    ["ollama", "a-model", local, [], null],
    ["deepseek", "deepseek-chat", deep, deep, null],
    ["openai", "a-model", basic, [], null],
    ["openai-responses", "a-model", basic, [], null],
    ["openrouter", "a-model", basic, [], null],
    ...["chatgpt", "codex", "lmstudio", "ondevice", "stub", "constructor"]
      .map((provider): [string, string, string[], string[], null] => [provider, "a-model", [], [], null])
  ])("%s with %s", (provider, model, offered, known, usual) => {
    expect(effortLevels(provider, model)).toEqual({ offered, known, usual });
  });
});

describe("a level as the AI's own flag", () => {
  const off = { thinking: "disabled" }, level = (reasoningEffort: string) => ({ reasoningEffort });
  test.each<[string, Record<string, object>]>([
    ["anthropic", { off, low: level("low"), medium: level("medium"), high: level("high"), xhigh: level("xhigh"), max: level("max") }],
    ["ollama", { off, low: level("low"), medium: level("medium"), high: level("high"), max: level("max") }],
    ["gemini", { off, low: level("LOW"), medium: level("MEDIUM"), high: level("HIGH") }],
    ["gemini-audio", { off, low: level("LOW"), medium: level("MEDIUM"), high: level("HIGH") }],
    ["deepseek", { off, low: level("low"), high: level("high"), max: level("max") }]
  ])("%s", (provider, flags) => {
    for (const [effort, expected] of Object.entries(flags)) {
      expect(effortFlags(provider, effort), effort).toEqual(expected);
      // A chat in the browser hands on these flags, and the terminal takes --effort. Both send the same request.
      expect(reasoningParamsFor(provider, effortFlags(provider, effort), { maxTokens: 4096 })).toEqual(reasoningParamsFor(provider, { effort }, { maxTokens: 4096 }));
    }
  });

  test("a level that an AI lacks is refused in words and never becomes another one", () => {
    expect(() => effortFlags("anthropic", "hardest")).toThrow("--effort must be one of off, low, medium, high, xhigh, max.");
    expect(() => effortFlags("deepseek", "medium")).toThrow("--effort medium has no matching setting on deepseek, and AMC does not move it to a nearby level. Choose one of off, low, high, max.");
    expect(() => effortFlags("gemini", "max")).toThrow("Choose one of off, low, medium, high, xhigh.");
    expect(effortFlags("openai", "high")).toEqual(level("high"));
    for (const provider of ["stub", "constructor"]) expect(() => effortFlags(provider, "high")).toThrow(`--effort is not admitted for provider "${provider}"`);
  });
});
