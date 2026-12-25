/** HP-10: one `--effort` scale, translated per provider exactly, refused in words where a provider has no such level. */
import { describe, expect, it } from "vitest";
import { EFFORT_LEVELS, reasoningParamsFor } from "../src/llm/reasoningParams.js";
import { paramsFor } from "../src/cli-agent-options.js";

const at = (providerId: string, effort: string, tools?: string) => reasoningParamsFor(providerId, { effort }, { maxTokens: 4096, ...(tools === undefined ? {} : { tools }) });

describe("--effort", () => {
  it("sends each level as the provider's own setting of the same name", () => {
    // MUTATION: make effortOptions return {} for a level and the wire value disappears here.
    expect(Object.fromEntries(EFFORT_LEVELS.filter(level => level !== "medium" && level !== "xhigh").map(level => [level, at("deepseek", level)]))).toEqual({
      off: { thinking: { type: "disabled" } }, low: { reasoning_effort: "low" }, high: { reasoning_effort: "high" }, max: { reasoning_effort: "max" } });
    expect(Object.fromEntries(EFFORT_LEVELS.map(level => [level, at("anthropic", level, "workspace")]))).toEqual({
      off: { thinking: { type: "disabled" } }, low: { output_config: { effort: "low" } }, medium: { output_config: { effort: "medium" } },
      high: { output_config: { effort: "high" } }, xhigh: { output_config: { effort: "xhigh" } }, max: { output_config: { effort: "max" } } });
    expect(Object.fromEntries(EFFORT_LEVELS.filter(level => level !== "max").map(level => [level, at("gemini", level)]))).toEqual({
      off: { generationConfig: { thinkingConfig: { includeThoughts: false, thinkingBudget: 0 } } },
      low: { generationConfig: { thinkingConfig: { thinkingLevel: "LOW" } } }, medium: { generationConfig: { thinkingConfig: { thinkingLevel: "MEDIUM" } } },
      high: { generationConfig: { thinkingConfig: { thinkingLevel: "HIGH" } } },
      xhigh: { generationConfig: { thinkingConfig: { thinkingLevel: "XHIGH" } } } });
    expect(Object.fromEntries(EFFORT_LEVELS.filter(level => level !== "xhigh").map(level => [level, at("ollama", level)]))).toEqual({
      off: { think: false }, low: { think: "low" }, medium: { think: "medium" }, high: { think: "high" }, max: { think: "max" } });
  });

  it("refuses a level the provider lacks instead of moving it to a neighbour, and names the levels it has", () => {
    expect(() => at("deepseek", "medium")).toThrow("--effort medium has no matching setting on deepseek, and AMC does not move it to a nearby level. Choose one of off, low, high, max.");
    for (const id of ["ollama", "deepseek"]) expect(() => at(id, "xhigh")).toThrow("--effort xhigh has no matching setting");
    expect(() => at("gemini", "max")).toThrow(/Choose one of off, low, medium, high, xhigh\.$/);
  });

  it("is refused where AMC does not decode reasoning output, and never mixed with the per-provider flags", () => {
    expect(at("openai", "low")).toEqual({ reasoning_effort: "low" });
    expect(at("openai-responses", "low")).toEqual({ reasoning: { effort: "low" } });
    for (const providerId of ["lmstudio", "azure-openai", "stub", "pi-ai:groq"]) {
      expect(() => at(providerId, "low"), providerId).toThrow(/--effort is not admitted for provider/);
    }
    expect(() => reasoningParamsFor("anthropic", { effort: "low", thinking: "disabled" }, { maxTokens: 4096 })).toThrow(/--effort replaces --thinking/);
    expect(() => at("anthropic", "extreme")).toThrow("--effort must be one of off, low, medium, high, xhigh, max.");
    expect(() => at("__proto__", "low")).toThrow(/not admitted/);
  });

  it("reaches the request params beside the output bound, and leaves a run without it unchanged", () => {
    expect(paramsFor("anthropic", 1024, { effort: "high", tools: "workspace" })).toEqual({ max_tokens: 1024, stream: true, output_config: { effort: "high" } });
    expect(paramsFor("ollama", 1024, { effort: "off" })).toMatchObject({ think: false });
    expect(paramsFor("anthropic", 1024, {})).toEqual({ max_tokens: 1024, stream: true });
  });
});
