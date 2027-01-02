// "Set AMC up": the four things that a person decides first, on one page. Each one can be left out, and all of them stand in
// the settings too. The page has no words for "done", because nobody has to finish it.
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { back } from "../look/parts/facts.js";
import { keepMyWork } from "../look/parts/account.js";
import { owner } from "../self/facts.js";
import { row, rowsOf } from "./rows.js";
import { setsOf } from "./suggest.js";

const step = (title, text, inside) => html`<li><h2>${title}</h2><p class="s-about">${text}</p>${inside}</li>`;

/** @param {object} s the state of the settings page. @param {unknown} picture the picture that chooses dark or light */
export function firstView(s, picture) {
  const depth = rowsOf(s).find(({ id }) => id === "look.depth"), ais = s.data?.over?.ais, ready = setsOf(s).filter(({ mine }) => !mine);
  const connected = ais?.providers?.some(({ credential }) => credential?.configured) || ais?.start?.ais?.length > 0;
  return html`${back("./settings", "All settings")}<header class="lede"><h1 tabindex="-1" id="set-head">Set AMC up.</h1><p>Four short steps.</p>
      <p class="soft">Leave out what you do not need. Everything counts at once, and you can change it later.</p></header>
    <ol class="s-steps s-part" id="set-part">${step("How AMC looks", "Press the side you like.", picture)}
    ${step("How you work", "A ready set changes many settings together. You see each change before it counts.", html`<div class="s-ready">${ready.map(({ id, title }) =>
        html`<button type="button" class="pill" data-act="sets-see" data-val="${id}">${title}</button>`)}</div>${depth && html`<ul class="s-rows">${row(depth)}</ul>`}`)}
    ${step("Your first AI", connected ? "An AI is connected. You can add more." : owner(s.me) || s.me.thisComputer ? "Use a key, a ChatGPT plan, or an AI that runs on this computer." : "An owner connects the AIs here.",
      html`<div class="actions">${btn(connected ? "See your AIs" : "Connect an AI", { to: "./integrations?view=ais" })}</div>`)}
    ${step("Your things from elsewhere", s.view.keeps ? "From Claude Code, Codex, pi, ChatGPT and others. The other program stays as it is." : "This needs an account, so that AMC knows whose things they are.",
      s.view.keeps ? html`<div class="actions">${btn("Bring settings", { act: "moving-choose" })}${owner(s.me) && btn("Bring skills and texts", { to: "./bring" })}${btn("Bring old chats", { to: "./old-chats" })}</div>`
        : s.me.thisComputer && html`<div class="actions">${keepMyWork(s.me)}</div>`)}</ol>
    <div class="actions" data-lamp>${btn("Ask the first question", { to: "./chat", go: true })}${btn("See all settings", { to: "./settings" })}</div>`;
}
