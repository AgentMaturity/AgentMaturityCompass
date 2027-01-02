// The older place to make an agent with a name of its own. There is one form for it now: Set-ups for chats, on the page Agents.
import { html } from "./look/html.js";

export function bindPresetProposal(card, me) {
  if (!me?.roles?.includes("OWNER") || !me.nativeCsrfToken || me.userId === "local-demo") return;
  card.insertAdjacentHTML("afterend", String(html`<section class="card"><h2>Set-ups for chats</h2>
    <p>An AI with your words, its tools and its limits, under one name. You make one on the page Agents.</p>
    <p><a class="btn" href="./fleet">Open Agents</a></p></section>`));
}
