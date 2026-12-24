// More about one AI of the person on the page Connections: what is left at its company, and its place and name in the menu.
import { chosen } from "../choices.js";
import { keys } from "../chat/server.js";
import { html } from "../look/html.js";
import { modelOf, known } from "../chat/ais.js";
import { address, btn } from "../look/kit.js";
import { family, when } from "./facts.js";

/** Only OpenRouter and DeepSeek tell AMC. The others show it on their own page, and AMC does not guess. */
export function left(s, c) {
  if (c.kind !== "key" || !c.usagePage) return "";
  const said = s.left?.id === c.id && s.left;
  const text = said ? said.words : c.tellsLeft ? `AMC can ask ${c.name}. It costs nothing.`
    : `${c.name} does not tell AMC what is left. Its own page shows it.`;
  return html`<section><h2>How much is left?</h2><p${said && html` data-result`}>${text}${
    said && html` <small class="soft">${when(said.askedAt, s.now)}</small>`}</p><div class="actions">
    ${c.tellsLeft && btn(said ? "Ask again" : "What is left?", { act: "left", val: c.id })}
    <a class="btn quiet" href="${address(c.usagePage)}" target="_blank" rel="noopener noreferrer">Open ${c.name}'s page</a></div></section>`;
}

const ask = async (id, api) => {
  const answer = await keys("left", { provider: family(id.split(":")[1]) });
  if (api.me && api.state.open === id) api.draw({ left: { id, ...answer } });
};
/** The menu of the chat holds the AIs of the order. An own name stands there with the real one below it. */
export function inMenu(s, c, may, use) {
  const { called, rank } = c, real = c.model && modelOf(known(c));
  return html`<section><h2>In your chat menu</h2>
    <p>${rank ? `Place ${rank} of ${s.about.order.length}.` : "The menu in Chat shows the AIs that you put there."}</p>
    ${may && html`<button type="button" class="l-sw" role="switch" data-act="inMenu" data-val="${c.id}"
      aria-label="Show ${real} in my chat menu" aria-checked="${String(rank > 0)}"><i></i>${rank ? "Yes" : "No"}</button>`}
    ${may && rank > 0 && html`<form data-act="nameIt" data-val="${c.id}"><label for="ai-name">Your own name for it</label>
      <input class="l-input" id="ai-name" name="name" maxlength="40" value="${called}" placeholder="${real}" autocomplete="off">
      <button class="btn">Save the name</button></form>
      <p>Only you see it. No AI gets it, and the record keeps the real name.</p>`}
    <div class="actions">${btn("Put them in order", { to: "./integrations?view=ais" })}${use}</div></section>`;
}

export const moreActs = { left: (id, _, api) => ask(id, api) };

/** For a person who wants the number without a press: one question each time the page of that AI opens. */
export function askAtOpen(api, question = ask) {
  const s = api.state, company = s.keys?.companies?.find(({ id, saved, tellsLeft }) => saved === true && tellsLeft && s.open === "key:" + id);
  if (!company || s.leftAsked || chosen("ai.show-left") !== true) return;
  api.set({ leftAsked: true });
  void question(s.open, api).catch(() => { /* the button is still there and says what is wrong */ });
}
