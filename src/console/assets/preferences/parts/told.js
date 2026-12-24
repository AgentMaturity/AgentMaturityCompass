// What every AI is told: the way to the person's own text and lines. They stand on the page About you, not here.
import { apiNativeRequest } from "../../api.js";
import { btn } from "../../look/kit.js";

const words = (note) => !note ? "" : note.always ? `Your text is ${note.always.on ? "on" : "off"}. ` : "You have no text yet. ";

export const told = {
  id: "told", group: "told",
  load: async () => ({ note: await apiNativeRequest("/api/v1/about-you") }),
  lines: (data) => [
    { title: "What every AI should know", text: `${words(data?.note)}Write one text for every AI you chat with. It counts for your account in this folder.`,
      control: btn(data?.note?.always ? "Change" : "Write", { to: "./about-you" }), find: "custom instructions personalization preferences memory about me system prompt" },
    { title: "This folder", text: "Files in this folder that every AI reads first, such as AGENTS.md or CLAUDE.md. Read them, change them, and see which count.",
      control: btn("Open", { to: "./folder-instructions" }), find: "CLAUDE.md AGENTS.md GEMINI.md cursorrules instructions project rules init memory" }
  ]
};
