// More about the AIs on the page Connections: what is left at a company, the place and the name in the menu, a server of the firm, and the search service.
import { ask as askRules, PATH, why } from "../aiRules/ownYes.js";
import { review } from "../aiRules/view.js";
import { chosen } from "../choices.js";
import { sameTurn, signing } from "../chat/always.js";
import { keys, myAis, options, signKept } from "../chat/server.js";
import { readApi } from "../hpKit.js";
import { html } from "../look/html.js";
import { alike, companyOf, madeUp, modelOf, known, nameOf, onThisComputer, PROGRAMS } from "../chat/ais.js";
import { address, btn } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { openWays } from "../look/parts/ways.js";
import { stillHere } from "../self/reads.js";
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
/** It is no part of the order, and the menu of the chat shows it behind the own ones, because it answered in this browser. */
export const cameByItself = (s, c) => !c.rank && s.remembered.some((one) => alike(one, c));
/** The menu of the chat holds the AIs of the order first. An own name stands there with the real one below it. */
export function inMenu(s, c, may, use) {
  const { called, rank } = c, real = c.model && modelOf(known(c)), before = cameByItself(s, c), there = rank > 0 || before;
  return html`<section><h2>In your chat menu</h2>
    <p>${rank ? `Place ${rank} of ${s.about.order.length}.` : before ? "The menu shows it behind the AIs that you put there, because it answered in this browser." : "The menu in Chat shows the AIs that you put there."}</p>
    ${may && html`<button type="button" class="l-sw" role="switch" data-act="inMenu" data-val="${c.id}"
      aria-label="Show ${real} in my chat menu" aria-checked="${String(there)}"><i></i>${there ? "Yes" : "No"}</button>`}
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
    ${field("keyName", "Name of its key, in capital letters", html`value="${c?.keyName ?? ""}" placeholder="FIRM_AI_API_KEY" maxlength="64"`)}
    <label for="ai-key">The key for this address</label><input type="password" class="l-input" id="ai-key" name="key" maxlength="16384" autocomplete="off" spellcheck="false"
      placeholder="${c?.keyName && c.saved ? "Saved. Paste one here to replace it" : "Paste it here"}">
    <p class="tiny">Without a name AMC takes one like FIRM_AI_API_KEY. No other key goes to such a server.</p><div class="actions">${buttons}</div></form>`;
};
/** On the page of one AI. Only an owner at this computer sees it. Every AI of the company goes the same way. */
export function anotherAddress(s, c) {
  if (!mayName(s)) return "";
  // A program on this computer: the sheet of the ways holds the field, so that it is the same here and in a chat.
  if (Object.hasOwn(PROGRAMS, c.provider)) return html`<section class="block"><h2>Where does ${c.name} answer?</h2>
    <p>${c.place ? `AMC asks it at ${c.place}, for everybody in this workspace.` : "AMC asks it at its usual address."}</p>
    <div class="actions">${btn("Type its address", { act: "choose", val: "place" })}${c.place && btn("Use the usual address again", { act: "addressBack", val: c.provider, quiet: true })}</div></section>`;
  if (c.kind !== "key") return "";
  const id = family(c.provider);
  return html`<section class="pro block"><h2>${c.host ? `${c.name} at another address` : "Another address"}</h2>
    <p>${c.host ? html`Questions for ${c.name} go to <code>${c.address}</code>${c.keyName ? html`, with the key <code>${c.keyName}</code>` : ", without a key"}. This counts for everybody in this workspace.`
      : `If your firm runs a server of its own for ${c.name}, AMC can ask that one.`}</p>
    ${form(c, html`<input type="hidden" name="company" value="${id}">`, html`<button class="btn">${c.host ? "Save" : "Use this address"}</button>${
      c.host && btn(`Ask ${c.name} itself again`, { act: "addressBack", val: id, quiet: true })}`)}</section>`;
}
/** Under the list: a firm with a server of its own has no key from the company, so its AI stands nowhere yet. */
export const firmServer = (s) => mayName(s) && html`<section class="${globalThis.location?.hash !== "#firm-server" && "pro"} block" id="firm-server"><h2>A server of your firm</h2>
  <p>Some firms run a server of their own for Claude, GPT or another AI. AMC asks it in the way of the company that you pick here. Your words then leave this computer.</p>
  ${form(null, html`<label for="ai-company">Which way of asking does it speak?</label><select class="l-input" id="ai-company" name="company">${
    s.keys.companies.filter(({ host }) => !host).map(({ id, name }) => html`<option value="${id}"${id === "openai" && html` selected`}>${name}</option>`)}</select>`,
  html`<button class="btn">Use this address</button>`)}</section>`;

