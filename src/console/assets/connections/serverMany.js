// Several saved tool programs at once: the whole start of each, one password, and then the tools of all that answered with
// one yes. The steps of Studio stay the same: each program has a word of its own, its own signed row and its own yes.
import { change, get, writes } from "../mine/common.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { count } from "./facts.js";
import { lede } from "./parts.js";
import { allTicked, offers, partOf, severalPeople, tickAll, ticksOf } from "./serverTools.js";

/** Studio keeps twenty words at a time, and each program needs two. */
const MOST = 10;
const LIST = "./integrations?view=servers";
const back = html`<a class="l-back" href="${LIST}">${ico("back")} Tool programs</a>`;
const nameOf = ({ scope, id }) => `${scope}:${id}`;

export const waitingOf = ({ servers }) => servers.filter(({ state }) => !["reviewed", "not-trusted"].includes(state)).slice(0, MOST);

const lacks = ({ asks }) => asks.filter(({ saved }) => !saved).map(({ name }) => name);
/** Its own page has the field for a key and the sign-in. */
const alone = (one) => btn(`Look at ${one.id} alone`, { act: "serverLook", val: one.full });
const box = (mark, on, words, off) => html`<label class="l-tick"><input type="checkbox" id="add-${mark}" data-mark="${mark}"${on && html` checked`}${off && html` disabled`}> <span>${words}</span></label>`;
const on = ({ marks }, one, at) => lacks(one).length === 0 && !one.signIn && (marks[`${at}-on`] ?? true);

function program(add, one, at) {
  const { runs } = one, keys = lacks(one);
  return html`<li class="s-row wide l-tool"><div>${box(`${at}-on`, on(add, one, at), html`<b>${one.id}</b>`, keys.length > 0 || one.signIn)}
      ${(runs.address ? [["Address", runs.address]] : [["Program", runs.program], ...runs.args.map((arg, i) => [`Argument ${i + 1}`, arg === "" ? "(empty)" : arg])]).map(([name, value]) => html`<p>${name}: ${value}</p>`)}</div>
    <div>${one.why && html`<p>${one.why}</p>`}
      ${keys.length > 0 && html`<p>It needs ${keys.length === 1 ? "a key" : "keys"} first: ${keys.join(", ")}.</p>${alone(one)}`}${one.signIn && alone(one)}
      ${one.fetches && box(`${at}-fetches`, add.marks[`${at}-fetches`], `${one.id} fetches its program again at each start, or picks it then, so AMC cannot tell you when it changes. Use it all the same.`)}</div></li>`;
}

export function manyStart(add) {
  const programs = add.all.some(({ runs }) => !runs.address);
  return html`${back}${lede("Check what starts.", "", "AMC starts each ticked program once, and asks for its tools.")}
    ${add.running && html`<p role="status">AMC asks ${add.running} for its tools. This can take half a minute.</p>`}
    <form class="block" data-act="manyLook"><ul class="s-rows l-tools">${add.all.map((one, at) => program(add, one, at))}</ul>
      ${programs && html`<p>They run with your own rights on this computer, outside the fence that AMC puts around its own commands. Only start programs that you trust.</p>`}
      <div class="l-add"><div class="field-in"><label for="add-word">Your password</label><input id="add-word" type="password" autocomplete="current-password" required maxlength="1024"></div>
      <div class="actions"><button type="submit" class="btn go"${add.running && html` disabled`}>Look at their tools</button>${btn("Leave", { to: LIST })}</div></div></form>`;
}

const looked = (add) => add.all.flatMap(({ seen }, at) => seen ? [partOf(add, at)] : []);
const whyNot = (one) => one.why || (lacks(one).length > 0 ? `It needs ${lacks(one).length === 1 ? "a key" : "keys"} first: ${lacks(one).join(", ")}.` : "You did not tick it.");
export function manyTools(add) {
  const parts = looked(add), left = add.all.filter(({ seen }) => !seen);
  return html`${back}${lede("What may they do?", "", "Tick the tools that your AIs may use. The words below come from the programs, not from AMC.")}
    <form data-act="manyAllow">${parts.length > 1 && html`<div class="actions">${btn(allTicked(parts) ? "Untick every tool" : "Tick every tool", { act: "manyAll" })}</div>`}
      ${parts.map((part) => html`<section class="block"><h2>${part.id}</h2>${offers(part)}</section>`)}
      ${left.length > 0 && html`<section class="block"><h2>Not looked at</h2><ul class="s-rows">${left.map((one) => html`<li class="s-row"><div><h3>${one.id}</h3><p>${whyNot(one)}</p></div>${alone(one)}</li>`)}</ul></section>`}
      <section class="block">${parts.map(severalPeople).find(Boolean)}<p>After your yes, each new chat in this folder starts these programs. You can switch each one off on its page. Chats that are open in this folder cannot go on after this. A new chat starts with the new tools.</p>
      <div class="actions"><button type="submit" class="btn go">Allow these tools</button>${btn("Leave without saving", { to: LIST })}</div></section></form>`;
}

