/** How hard an AI can think: what AMC offers for each AI, what it takes as known, and which flag each level becomes. */
import { describe, expect, test } from "vitest";
import { effortLevels, mustNotThink } from "../../src/llm/effortLevels.js";
import { effortFlags, reasoningParamsFor } from "../../src/llm/reasoningParams.js";

const ALL = ["off", "low", "medium", "high", "max"], THINKS = ALL.slice(1), GEMINI = ALL.slice(0, 4);

describe("the levels of an AI", () => {
  test.each<[string, string | null, string, string[], string[]]>([
    // Claude: from the models that Anthropic lists for effort. Some of them never stop thinking, one has no max.
    ["anthropic", "claude-opus-5", "none", ALL, ALL],
    ["anthropic", "claude-haiku-5-5", "workspace", ALL, ALL],
    ["anthropic", "claude-opus-5-5", "none", THINKS, THINKS],
    ["anthropic", "claude-sonnet-5-5", "web", THINKS, THINKS],
    ["anthropic", "claude-opus-4-5-20251101", "none", GEMINI, GEMINI],
    ["anthropic", "claude-of-tomorrow", "none", ["off"], ["off"]],
    ["anthropic", null, "none", ALL, []],
    // Google: AMC can ask for four levels, and the company's page says which ones a model has.
    ["gemini", "gemini-3-pro-preview", "none", GEMINI, ["low", "high"]],
    ["gemini", "gemini-3.8-flash", "workspace", GEMINI, ["low", "medium", "high"]],
    ["gemini", "gemini-4-carbon", "none", GEMINI, ["low", "medium", "high"]],
    ["gemini", "gemini-3.8-flash-of-tomorrow", "none", GEMINI, []],
    ["gemini", null, "none", GEMINI, []],
    ["gemini-audio", "gemini-3.6-flash", "none", GEMINI, ["low", "medium", "high"]],
    ["ollama", "a-model", "none", ALL, []],
    ["ollama", "a-model", "workspace", ALL, []],
    ["deepseek", "deepseek-chat", "none", ["off"], ["off"]],
    ["deepseek", "deepseek-chat", "workspace", ["off", "low", "high", "max"], ["off", "low", "high", "max"]],
    ...["openai", "openai-responses", "chatgpt", "codex", "lmstudio", "openrouter", "ondevice", "stub", "constructor"]
      .map((provider): [string, string, string, string[], string[]] => [provider, "a-model", "none", [], []])
  ])("%s with %s and %s tools", (provider, model, tools, offered, known) => {
    expect(effortLevels(provider, model, tools)).toEqual({ offered, known });
  });

  test("only DeepSeek without a folder must not think", () => {
    expect([mustNotThink("deepseek", "none"), mustNotThink("deepseek", "workspace"), mustNotThink("anthropic", "none")]).toEqual([true, false, false]);
  });
});

describe("a level as the AI's own flag", () => {
  const off = { thinking: "disabled" }, level = (reasoningEffort: string) => ({ reasoningEffort });
  test.each<[string, Record<string, object>]>([
    ["anthropic", { off, low: level("low"), medium: level("medium"), high: level("high"), max: level("max") }],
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
    expect(() => effortFlags("anthropic", "hardest")).toThrow("--effort must be one of off, low, medium, high, max.");
    expect(() => effortFlags("deepseek", "medium")).toThrow("--effort medium has no matching setting on deepseek, and AMC does not move it to a nearby level. Choose one of off, low, high, max.");
    expect(() => effortFlags("gemini", "max")).toThrow("Choose one of off, low, medium, high.");
    for (const provider of ["openai", "constructor"]) expect(() => effortFlags(provider, "high")).toThrow(`--effort is not admitted for provider "${provider}"`);
  });
});
