// "After an AI read something from a stranger": the care that AMC's hooks take in Claude Code and Gemini CLI
// (src/enforce/untrustedInputGuard.ts). A signed setting of the workspace, and only an owner changes it.
import { apiPost } from "../../api.js";
import { readApi } from "../../hpKit.js";
import { html } from "../../look/html.js";
import { btn, cmd, seg } from "../../look/kit.js";
import { note } from "./note.js";

const MODES = { enforce: "Ask again", log_only: "Only note it", off: "As usual" };
const STRICT = ["off", "log_only", "enforce"];

async function change(api, mode) {
  try {
    const { untrustedInputGuard } = (await apiPost("/api/v1/guardrails/profile", { name: "untrusted-input-guard", mode })).data;
    note(api, "stranger", { mode: untrustedInputGuard, said: `${MODES[untrustedInputGuard]}. Saved for everybody here.` });
  } catch (error) { note(api, "stranger", { said: error.message }); }
}

export const stranger = {
  id: "stranger", group: "rules",
  load: async () => ({ mode: (await readApi("/api/v1/guardrails/list")).untrustedInputGuard }),
  lines: (data, { me }) => [{ title: "After an AI read something from a stranger", result: data?.said,
    text: data === null || data?.mode === null ? "AMC cannot read this setting now, so it asks again." : "A web page or the answer of a tool program can hold orders for the AI. AMC can ask you again before the AI sends something or changes something bigger. This choice counts for Claude Code and Gemini CLI. The chats of AMC have a switch of their own.",
    control: data?.mode && (me.roles?.includes("OWNER") ? seg("stranger-set", data.mode, Object.entries(MODES), "After an AI read something from a stranger") : html`<span>${MODES[data.mode]}</span>`),
    find: "untrusted input prompt injection web page tool program mcp guard taint rule of two server" }],
  more: () => html`<div class="pro"><p>AMC cannot tell whether a text is harmless. It only remembers that one came in, until the chat ends. When the same chat also read a secret file, AMC refuses to send. Codex gets the note only. In the chats of AMC itself, what a rule or a yes for the chat lets run without a question asks again then. An owner finds that switch under <a href="./ai-rules#afterWeb">Run commands</a>.</p>
    ${cmd("amc guardrails profile untrusted-input-guard --mode enforce", "The same in a terminal. The other modes are log-only and off.")}</div>`,
  acts: {
    "stranger-set"(mode, __, api) {
      const now = api.state.data?.stranger?.mode;
      if (mode === now) return undefined;
      if (STRICT.indexOf(mode) > STRICT.indexOf(now)) return change(api, mode);
      api.ask("Make AMC less strict?", `After an AI read something from a stranger: from ${MODES[now]} to ${MODES[mode]}.`,
        html`${btn("Make it less strict", { act: "stranger-less", val: mode })}${btn("Leave it", { act: "amc-shut", quiet: true })}`);
      return undefined;
    },
    "stranger-less"(mode, __, api) { api.shut(); return change(api, mode); }
  }
};