/** FIRM_AI_API_KEY, or one with the name of the company when another address has that key already. */
const freeName = (api, company, address) => (api.state.keys.companies.some((one) => one.keyName === "FIRM_AI_API_KEY" && one.address !== address) ? `FIRM_AI_${company.toUpperCase()}_API_KEY` : "FIRM_AI_API_KEY");
function typedThere(api) {
  const typed = Object.fromEntries(["company", "address", "keyName", "key"].map((name) => [name, document.querySelector(FORM)?.elements.namedItem(name).value.trim() ?? ""]));
  // Only a program on this computer works without a key.
  return { ...typed, keyName: typed.keyName || (typed.key || /^https:/i.test(typed.address) ? freeName(api, typed.company, typed.address) : "") };
}
/** The whole list of addresses, with one line changed. The page shows the state again, whatever happened. */
async function changeAddress(provider, line) {
  await signKept(SETTING, ({ [provider]: _, ...others }) => (line === null ? others : { ...others, [provider]: line }));
}
const again = async () => ({ keys: await keys("status"), can: await options(), models: null });

const companyAt = (api, id) => api.state.keys.companies.find((one) => one.id === id);

function askAddress(_, __, api) {
  const { company, address, keyName, key } = typedThere(api), { name } = companyAt(api, company);
  let host;
  try { ({ host } = new URL(address)); } catch { return api.toast("This is not a whole address. Write it like https://ai.example.org."); }
  api.ask(`Send questions for ${name} to ${host}?`, `Whoever runs ${host} can read every chat with this AI, for everybody in this workspace. ${key && keyName ? `AMC saves the key as ${keyName}. One that is saved under this name already is replaced.` : ""}`,
    html`${btn("Send them there", { act: "addressYes" })}${btn("Leave it", { act: "amc-shut", quiet: true })}`);
}

async function addressYes(_, __, api) {
  const { company: provider, address, keyName, key } = typedThere(api), company = companyAt(api, provider);
  api.shut();
  if (address !== company.address || (keyName || null) !== (company.keyName ?? null)) await changeAddress(provider, keyName ? `${address} ${keyName}` : address);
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
  if (Object.hasOwn(PROGRAMS, id)) return addressBackYes(id, _, api); // the same computer, so nobody else gets the words
  const { name, keyName } = companyAt(api, id);
  api.ask(`Ask ${name} itself again?`, `Questions then go to ${name} with the usual key.${keyName ? ` The key ${keyName} stays saved until you take it out in the terminal.` : ""}`,
    html`${btn(`Ask ${name} itself`, { act: "addressBackYes", val: id })}${btn("Leave it", { act: "amc-shut", quiet: true })}`);
}
async function addressBackYes(provider, _, api) {
  const { name } = companyAt(api, provider) ?? {};
  api.shut();
  await changeAddress(provider, null);
  if (!name) { const now = await again(); return api.me && api.draw({ ...now, result: `AMC asks ${PROGRAMS[provider]} at its usual address again.` }); }
  const now = await again(), saved = now.keys.companies.find((one) => one.id === provider).saved === true;
  // Without a key from the company this AI has no page any more.
  if (api.me) api.draw({ ...now, ...(!saved && api.state.open && { removed: `Questions go to ${name} itself again.` }), result: `Questions go to ${name} itself again.${saved ? "" : ` AMC has no key from ${name}.`}` });
}

/* ---- who searches the web for every AI that uses tools ---- */

