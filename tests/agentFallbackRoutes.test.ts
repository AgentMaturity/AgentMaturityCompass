/** HP-09: a signed preset's fallback list, read and checked before any session opens. */
import { describe, expect, it } from "vitest";
import { fallbackRoutesFor, type FallbackInput } from "../src/cli/agentFallbackRoutes.js";
import { presetCompositionDigest, type AgentPreset } from "../src/presets/agentPresets.js";

const preset: AgentPreset = { id: "local", description: "local models", providerId: "lmstudio", model: "qwen", fallbacks: [
  { providerId: "vllm", model: "llama" }, { providerId: "anthropic", model: "claude-x", credential: "ANTHROPIC_API_KEY" }] };
const input = (over: Partial<FallbackInput> = {}): FallbackInput => ({ preset, providerId: "lmstudio", model: "qwen", maxTokens: 256, options: {},
  missingCredential: async () => null, ...over });

describe("fallbackRoutesFor", () => {
  it("builds every listed route and its params, in order, beside the first one", async () => {
    const selection = await fallbackRoutesFor(input());
    expect(selection.routes.map(route => [route.providerId, route.models, route.baseUrl])).toEqual([
      ["vllm", ["llama"], "http://127.0.0.1:8000"], ["anthropic", ["claude-x"], "https://api.anthropic.com"]]);
    expect(selection.turn.fallbackRoutes?.map(route => [route.providerId, route.model, route.params.max_tokens])).toEqual([["vllm", "llama", 256], ["anthropic", "claude-x", 256]]);
  });

  it("is empty without a preset or a list, so a run composes as before", async () => {
    expect(await fallbackRoutesFor(input({ preset: undefined }))).toEqual({ routes: [], turn: {} });
    const { fallbacks: _none, ...plain } = preset;
    expect(await fallbackRoutesFor(input({ preset: plain }))).toEqual({ routes: [], turn: {} });
    // The optional field has no default: a preset written before HP-09 keeps its composition digest.
    expect(presetCompositionDigest(plain)).toBe(presetCompositionDigest({ ...plain }));
    expect(Object.hasOwn(plain, "fallbacks")).toBe(false);
  });

  it("refuses, in words, a list that no longer matches the first route, the stand-in, a missing credential or params a fallback cannot take", async () => {
    await expect(fallbackRoutesFor(input({ providerId: "ollama" }))).rejects.toThrow(/--provider or --model changes the first route/);
    await expect(fallbackRoutesFor(input({ preset: { ...preset, fallbacks: [{ providerId: "stub", model: "amc-stub-1" }] } }))).rejects.toThrow(/cannot be part of a fallback list/);
    await expect(fallbackRoutesFor(input({ missingCredential: async route => route.providerId === "anthropic" ? "MISSING_CREDENTIAL: not configured" : null })))
      .rejects.toThrow(/Fallback route anthropic\/claude-x in preset "local": MISSING_CREDENTIAL/);
    // The run's reasoning flags apply to every route; one that cannot take them refuses the run before it starts.
    await expect(fallbackRoutesFor(input({ options: { thinking: "enabled" } }))).rejects.toThrow(/Fallback route vllm\/llama in preset "local": vllm has no switch that turns thinking on; choose a level with --reasoning-effort\./);
  });
});

it("uses the Chat length field for each actual origin", async () => {
  const { paramsFor } = await import("../src/cli-agent-options.js");
  expect(paramsFor("openai", 256)).toEqual({ max_completion_tokens: 256 });
  expect(paramsFor("openai", 256, { baseUrl: "https://api.openai.com:443/" })).toEqual({ max_completion_tokens: 256 });
  const baseUrl = "https://api.openai.com.example.org";
  for (const id of ["openai", "groq", "xai", "mistral", "openrouter", "together", "fireworks"])
    expect(paramsFor(id, 256, { baseUrl })).toEqual({ max_tokens: 256 });
  const result = await fallbackRoutesFor(input({ preset: { ...preset, fallbacks: [
    { providerId: "openai", model: "custom", baseUrl, credential: "CUSTOM" },
    { providerId: "openai", model: "other" }
  ] } }));
  expect(result.turn.fallbackRoutes?.map(r => r.params)).toEqual([{ max_tokens: 256 }, { max_completion_tokens: 256 }]);
});
