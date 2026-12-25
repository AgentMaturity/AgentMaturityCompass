// What every AI is told: the way to the person's own text and lines, and the pause. The rest stands on the page About you.
import { html } from "../../look/html.js";
import { btn } from "../../look/kit.js";
import { change, get, problem } from "../../mine/common.js";
import { keepsAboutYou } from "../../self/facts.js";
import { note } from "./note.js";

const words = (mine) => !mine ? "" : mine.always ? `Your text is ${mine.always.on ? "on" : "off"}. ` : "You have no text yet. ";

function kept(mine) {
  if (!mine) return "Lines about you, for example how you like answers. ";
  if (mine.reason) return `${mine.reason} `;
  if (!mine.on) return "Paused. No message brings your lines or your text. ";
  const { length } = mine.lines;
  return length === 0 ? "AMC keeps no lines about you yet. " : `AMC keeps ${length === 1 ? "one line" : `${length} lines`} about you. `;
}

export const told = {
  id: "told", group: "told", everybody: true,
  load: async (me) => keepsAboutYou(me) ? { mine: await get("about-you") } : null,
  lines: (data, { me }) => !keepsAboutYou(me) ? [] : [
    { title: "What every AI should know", text: `${words(data?.mine)}Write one text for every AI you chat with. ${me.thisComputer ? "It counts in every folder here." : "It counts for your account in this folder."}`,
      control: btn(data?.mine?.always ? "Change" : "Write", { to: "./about-you" }), find: "custom instructions personalization preferences about me system prompt" },
    { title: "What AMC knows about you", text: `${kept(data?.mine)}You choose which AI company gets them.`,
      control: html`<span class="s-number">${data?.mine?.allowed && !data.mine.damaged && btn(data.mine.on ? "Pause" : "End the pause", { act: "told-pause" })}${btn("Open", { to: "./about-you" })}</span>`,
      find: "memory remember forget lines personal profile saved memories privacy" },
    !me.thisComputer && { title: "This folder", text: "Files in this folder that every AI reads first, such as AGENTS.md or CLAUDE.md. Read them, change them, and see which count.",
      control: btn("Open", { to: "./folder-instructions" }), find: "CLAUDE.md AGENTS.md GEMINI.md cursorrules instructions project rules init memory" }
  ].filter(Boolean),
  acts: {
    async "told-pause"(_, __, api) {
      const { mine } = api.state.data.told;
      try {
        const now = await change(api, "about-you", { on: !mine.on }, "PATCH");
        note(api, "told", { mine: now });
        api.say(now.on ? "The pause is over." : "Paused.");
      } catch (error) {
        if (error.code === "ACCOUNT_NEEDED" || error.status === 401) throw error;
        api.toast(problem(error), { stay: true });
      }
    }
  }
};
