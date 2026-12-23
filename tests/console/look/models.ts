/** Made-up lists of models, in the form of GET-like `models` of the key route. The first of each list is the suggested one. */
const model = (id: string, name: string, pictures: boolean | null = true, leaves?: boolean | null) => ({ id, name, pictures, maxOutput: 16_384, ...(leaves !== undefined && { leaves }) });

export const MODELS: Record<string, ReturnType<typeof model>[]> = {
  anthropic: [model("claude-opus-5-6", "Claude Opus 5.6"), model("claude-haiku-5", "Claude Haiku 5")],
  openai: [model("gpt-5.5", "GPT-5.5"), model("gpt-5.5-mini", "GPT-5.5 mini")],
  openrouter: [model("meta/made-up-model", "Made-up Model")],
  ollama: [model("qwen3:4b", "qwen3:4b", false, false), model("large:cloud", "large:cloud", false, true)],
  lmstudio: [model("small-one", "small-one", null, null)],
  chatgpt: [model("gpt-5.5", "GPT-5.5"), model("gpt-5.5-mini", "GPT-5.5 mini")]
};
/** The name that a chat of the stand-in has for its AI when nobody chose one. */
export const FIRST_MODEL: Record<string, string> = Object.fromEntries(Object.entries(MODELS).map(([id, [first]]) => [id, first!.id]));