const draw = (api, more) => api.draw({ add: { ...api.state.add, ...more } });
const put = (api, at, more) => draw(api, { all: api.state.add.all.map((one, i) => i === at ? { ...one, ...more } : one) });
/** What starts, for each of them, with a word for the next step. Nothing starts here. */
const planned = async (api, { full, sha256, ...before }) => {
  const { word, id, runs, keys, fetches } = await change(api, "mcp/servers/plan", { saved: full, sha256 });
  return { ...before, full, sha256, id, word, runs, asks: keys, fetches: fetches === true || before.fetches === true };
};

export const manyActs = { manyAll: (_, __, api) => { const { add } = api.state; draw(api, { marks: { ...add.marks, ...tickAll(looked(add)) } }); }, ...writes({
  manyBegin: async (_, __, api) => {
    const all = [];
    for (const one of waitingOf(api.state.mcp)) all.push(await planned(api, { full: nameOf(one), sha256: one.sha256 }));
    if (api.me) { api.draw({ view: "add-server", result: "", gone: "", add: { step: "manyStart", all, marks: {}, running: "" } }); scrollTo(0, 0); }
  },
  manyLook: async (_, form, api) => {
    const input = form.querySelector('input[type="password"]'), password = input.value, { add } = api.state, chosen = add.all.flatMap((one, at) => on(add, one, at) ? [at] : []);
    const open = chosen.map((at) => add.all[at]).find((one) => one.fetches && !add.marks[`${add.all.indexOf(one)}-fetches`]);
    if (chosen.length === 0) return api.toast("Tick at least one program first.", { stay: true });
    if (open) return api.toast(`Tick the sentence beside ${open.id} first, or leave ${open.id} out.`, { stay: true });
    input.value = "";
    try {
      for (const at of chosen) {
        const one = add.all[at];
        draw(api, { running: one.id });
        const { state, word, why, ...seen } = await change(api, "mcp/servers/look", { word: one.word, password, ...(one.fetches && { unpinned: true }) });
        if (!api.me) return;
        if (state === "tools") put(api, at, { word, seen, why: "" });
        else if (state === "unpinned") put(api, at, { word, fetches: true, why: "It was not started yet, because AMC cannot see when it changes." });
        else if (state === "sign-in") put(api, at, { word, signIn: true, why: "It wants a sign-in first." });
        // Its word is used up, so the next press needs a new one.
        else put(api, at, { ...await planned(api, one), why: `That did not work. ${why}` });
      }
    } finally { if (api.me) draw(api, { running: "" }); }
    if (api.state.add.all.some(({ seen }) => seen)) { draw(api, { step: "manyTools" }); scrollTo(0, 0); }
  },
  manyAllow: async (_, __, api) => {
    const { add } = api.state, said = [];
    for (const [at, one] of add.all.entries()) {
      if (!one.seen || one.seen.already) continue;
      const part = partOf(add, at), tools = ticksOf(part), pages = one.seen.pages && (add.marks[`${at}-pages`] ?? one.seen.pages.allowed);
      if (tools.length === 0 && !pages) { said.push(`${one.id} stays as it was, because you ticked no tool.`); continue; }
      try {
        const { tools: saved, on: starts } = await change(api, "mcp/servers/allow", { word: one.word, seen: one.seen.seen, tools, ...(one.seen.pages && { pages }) });
        said.push(`${one.id} may use ${count(saved, "tool").toLowerCase()} here.${starts ? "" : " It is still off."}`);
      } catch (error) { said.push(`${one.id} was not allowed. ${error.message}`); }
    }
    if (!api.me) return;
    history.replaceState(null, "", LIST);
    api.draw({ view: "servers", open: null, mcp: await get("mcp/servers"), add: undefined, tried: {}, gone: said.join(" "), result: "" });
    scrollTo(0, 0);
  }
}) };
