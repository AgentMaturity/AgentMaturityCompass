import type { Setting } from "../settingTypes.js";

export const MODELS_SETTINGS = {
  "ai.web": {
    group: "chat", title: "New chats may look things up on the web",
    help: "The AI searches when a question needs it. You can switch it on or off in every chat too.",
    careful: "The company of the AI chooses the search words from what you write. It takes money for each search.",
    find: "web search internet online look up browse", page: true, takesEffect: "chat",
    control: { kind: "switch", default: false }
  },
  "ai.show-left": {
    group: "ai", title: "Ask what is left when I open an AI on Connections",
    help: "OpenRouter and DeepSeek tell AMC how much money your key or your account has left. Without this you press a button there.",
    careful: "The company gets a small question with your key each time. It costs nothing.",
    find: "balance credit money budget remaining quota", pro: true, page: true, takesEffect: "now",
    control: { kind: "switch", default: false }
  }
} as const satisfies Record<string, Setting>;
