// What every AI is told: the way to the person's own text and lines. They stand on the page About you, not here.
import { apiNativeRequest } from "../../api.js";
import { btn } from "../../look/kit.js";

const words = (note) => !note ? "" : note.always ? `Your text is ${note.always.on ? "on" : "off"}. ` : "You have no text yet. ";

export const told = {
  id: "told", group: "told",
  load: async () => ({ note: await apiNativeRequest("/api/v1/about-you") }),
  lines: (data) => [
    { title: "What every AI should know", text: `${words(data?.note)}Write one text for every AI you chat with. It counts for your account in this folder.`,
      control: btn(data?.note?.always ? "Change" : "Write", { to: "./about-you" }), find: "custom instructions personalization preferences memory about me CLAUDE.md AGENTS.md system prompt" }
  ]
};