/** The companies that search with a saved key, by the name of their AI, and the site that the signed list then names. */
const SEARCHERS = { anthropic: { name: "Claude", maker: "Anthropic", site: "api.anthropic.com" }, openai: { name: "OpenAI", maker: "OpenAI", site: "api.openai.com" } };
const withKey = (s) => Object.keys(SEARCHERS).filter((id) => s.keys.companies.some((one) => one.id === id && one.saved === true && !one.host));
const searchForm = () => document.querySelector('form[data-act="searchAt"]')?.elements.namedItem("address").value.trim() ?? "";
/** Claude and OpenAI search themselves in a chat of words. Every other AI, and every AI in a folder, needs this. */
export function webSearch(s) {
  if (!mayName(s) || !s.keys.search) return "";
  const { address: at, company, problem, words } = s.keys.search, can = withKey(s), free = can.filter((id) => id !== company || problem);
  const able = s.can?.providers.filter(({ web }) => web?.available).map(({ id }) => SEARCHERS[id]?.name ?? companyOf({ provider: id })) ?? [];
  return html`<section class="block" id="web-search"><h2>Web search</h2>
    <p>${at && !problem ? "Every AI here can look things up on the web, also while it works in a folder."
      : able.length ? `${able.join(" and ")} can look things up in a chat without a folder. No other AI here can yet.` : "No AI here can look things up yet."}</p>
    <p>${at ? problem || words : can.length ? `${can.map((id) => SEARCHERS[id].name).join(" or ")} can search for every AI here, and gets the words of each search. A search costs about one cent, and your saved key pays.`
      : "Claude or OpenAI can do it with a key from there. A search costs about one cent."}</p>
    <div class="actions">${free.map((id) => btn(`Use ${SEARCHERS[id].name}`, { act: "searchWith", val: id }))}
      ${!can.length && btn("Paste a key", { act: "searchKey" })}${at && btn("Stop using it", { act: "searchOff", quiet: true })}</div>
    <form class="pro" data-act="searchAt"><label for="search-at">My own server: the address of a SearXNG server that you or your firm trust</label><input class="l-input" id="search-at" name="address" value="${company ? "" : at}" placeholder="https://search.example.org"
      maxlength="300" autocomplete="off" autocapitalize="off" spellcheck="false" required><div class="actions"><button class="btn">${at && !company ? "Save" : "Use this server"}</button>${
    at && !company && btn("Test it", { act: "searchTest" })}${at && !company && problem && html`<a class="btn quiet" href="${problem.includes("House rules") ? "./house-rules" : "./ai-rules"}">Open that page</a>`}</div></form>
    ${at && html`<p class="pro">How many results an agent gets, and how long it waits, stand in <a class="link" href="./settings">Settings</a>.</p>`}</section>`;
}

/** The words, the price and whose yes counts, before the owner reads the paper. */
const searchQuestion = (id, own) => { const { name, maker } = SEARCHERS[id]; return html`<form class="c-rule" data-act="searchRead" data-val="${id}"><h2 tabindex="-1">Let ${name} search for every AI here?</h2>
  <p>${maker} gets the words of each search, for everybody in this workspace. The AI gets titles, addresses and a few sentences back.</p>
  <p>AMC asks before each search and shows its words, as House rules say.</p>
  <p>A search costs about one cent, and your key from ${maker} pays. Its price list of 28 December 2026 says 10 dollars for 1,000 searches. The rest is the text that it reads. ${maker} can change its prices.</p>
  ${own && !own.on && (own.refusal === null ? html`<label class="y-warning">You work here alone. Without this tick two people have to say yes, so no AI can search yet.
    <span><input type="checkbox" name="ownYesWeb" value="1"> My own yes is enough to search and to open web pages</span></label>` : html`<p>${own.refusal}</p>`)}
  <div class="actions"><button class="btn go" type="submit">Read what changes</button>${btn("Cancel", { act: "amc-shut", quiet: true })}</div></form>`; };
