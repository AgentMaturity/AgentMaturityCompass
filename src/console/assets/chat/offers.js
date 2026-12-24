// What a tool program offers beside its tools: prepared requests and pages. A person takes one into the message, and it goes
// along like a file, with AMC's marks around it. A program is asked only after a press on its name.
import { change, problem } from "../mine/common.js";
import { html } from "../look/html.js";
import { btn, line } from "../look/kit.js";
import { field, keepDraft, write } from "./bar.js";
import { nameOfServer, programsOf, readServers } from "./servers.js";

/** The programs of this chat, as lines for "Add to your message". They stay at this computer, as their owner. */
const programs = ({ state }) => {
  const { names, out } = programsOf(state, state.chat?.task), here = new Set((state.served ?? []).map(({ id }) => id));
  return names.filter((id) => !out.includes(id) && here.has(id));
};
const lines = (ids) => ids.map((id) => line("connections", nameOfServer(id), { act: "offers", val: id, text: "Its prepared requests and pages" }));
export const offerLines = (api) => lines(programs(api));
/** The same after an @, for the programs whose pages the AI may read (atFile.js). */
export const pageLines = (api) => lines(programs(api).filter((id) => api.state.served.find((one) => one.id === id).pages));

let open = null; // { id, sha256, requests, pages } of the box
const box = (api, title, content) => api.show(html`<h2 class="menu-head" tabindex="-1">${title}</h2>${content}`, { label: title, look: "menu c-pop" });

async function offers(id, _, api) {
  const name = nameOfServer(id), title = `From ${name}`;
  open = null;
  box(api, title, html`<p class="c-group" role="status">AMC asks ${name} what it offers.</p>`);
  let asked;
  try {
    const sha256 = (await readServers(api.me))?.find((one) => one.id === id)?.sha256;
    asked = { id, sha256, ...await change(api, `mcp/servers/${encodeURIComponent(id)}/offers`, { sha256 }) };
  } catch (error) {
    if (error?.status === 401) throw error;
    return document.querySelector("dialog[open] .menu-head")?.textContent === title && box(api, title, html`<p class="c-group" role="alert">${problem(error)}</p>`);
  }
  // The person closed the box, or went to another one, while the program was answering.
  if (document.querySelector("dialog[open] .menu-head")?.textContent !== title) return undefined;
  open = asked;
  const { requests, pages, closed } = open;
  return box(api, title, html`
    ${requests.length > 0 && html`<h3 class="c-group">Prepared requests</h3>${requests.map((one, i) => line("memory", one.name, { act: "offerTake", val: `requests.${i}`, text: one.words }))}`}
    ${pages.length > 0 && html`<h3 class="c-group">Pages</h3>${pages.map((one, i) => line("file", one.name, { act: "offerTake", val: `pages.${i}`, text: one.uri }))}`}
    ${requests.length + pages.length === 0 && html`<p class="c-group">${name} offers no prepared requests${closed ? "" : " and no pages"}.</p>`}
    ${closed && html`<p class="c-group">Its pages stay out, because you did not allow them.</p>${btn("Look at its tools", { to: `./integrations?view=servers&name=${encodeURIComponent(id)}` })}`}`);
}

async function offerTake(at, _, api) {
  const [kind, i] = at.split("."), one = open?.[kind]?.[Number(i)];
  if (!one) return undefined;
  if (kind === "pages") return take(api, { page: one.uri }, one.name);
  if (one.places.length === 0) return take(api, { request: one.name, given: {} }, one.name);
  return box(api, one.name, html`<form class="c-name" data-act="offerFill" data-val="${i}">${one.places.map(({ name, words, required }, at) => html`
    <label for="c-place${at}">${words || name}${!required && " (you can leave this empty)"}</label>
    <input id="c-place${at}" maxlength="4000" autocomplete="off"${required && html` required`}>`)}
    ${btn("Add it to my message", { act: "offerFill", val: i })}</form>`);
}
function offerFill(i, _, api) {
  const one = open?.requests[Number(i)], fields = one?.places.map((__, at) => document.getElementById(`c-place${at}`)) ?? [];
  if (!one || !fields.every((input) => input.reportValidity())) return undefined;
  const given = one.places.flatMap(({ name }, at) => (fields[at].value.trim() ? [[name, fields[at].value.trim()]] : []));
  return take(api, { request: one.name, given: Object.fromEntries(given) }, one.name);
}

async function take(api, what, name) {
  const { id, sha256 } = open, server = nameOfServer(id), chat = api.state.open;
  api.shut();
  let text;
  try {
    ({ text } = await change(api, `mcp/servers/${encodeURIComponent(id)}/take`, { sha256, ...what }));
  } catch (error) {
    if (error?.status === 401) throw error;
    return api.toast(problem(error), { stay: true });
  }
  if (chat !== api.state.open) return undefined;
  const bytes = new TextEncoder().encode(text).byteLength, most = api.state.can.limits.maxPromptBytes;
  if (bytes > most - 1000) return api.toast(`“${name}” has ${Math.ceil(bytes / 1024)} KB. A message takes up to ${Math.floor(most / 1024)} KB.`, { stay: true });
  const typed = field()?.value ?? "", rest = typed.replace(/^\/\S*$/, "").replace(/(^|\s)@$/, "$1");
  const words = what.request && !rest.trim() ? `Do what the prepared request ${name} of ${server} asks.` : rest;
  api.draw({ files: [...api.state.files, { name: `${name} (${server})`.replace(/[\x00-\x1f\x7f/\\]/g, " ").slice(0, 200), bytes, text }] });
  if (words !== typed) { write(words); keepDraft(chat, words); }
  api.say(`${name} of ${server} goes along with your message.`);
  field()?.focus();
  return undefined;
}

export const acts = { offers, offerTake, offerFill };
