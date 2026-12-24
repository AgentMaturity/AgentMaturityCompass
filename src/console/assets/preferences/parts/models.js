// The way from "AIs and thinking" to the page where keys, plans and what is left stand.
import { btn } from "../../look/kit.js";

export const models = {
  id: "models", group: "ai",
  lines: () => [{ title: "Your AIs, keys and plans", text: "Add a key, sign in with a ChatGPT plan, choose your order, and see what is left.",
    find: "api key subscription plan chatgpt claude balance credit order first", control: btn("Open", { to: "./integrations?view=ais" }) }]
};
