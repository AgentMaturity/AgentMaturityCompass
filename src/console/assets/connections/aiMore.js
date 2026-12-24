// More about one AI of the person on the page Connections: what is left at its company, and its place and name in the menu.
import { chosen } from "../choices.js";
import { keys, myAis } from "../chat/server.js";
import { html } from "../look/html.js";
import { madeUp, modelOf, known, nameOf, onThisComputer } from "../chat/ais.js";
import { address, btn } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { amount, family, when } from "./facts.js";

/** Only OpenRouter and DeepSeek tell AMC. The others show it on their own page, and AMC does not guess. */
export function left(s, c) {
  if (c.kind !== "key" || !c.usagePage) return "";
  const said = s.left?.id === c.id && s.left;
  const text = said ? said.words : c.tellsLeft ? `AMC can ask ${c.name}. It costs nothing.`
    : `${c.name} does not tell AMC what is left. Its own page shows it.`;
  return html`<section><h2>How much is left?</h2><p>${text}${
    said && html` <small class="soft">${when(said.askedAt, s.now)}</small>`}</p><div class="actions">
    ${c.tellsLeft && btn(said ? "Ask again" : "What is left?", { act: "left", val: c.id })}
    <a class="btn quiet" href="${address(c.usagePage)}" target="_blank" rel="noopener noreferrer">Open ${c.name}'s page</a></div></section>`;
}

const ask = async (id, api) => {
  const answer = await keys("left", { provider: family(id.split(":")[1]) });
  if (api.me && api.state.open === id) api.draw({ left: { id, ...answer } });
  return answer.words;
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

const FEW = 5; // the same as FEW_CHOICES in src/observability/usageReport.ts
const wait = (ms) => (ms === null ? "Not known" : ms < 1000 ? "Under 1 second" : `${Math.round(ms / 1000)} seconds`);
/** What the person's own chats say about each AI. AMC counts and names no winner. */
export function best(s) {
  const ais = s.best?.ais.filter((one) => !madeUp(one));
  return html`<section class="block pro" id="best"><h2>Which AI works best for me?</h2>
    ${!ais ? html`<p>AMC can count your own chats: answers, waiting time, cost, and whose answer you took when two AIs answered.</p>`
      : !ais.length ? html`<p data-result>No answers yet. Ask an AI something in Chat first.</p>`
      : html`<div data-result>${table(["AI", "Answers", "No answer", "Usual wait", "Cost", "You took its answer"], ais.map((one) => [
        html`${nameOf(known(one))}${nameOf(known(one)) !== modelOf(known(one)) && html`<br><small class="soft">${modelOf(known(one))}</small>`}`,
        one.answers, one.noAnswer, wait(one.waitMs), onThisComputer(one) ? "No key needed" : amount({ ...one, requests: one.answers + one.noAnswer }),
        !s.best.takenKnown ? "AMC cannot check it" : one.asked < FEW ? "Too few to say" : `${one.taken} of ${one.asked} times`]))}</div>
        ${s.best.harder?.asked > 0 && html`<p>Was harder worth it? When the same AI answered again and thought harder, you took ${s.best.harder.asked === 1
          ? s.best.harder.taken ? "the harder answer" : "the first answer" : `the harder answer ${s.best.harder.taken} of ${s.best.harder.asked} times`}.</p>`}
        <p>These numbers come from your chats. They do not say which AI is better for others. "No answer" also counts the ones that you stopped. In a folder, one question can take several answers.</p>
        <details><summary>The newest chats with each AI</summary><ul>${ais.filter((one) => one.chats.length).map((one) => html`<li>${nameOf(known(one))}:
          ${one.chats.map(({ chat, at }, i) => html`${i > 0 && ", "}<a class="link" href="./chat?chat=${chat}">${when(at, s.now)}</a>`)}</li>`)}</ul></details>`}
    <div class="actions">${btn(ais ? "Count again" : "Count my chats", { act: "best" })}</div></section>`;
}

export const moreActs = {
  left: async (id, _, api) => api.say(await ask(id, api)), // only a press speaks: the setting asks without one
  best: async (_, __, api) => { const found = await myAis(); if (api.me) api.draw({ best: found }); }
};

/** For a person who wants the number without a press: one question each time the page of that AI opens. It waits for the
 *  cost of the month, because an answer that comes in between would throw that away (`refresh` in data.js). */
export function askAtOpen(api, question = ask) {
  const s = api.state, company = s.keys?.companies?.find(({ id, saved, tellsLeft }) => saved === true && tellsLeft && s.open === "key:" + id);
  if (!company || s.leftAsked || !(s.checked || s.me?.thisComputer) || chosen("ai.show-left") !== true) return;
  api.set({ leftAsked: true });
  void question(s.open, api).catch(() => { /* the button is still there and says what is wrong */ });
}
