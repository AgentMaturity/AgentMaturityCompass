// More about one AI of the person on the page Connections: what is left at its company, and its place and name in the menu.
import { apiNativeRequest } from "../api.js";
import { chosen } from "../choices.js";
import { readApi } from "../hpKit.js";
import { keys, myAis, options } from "../chat/server.js";
import { html } from "../look/html.js";
import { madeUp, modelOf, known, nameOf, onThisComputer } from "../chat/ais.js";
import { address, btn } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { amount, family, when } from "./facts.js";

/** Only OpenRouter and DeepSeek tell AMC. The others show it on their own page, and AMC does not guess. */
export function left(s, c) {
  if (c.kind !== "key" || !c.usagePage || c.host) return "";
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

/* ---- a server of the firm in the place of the company ---- */

const SETTING = "ai.addresses", FORM = 'form[data-act="address"]';
const mayName = (s) => s.keys && s.me.roles.includes("OWNER") && !s.can?.demo;
const form = (c, company, buttons) => {
  const field = (name, label, more) => html`<label for="ai-${name}">${label}</label><input class="l-input" id="ai-${name}" name="${name}" autocomplete="off" autocapitalize="off" spellcheck="false" ${more}>`;
  return html`<form data-act="address">${company}
    ${field("address", "Address", html`value="${c?.address ?? ""}" placeholder="https://ai.example.org" maxlength="300" required`)}
    ${field("keyName", "Name of its key, in capital letters", html`value="${c?.keyName ?? ""}" placeholder="FIRM_AI_KEY" maxlength="64"`)}
    <label for="ai-key">The key for this address</label><input type="password" class="l-input" id="ai-key" name="key" maxlength="16384" autocomplete="off" spellcheck="false"
      placeholder="${c?.keyName && c.saved ? "Saved. Paste one here to replace it" : "Paste it here"}"><div class="actions">${buttons}</div></form>`;
};
/** On the page of one AI. Only an owner at this computer sees it. Every AI of the company goes the same way. */
export function anotherAddress(s, c) {
  if (c.kind !== "key" || !mayName(s)) return "";
  const id = family(c.provider);
  return html`<section class="pro block"><h2>${c.host ? `${c.name} at another address` : "Another address"}</h2>
    <p>${c.host ? html`Questions for ${c.name} go to <code>${c.address}</code>${c.keyName ? html`, with the key <code>${c.keyName}</code>` : ", without a key"}. This counts for everybody in this workspace.`
      : `If your firm runs a server of its own for ${c.name}, AMC can ask that one.`}</p>
    ${form(c, html`<input type="hidden" name="company" value="${id}">`, html`<button class="btn">${c.host ? "Save" : "Use this address"}</button>${
      c.host && btn(`Ask ${c.name} itself again`, { act: "addressBack", val: id, quiet: true })}`)}</section>`;
}
/** Under the list: a firm with a server of its own has no key from the company, so its AI stands nowhere yet. */
export const firmServer = (s) => mayName(s) && html`<section class="pro block"><h2>A server of your firm</h2>
  <p>Some firms run a server of their own for Claude, GPT or another AI. AMC asks it in the way of the company that you pick here.</p>
  ${form(null, html`<label for="ai-company">Which way of asking does it speak?</label><select class="l-input" id="ai-company" name="company">${
    s.keys.companies.filter(({ host }) => !host).map(({ id, name }) => html`<option value="${id}"${id === "openai" && html` selected`}>${name}</option>`)}</select>`,
  html`<button class="btn">Use this address</button>`)}</section>`;

const typedThere = () => Object.fromEntries(["company", "address", "keyName", "key"].map((name) => [name, document.querySelector(FORM)?.elements.namedItem(name).value.trim() ?? ""]));
/** The whole list of addresses, with one line changed. The page shows the state again, whatever happened. */
async function changeAddress(api, provider, line) {
  const kept = await readApi("/api/v1/policy/settings"), one = kept.settings.find(({ id }) => id === SETTING), { seen, problem } = kept.files.find(({ file }) => file === one.file);
  if (seen === null) throw new Error(problem);
  const { [provider]: _, ...others } = one.value;
  await apiNativeRequest("/api/v1/policy/settings", { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken,
    body: { values: { [SETTING]: line === null ? others : { ...others, [provider]: line } }, seen, confirmed: true } });
}
const again = async () => ({ keys: await keys("status"), can: await options(), models: null });

const companyAt = (api, id) => api.state.keys.companies.find((one) => one.id === id);

function askAddress(_, __, api) {
  const { company, address, keyName, key } = typedThere(), { name } = companyAt(api, company);
  let host;
  try { ({ host } = new URL(address)); } catch { return api.toast("This is not a whole address. Write it like https://ai.example.org."); }
  api.ask(`Send questions for ${name} to ${host}?`, `Whoever runs ${host} can read every chat with this AI, for everybody in this workspace. ${key && keyName ? `AMC saves the key as ${keyName}. One that is saved under this name already is replaced.` : ""}`,
    html`${btn("Send them there", { act: "addressYes" })}${btn("Leave it", { act: "amc-shut", quiet: true })}`);
}

async function addressYes(_, __, api) {
  const { company: provider, address, keyName, key } = typedThere(), company = companyAt(api, provider);
  api.shut();
  if (address !== company.address || (keyName || null) !== (company.keyName ?? null)) await changeAddress(api, provider, keyName ? `${address} ${keyName}` : address);
  let now = await again(), result = "";
  const at = now.keys.companies.find((one) => one.id === provider);
  // The key goes out only now: to the address that is signed, and that this page has read again.
  try {
    if (key && at.address) result = (await keys("save", { provider, key, confirmed: true, address: at.address })).reason;
    else if (at.saved === true) result = (await keys("test", { provider })).reason;
    else result = `Questions go to ${at.host}. AMC has no key for it yet. Open this AI to paste one.`;
  } catch (error) { result = `Questions go to ${at.host}, but its key is not saved. ${error.message}`; }
  now = await again();
  if (api.me) api.draw({ ...now, result });
}

function addressBack(id, _, api) {
  const { name, keyName } = companyAt(api, id);
  api.ask(`Ask ${name} itself again?`, `Questions then go to ${name} with the usual key.${keyName ? ` The key ${keyName} stays saved until you take it out in the terminal.` : ""}`,
    html`${btn(`Ask ${name} itself`, { act: "addressBackYes", val: id })}${btn("Leave it", { act: "amc-shut", quiet: true })}`);
}
async function addressBackYes(provider, _, api) {
  const { name } = companyAt(api, provider);
  api.shut();
  await changeAddress(api, provider, null);
  const now = await again();
  if (api.me) api.draw({ ...now, result: `Questions go to ${name} itself again.${now.keys.companies.find((one) => one.id === provider).saved === true ? "" : ` AMC has no key from ${name}.`}` });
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
        <p>These numbers come from your chats. They do not say which AI is better for others. "No answer" also counts the ones that you stopped. In a folder, one question can take several answers.</p>
        <details><summary>The newest chats with each AI</summary><ul>${ais.filter((one) => one.chats.length).map((one) => html`<li>${nameOf(known(one))}:
          ${one.chats.map(({ chat, at }, i) => html`${i > 0 && ", "}<a class="link" href="./chat?chat=${chat}">${when(at, s.now)}</a>`)}</li>`)}</ul></details>`}
    <div class="actions">${btn(ais ? "Count again" : "Count my chats", { act: "best" })}</div></section>`;
}

export const moreActs = {
  address: askAddress, addressYes, addressBack, addressBackYes,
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
