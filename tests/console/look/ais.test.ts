import { beforeEach, describe, expect, test, vi } from "vitest";
import { AI_COMPANIES } from "../../../src/llm/aiCompanies.js";
import { COMPANIES, PROGRAMS, companyOf, goesTo, known, modelOf, nameOf, onThisComputer, recall, remember, stays } from "../../../src/console/assets/chat/ais.js";
import { MODEL_SERVERS } from "./keyStandIn.js";

const ai = (provider: string, more = {}) => ({ provider, model: "m-1", name: "", leaves: null, pictures: null, ...more });

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) });
});

describe("the names of the AIs", () => {
  test("the page and the server use the same names for the same companies", () => {
    expect(Object.fromEntries(Object.entries(COMPANIES).map(([id, [name]]) => [id, name]))).toEqual(Object.fromEntries(AI_COMPANIES.map(({ id, name }) => [id, name])));
    for (const [id, [, called]] of Object.entries(COMPANIES)) if (called) expect(AI_COMPANIES.find((one) => one.id === id)!.ais).toBe(called);
    expect(PROGRAMS).toEqual(MODEL_SERVERS);
  });

  test("a second door of a company is the same company, and an unknown one keeps its own word", () => {
    expect([nameOf(ai("openai-responses")), companyOf(ai("gemini-audio")), companyOf(ai("new-one"))]).toEqual(["GPT", "Google", "new-one"]);
  });

  test("a ChatGPT plan is called ChatGPT and its words go to OpenAI, and the small AI of the Mac app stays here", () => {
    const plan = ai("chatgpt", { name: "GPT-5.5" }), small = ai("ondevice", { name: "Small AI on this Mac" });
    expect([nameOf(plan), modelOf(plan), companyOf(plan), stays(plan), onThisComputer(plan)]).toEqual(["ChatGPT", "GPT-5.5", "OpenAI", false, false]);
    expect([nameOf(small), modelOf(small), stays(small), onThisComputer(small)]).toEqual(["Small AI", "Small AI on this Mac", true, true]);
    expect(goesTo(plan)).toBe("Your words go to OpenAI. The record stays on this computer.");
    expect(goesTo(small)).toBe("Your words stay on this computer.");
  });

  test("an AI on this computer and one of many makers is called by its model", () => {
    expect([nameOf(ai("ollama", { model: "qwen3:4b" })), nameOf(ai("groq", { name: "Llama 4" })), modelOf(ai("anthropic", { name: "Claude Opus 5.6" })), nameOf(ai("stub"))])
      .toEqual(["qwen3:4b", "Llama 4", "Claude Opus 5.6", "Made-up answers"]);
  });
});

describe("where the words go", () => {
  test("it says that they stay only when that is known", () => {
    expect([ai("ollama", { leaves: false }), ai("ollama", { leaves: true }), ai("ollama"), ai("anthropic"), ai("stub")].map(stays)).toEqual([true, false, false, false, true]);
    expect(goesTo(ai("ollama", { leaves: false }))).toBe("Your words stay on this computer.");
    expect(goesTo(ai("ollama", { leaves: true }))).toContain("in the cloud of Ollama. Your words go there.");
    expect(goesTo(ai("lmstudio"))).toBe("Your words go to LM Studio on this computer.");
    expect(goesTo(ai("anthropic"))).toBe("Your words go to Anthropic. The record stays on this computer.");
  });
});

describe("the choice that this browser remembers", () => {
  test("the last chosen AI is the first, and each stands there once", () => {
    remember(ai("ollama", { leaves: false }));
    remember(ai("anthropic"));
    remember(ai("ollama", { leaves: false }));
    expect(recall().map(({ provider }: { provider: string }) => provider)).toEqual(["ollama", "anthropic"]);
    expect(known({ provider: "ollama", model: "m-1" }).leaves).toBe(false);
    expect(known({ provider: "ollama", model: "other" })).toMatchObject({ model: "other", leaves: null });
  });

  test("nothing but the five known facts is kept", () => {
    remember({ ...ai("anthropic"), key: "secret" } as never);
    expect(JSON.stringify(recall())).not.toContain("secret");
  });

  test("a damaged memory is no memory", () => {
    localStorage.setItem("amc-chat-ais", '[{"provider":7},"x",{"provider":"openai","model":"gpt-5.5"}]');
    expect(recall()).toEqual([{ provider: "openai", model: "gpt-5.5" }]);
    localStorage.setItem("amc-chat-ais", "{");
    expect(recall()).toEqual([]);
  });
});
