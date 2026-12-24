/**
 * The fine values of an answer: how freely the AI chooses its words. Each company has its own rules, and only an AI that
 * uses a value gets one, so nobody sets a value that does nothing.
 *
 * Read on 2026-12-25, none of them tried with a real key:
 * - Google (aistudio.google.com/docs/text-generation) ignores all of them from Gemini 3.5 on and asks to leave them alone for Gemini 3.
 * - Anthropic's newest models refuse them, and so do the thinking models of OpenAI.
 * - DeepSeek (api-docs.deepseek.com/guides/thinking_mode) ignores the temperature while it thinks. Only its Pro model without thinking uses top-p.
 * - Mistral (docs.mistral.ai/api/endpoint/chat) recommends a temperature of 0 to 0.7 and calls the seed `random_seed`.
 * - Groq (console.groq.com/docs/api-reference) has no top-k. Together (docs.together.ai) takes a temperature of 0 to 1.
 * - Fireworks (docs.fireworks.ai/api-reference/post-chatcompletions) takes a top-k of up to 100.
 */
export const FINE_NAMES = ["temperature", "topP", "topK", "seed"] as const;
export type FineName = typeof FINE_NAMES[number];
export type FineValues = Readonly<Partial<Record<FineName, number>>>;
export const FINE_LIMITS: Readonly<Record<FineName, { readonly title: string; readonly min: number; readonly max: number; readonly step: number }>> = {
  temperature: { title: "temperature", min: 0, max: 2, step: 0.1 },
  topP: { title: "top-p", min: 0.05, max: 1, step: 0.05 },
  topK: { title: "top-k", min: 1, max: 100, step: 1 },
  seed: { title: "seed", min: 0, max: 2_147_483_647, step: 1 }
};

const TAKES: Readonly<Record<string, readonly FineName[]>> = {
  deepseek: ["temperature", "topP"], mistral: ["temperature", "topP", "seed"], groq: ["temperature", "topP", "seed"],
  openai: ["temperature", "topP", "seed"], "openai-responses": ["temperature", "topP"],
  together: FINE_NAMES, fireworks: FINE_NAMES, ollama: FINE_NAMES, lmstudio: FINE_NAMES, vllm: FINE_NAMES, llamacpp: FINE_NAMES
};
const HIGHEST: Readonly<Record<string, FineValues>> = { mistral: { temperature: 1 }, together: { temperature: 1 } };

/** `never`: no choice of the person changes that. `max`: this AI takes less than others do. */
export type FineRule = { readonly takes: true; readonly max?: number } | { readonly takes: false; readonly never: boolean; readonly why: string };

export function fineRule(name: FineName, { provider, model, thinks }: { readonly provider: string; readonly model: string | null; readonly thinks: boolean }): FineRule {
  const never: FineRule = { takes: false, never: true, why: `This AI takes no ${FINE_LIMITS[name].title}, or AMC does not know that it does.` };
  if (model === null || !TAKES[provider]?.includes(name)) return never;
  if (provider.startsWith("openai") && !/^(?:chat)?gpt-4/.test(model)) return never; // GPT from 5 on thinks
  if (provider === "deepseek") {
    if (name === "topP" && !/-pro\b/.test(model)) return never;
    if (thinks) return { takes: false, never: false, why: `DeepSeek uses the ${FINE_LIMITS[name].title} only with "No thinking".` };
  }
  const max = HIGHEST[provider]?.[name];
  return { takes: true, ...(max === undefined ? {} : { max }) };
}

const WIRE: Readonly<Record<FineName, string>> = { temperature: "temperature", topP: "top_p", topK: "top_k", seed: "seed" };

/** The params of a request with these values, in the words of the company. A value that this AI does not use stays out. */
export function withFine(provider: string, model: string, params: Record<string, unknown>, values: FineValues): Record<string, unknown> {
  const thinks = !(params.thinking !== null && typeof params.thinking === "object" && (params.thinking as { type?: unknown }).type === "disabled");
  const mine = Object.fromEntries(FINE_NAMES.flatMap(name => {
    const value = values[name], rule = value === undefined ? null : fineRule(name, { provider, model, thinks });
    return rule?.takes !== true ? [] : [[provider === "mistral" && name === "seed" ? "random_seed" : WIRE[name], value]];
  }));
  if (Object.keys(mine).length === 0) return params;
  return provider === "ollama" ? { ...params, options: { ...params.options as Record<string, unknown> | undefined, ...mine } } : { ...params, ...mine };
}

export interface FineFlags { readonly temperature?: string | undefined; readonly topP?: string | undefined; readonly topK?: string | undefined; readonly seed?: string | undefined }

/** The same values from the flags of the terminal. A flag that this AI does not use is refused, never dropped. */
export function withFineFlags(provider: string, model: string | undefined, params: Record<string, unknown>, flags: FineFlags): Record<string, unknown> {
  const values: Partial<Record<FineName, number>> = {};
  for (const name of FINE_NAMES) {
    const typed = flags[name];
    if (typed === undefined) continue;
    if (model === undefined) throw new Error(`--${FINE_LIMITS[name].title}: Add --model, because not every model takes it. No request was sent.`);
    const flag = `--${FINE_LIMITS[name].title}`, thinks = (params.thinking as { type?: unknown } | undefined)?.type !== "disabled";
    const rule = fineRule(name, { provider, model, thinks });
    if (!rule.takes) throw new Error(`${flag}: ${rule.why}${rule.never ? "" : " Add --effort off."} No request was sent.`);
    const { min, max: most, step } = FINE_LIMITS[name], max = rule.max ?? most, value = Number(typed);
    if (!/^\d+(?:\.\d+)?$/.test(typed) || value < min || value > max || (step === 1 && !Number.isSafeInteger(value))) {
      throw new Error(`${flag} takes ${step === 1 ? "a whole number" : "a number"} from ${min} to ${max}. No request was sent.`);
    }
    values[name] = value;
  }
  return model === undefined ? params : withFine(provider, model, params, values);
}