/** Taking a site off the list makes AMC stricter, so the press is the answer. A list without it stays as it is. */
async function closeSite(api, id) {
  const change = { site: { name: SEARCHERS[id].site, on: false, for: "search" } };
  try { const { digest } = await askRules(api, { change }); await askRules(api, { change, approve: digest, confirmed: [] }); }
  catch (error) { if (error.code !== "NOTHING_TO_CHANGE") throw error; }
}
/** After the signature of the list: the choice itself, then the site of the company from before. */
async function searchNow(api, id) {
  const { name } = SEARCHERS[id], before = api.state.keys.search.company;
  api.toast("AMC signs your choice. This takes a few seconds.");
  try { await signKept("web.search", () => id); }
  catch (error) { return api.toast(`${name} does not search yet. Press Use ${name} again. ${why(error)}`, { stay: true }); }
  const now = await again();
  if (api.me) api.draw({ ...now, result: now.keys.search.problem ? "AMC signed it. Something is left to do, under Web search." : `${name} searches for every AI here now.` });
  if (before && before !== id) await closeSite(api, before);
}
/** @param {(api: any, value: string, target: any) => Promise<unknown>} work */
const said = (work) => async (value, target, api) => {
  try { if (await stillHere(api)) await work(api, value, target); }
  catch (error) { api.shut(); if (api.me) api.toast(why(error), { stay: true }); }
};

function askSearch(_, __, api) {
  const typed = searchForm();
  let host;
  try { ({ host } = new URL(typed)); } catch { return api.toast("This is not a whole address. Write it like https://search.example.org."); }
  api.ask(`Let agents search with ${host}?`, `Whoever runs ${host} sees the words that agents search for, for everybody in this workspace.`,
    html`${btn("Use it", { act: "searchYes" })}${btn("Leave it", { act: "amc-shut", quiet: true })}`);
}
const signSearch = async (api, address, result) => {
  const before = api.state.keys.search.company;
  api.shut();
  await signKept("web.search", () => address);
  const now = await again();
  if (api.me) api.draw({ ...now, result: result(now.keys.search) });
  if (before) await closeSite(api, before);
};
const searchActs = {
  // The key goes the same way as every key. Then the person decides whether its company searches for everybody here.
  searchKey: (_, __, api) => openWays(api, { can: api.state.can, way: "key", title: "A key for web search",
    note: "Claude or OpenAI can search the web for every AI here. The company of your key gets the words of each search. A search costs about one cent, and your key pays.",
    done: async ({ provider }) => {
      const id = family(provider), now = await again();
      if (!api.me) return undefined;
      api.draw(SEARCHERS[id] ? now : { ...now, result: `${companyOf({ provider })} does not search for the others. A key from Claude or OpenAI does.` });
      return SEARCHERS[id] && searchActs.searchWith(id, null, api);
    } }),
  searchWith: said(async (api, id) => {
    const { sites } = await readApi(PATH);
    if (api.me) api.show(searchQuestion(id, sites?.ownYes), { label: `Let ${SEARCHERS[id].name} search`, look: "ask" });
  }),
  searchRead: said(async (api, id, form) => {
    const change = { pages: SEARCHERS[id].site, ownYesWeb: new FormData(form).has("ownYesWeb"), search: true };
    let seen;
    try { seen = await askRules(api, { change }); }
    catch (error) {
      if (error.code !== "NOTHING_TO_CHANGE") throw error;
      return api.ask(`Let ${SEARCHERS[id].name} search now?`, "The signed rules allow it already. Your choice is all that is left to sign.",
        html`${btn("Sign my choice", { act: "searchChoose", val: id })}${btn("Cancel", { act: "amc-shut", quiet: true })}`);
    }
    api.set({ ruled: { change, seen, id, current: sameTurn(api) } });
    api.show(html`<div class="c-rule">${review(seen, change)}</div>`, { label: "Read what changes", look: "ask" });
  }),
  ...signing((api) => searchNow(api, api.state.ruled.id)),
  searchChoose: said((api, id) => { api.shut(); return searchNow(api, id); }),
  searchAt: askSearch,
  searchYes: (_, __, api) => signSearch(api, searchForm(), ({ problem }) => problem ? "AMC signed the address. Something is left to do, under Web search." : "Agents can search with it now."),
  searchOff: said((api) => signSearch(api, "", () => "Nobody searches for the AIs here any more. House rules stay as they are.")),
  searchTest: async (_, __, api) => { const { words } = await keys("search-test"); if (api.me) api.draw({ result: words }); }
};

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
  ...searchActs, address: askAddress, addressYes, addressBack, addressBackYes,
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
