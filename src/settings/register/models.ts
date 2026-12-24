import type { Setting } from "../settingTypes.js";

export const MODELS_SETTINGS = {
  "ai.web": {
    group: "chat", title: "New chats may look things up on the web",
    help: "The AI searches when a question needs it. You can switch it on or off in every chat too. This counts for chats in the browser.",
    careful: "The company of the AI chooses the search words from what you write. It takes money for each search.",
    find: "web search internet online look up browse", page: true, takesEffect: "chat",
    control: { kind: "switch", default: false }
  },
  "ai.fallback": {
    group: "ai", title: "When my AI does not answer, go on with",
    help: "The next AI in your order answers when its company is ticked here. This works while the chat is open. Without a tick AMC asks you.",
    careful: "These companies may get the whole chat, without a question.",
    find: "fallback backup failover down outage another ai takes over automatic", takesEffect: "now",
    control: { kind: "list", most: 20, longest: 20, default: [], values: {
      anthropic: "Claude", openai: "OpenAI", chatgpt: "ChatGPT plan", gemini: "Gemini", xai: "Grok", mistral: "Mistral", groq: "Groq", deepseek: "DeepSeek",
      together: "Together", fireworks: "Fireworks", openrouter: "OpenRouter", ollama: "Ollama", lmstudio: "LM Studio", vllm: "vLLM", llamacpp: "llama.cpp",
      ondevice: "Small AI on this Mac"
    } }
  },
  "ai.show-left": {
    group: "ai", title: "Ask what is left when I open an AI on Connections",
    help: "OpenRouter and DeepSeek tell AMC how much money your key or your account has left. Without this you press a button there.",
    careful: "The company gets a small question with your key each time. It costs nothing.",
    find: "balance credit money budget remaining quota", pro: true, page: true, takesEffect: "now",
    control: { kind: "switch", default: false }
  }
} as const satisfies Record<string, Setting>;
