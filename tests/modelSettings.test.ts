import { expect, test, vi } from "vitest";
import { fastByFlag, withinFast, whyNotFast } from "../src/llm/fastRules.js";
import { asksToThink, highestEffort, withinHighest } from "../src/llm/highestEffort.js";
import { abilitiesOf, rememberAbilities, rememberOne } from "../src/llm/modelAbilities.js";
import { assertNamedLevel, compatibleLevels } from "../src/llm/providers/compatibleLevels.js";
import { withFineFlags } from "../src/llm/fineValues.js";
import { withSummary } from "../src/llm/thinkingSummary.js";
import { ownHome, at } from "./settings/home.js";

const rules = vi.hoisted(() => ({ verified: true, allowed: false, limited: false }));
vi.mock("../src/ops/policy.js", () => ({
  loadOpsPolicy: () => ({ opsPolicy: { ais: { highestThinking: "medium", fastWay: rules.allowed } } }),
  verifyOpsPolicySignature: () => ({ valid: rules.verified })
}));
vi.mock("../src/managed/managedPolicy.js", () => ({ loadManagedState: () => ({ state: "active", policy: { floor: { thinking: { highest: "high" } } } }) }));
vi.mock("../src/budgets/answerRoom.js", () => ({ limitInDollars: () => rules.limited }));
ownHome();
const provider = "openai-responses", model = "gpt-5.5";

test("a resumed chat uses the current limit even when the model usually fits", () => {
  const params = { reasoning: { effort: "high", summary: "auto" } };
  expect(highestEffort(at.project)).toMatchObject({ level: "medium", checked: true });
  expect(() => withinHighest(at.project, provider, model, params)).toThrow(/at most/);
  expect(withinHighest(at.project, provider, model, params, true)).toEqual({ reasoning: { effort: "medium", summary: "auto" } });
  expect(params.reasoning.effort).toBe("high");
});

test("automatic choices honor the checked limit and ambiguous token budgets are refused", () => {
  expect(withinHighest(at.project, provider, "gpt-5.4", {})).toEqual({ reasoning: { effort: "medium" } });
  expect(withinHighest(at.project, provider, model, {})).toEqual({});
  expect(withinHighest(at.project, provider, model, { reasoning: { effort: "low" } })).toEqual({ reasoning: { effort: "low" } });
  expect(() => withinHighest(at.project, "anthropic", "claude-opus-4-6", { thinking: { budget_tokens: 5000 } })).toThrow(/tokens/);
  expect(asksToThink({ think: false }, true)).toBe(false);
  expect(asksToThink({ reasoning_effort: "minimal" }, null)).toBe(true);
  expect(asksToThink({ thinking: { type: "adaptive" } }, null)).toBe(true);
  expect(asksToThink({}, null)).toBeNull();
  rules.verified = false;
  try { expect(() => withinHighest(at.project, provider, model, {})).toThrow(/signature/); }
  finally { rules.verified = true; }
});

test("fast mode requires a known price, owner consent and no dollar ceiling", () => {
  expect(fastByFlag(provider, { model }, {})).toEqual({ service_tier: "fast" });
  expect(() => fastByFlag(provider, {}, {})).toThrow(/--model/);
  expect(() => fastByFlag(provider, { model, baseUrl: "https://other.example" }, {})).toThrow(/own address/);
  expect(whyNotFast(provider, "unknown", undefined, undefined)).toMatch(/no faster/);
  const fast = { service_tier: "priority", stream: true };
  expect(() => withinFast(at.project, "a", provider, model, fast)).toThrow(/owner/);
  expect(withinFast(at.project, "a", provider, model, fast, true)).toEqual({ stream: true });
  rules.allowed = true;
  try {
    expect(withinFast(at.project, "a", provider, model, fast)).toEqual(fast);
    rules.limited = true;
    expect(whyNotFast(provider, model, at.project, "a")).toMatch(/dollars/);
  } finally { rules.allowed = false; rules.limited = false; }
});

test("reported model limits survive a second listing and both OpenAI routes share them", () => {
  const ability = { levels: ["high", "low"] as const, usual: "high" as const, stops: true, longest: 1200 };
  expect(abilitiesOf(provider, model)).toBeNull();
  rememberAbilities(provider, [{ ...ability, id: model }]);
  expect(abilitiesOf("openai", model)).toEqual({ ...ability, levels: ["low", "high"] });
  rememberOne("openai", "second", ability);
  expect(abilitiesOf(provider, model)?.longest).toEqual(1200);
  rememberOne("groq", "custom", ability);
  expect(compatibleLevels("groq", "custom").known).toEqual(["off", "low", "high"]);
  expect(compatibleLevels("ollama", null).known).toEqual([]);
  expect(() => assertNamedLevel("groq", "custom", { think: "medium" })).toThrow(/does not take/);
  expect(() => assertNamedLevel("groq", "llama", { reasoning_effort: "low" })).toThrow(/no level/);
  expect(() => assertNamedLevel("xai", "grok-4.6", { think: false })).toThrow(/cannot turn/);
  assertNamedLevel("groq", "custom", { reasoning: { effort: "low" } });
});

test("sampling flags use provider names and reject unsupported or fractional values", () => {
  const flags = { temperature: "0.5", topP: "0.2", seed: "4" };
  expect(withFineFlags("mistral", "model", {}, flags)).toEqual({ temperature: 0.5, top_p: 0.2, random_seed: 4 });
  expect(withFineFlags("ollama", "model", { options: { keep: 1 } }, { topK: "5" })).toEqual({ options: { keep: 1, top_k: 5 } });
  expect(() => withFineFlags("mistral", "model", {}, { temperature: "1.1" })).toThrow(/0 to 1/);
  expect(() => withFineFlags("openai", "gpt-4", {}, { seed: "2.5" })).toThrow(/whole/);
  expect(() => withFineFlags(provider, model, {}, flags)).toThrow(/no temperature/);
  expect(() => withFineFlags("deepseek", "deepseek-pro", {}, flags)).toThrow(/effort off/);
  expect(() => withFineFlags("openai", undefined, {}, flags)).toThrow(/--model/);
});

test("summary preferences respect disabled thinking and explicit choices", () => {
  expect(withSummary(provider, model, { reasoning: { effort: "low" } }, "always")).toEqual({ reasoning: { effort: "low", summary: "auto" } });
  expect(withSummary(provider, model, {}, "usual")).toEqual({});
  expect(withSummary("anthropic", "claude-opus-4-6", { thinking: { type: "adaptive" } }, "usual")).toMatchObject({ thinking: { display: "summarized" } });
  expect(withSummary("gemini", "gemini-2.5-flash", {}, "usual")).toMatchObject({ generationConfig: { thinkingConfig: { includeThoughts: true } } });
  const disabled = { generationConfig: { thinkingConfig: { thinkingBudget: 0 } } };
  expect(withSummary("gemini", "gemini-helium", disabled, "always")).toEqual(disabled);
  expect(withSummary(provider, model, {}, "never")).toEqual({});
  expect(withSummary("gemini", "unknown", {}, "always")).toEqual({});
});
