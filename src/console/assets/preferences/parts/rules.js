// What an AI may do: the six sentences, and the way to the page where an owner changes them.
import { btn } from "../../look/kit.js";
import { readApi } from "../../hpKit.js";

const FIND = "tools permissions allow deny files commands bash shell web helpers agents mcp";

export const rules = {
  id: "ai-rules", group: "rules",
  load: () => readApi("/api/v1/policy/ai-rules"),
  lines: data => [{ title: "What an AI may do", find: FIND, control: btn("Open", { to: "./ai-rules" }),
    text: data === undefined ? "Loading…" : data === null ? "AMC could not read the rules now." : data.problem ?? "Files, commands, web pages, helpers and tool programs." },
  ...(data?.rows ?? []).map(({ title, sentence }) => ({ title, text: sentence, find: FIND }))]
};
