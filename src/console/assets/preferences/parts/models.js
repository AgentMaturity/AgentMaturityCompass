// The way from "AIs and thinking" to the page where keys, plans and what is left stand.
import { btn } from "../../look/kit.js";

/** Only an owner, or the first person before there is an account, puts in keys. The order belongs to an account. */
const about = ({ thisComputer, roles }) => thisComputer ? "Add a key, sign in with a ChatGPT plan, and see what is left."
  : roles?.includes("OWNER") ? "Add a key, sign in with a ChatGPT plan, choose your order, and see what is left."
  : "Choose your order. An owner connects the AIs here.";

export const models = {
  id: "models", group: "ai", everybody: true,
  lines: (_, { me }) => [{ title: "Your AIs, keys and plans", text: about(me),
    find: "api key subscription plan chatgpt claude balance credit order first", control: btn("Open", { to: "./integrations?view=ais" }) }]
};
