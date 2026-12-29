// Adding a tool program (also called an MCP server): the form, then the whole start with its keys and the password. The
// tools and the yes stand in serverTools.js. Studio keeps what belongs to each step under a word that is good once, so
// this page sends that word and never a start for the second time.
import { change, writes } from "../mine/common.js";
import { html } from "../look/html.js";
import { btn, seg } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { info, lede } from "./parts.js";
import { canManage } from "./review.js";
import { signInActs, signInScreen } from "./serverSignIn.js";
import { manyStart, manyTools } from "./serverMany.js";
import { toolActs, toolsScreen } from "./serverTools.js";

const LIST = "./integrations?view=servers";
const empty = { step: "form", way: "address", name: "", address: "", line: "", keys: [], scope: "user", marks: {} };
const isKeyHeader = (name) => name.toLowerCase() === "authorization";

/* ---- a start line in words, as a terminal would read it, and back. Nothing in it is ever run as a line. ---- */

/** The program and its arguments. Null when a quotation mark is not closed. */
export function wordsOf(line) {
  const words = [];
  let word = null, quote = "";
  for (let i = 0; i < line.length; i++) {
    const sign = line[i], next = line[i + 1];
    if (sign === "\\" && next !== undefined && (quote === "" ? /[\s'"\\]/.test(next) : quote === '"' && /["\\]/.test(next))) { word = (word ?? "") + next; i++; }
    else if (quote !== "") { if (sign === quote) quote = ""; else word += sign; }
    else if (sign === '"' || sign === "'") { quote = sign; word ??= ""; }
    else if (/\s/.test(sign)) { if (word !== null) words.push(word); word = null; }
    else word = (word ?? "") + sign;
  }
  if (quote !== "") return null;
  return word === null ? words : [...words, word];
}
export const lineOf = (words) => words.map((word) => /^[^\s'"\\]+$/.test(word) ? word : `'${word.replaceAll("'", String.raw`'\''`)}'`).join(" ");

/* ---- the three screens ---- */

export const field = (id, label, hint, input) => html`<div class="field-in"><label for="${id}">${label}</label>${input}${hint && html`<small id="${id}-hint">${hint}</small>`}</div>`;
const text = (id, label, hint, value, holder, max = 4096) => field(id, label, hint, html`<input id="${id}" type="text" value="${value}" placeholder="${holder}" required maxlength="${max}"
  autocomplete="off" autocapitalize="off" spellcheck="false"${hint && html` aria-describedby="${id}-hint"`}>`);
const tick = (key, on, words, off) => html`<label class="l-tick"><input type="checkbox" id="add-${key}" data-mark="${key}"${on && html` checked`}${off && html` disabled`}> <span>${words}</span></label>`;

const WAYS = [["address", "An address"], ["program", "A program on this computer"], ["text", "Paste the text from the service"]];
function pasted({ programs = [] }) {
  return html`<form class="l-add" data-act="addText">${field("add-text", "The text", "Many services show it under the name MCP. It begins with { and ends with }. Keys in it are not kept.",
    html`<textarea id="add-text" rows="8" required maxlength="200000" autocomplete="off" spellcheck="false" aria-describedby="add-text-hint"></textarea>`)}
    <button type="submit" class="btn go">Read the text</button></form>
    ${programs.length > 0 && html`<section class="block" data-result><h2>Which one?</h2><ul class="s-rows">${programs.map(({ name, why, url, command }, i) => html`<li class="s-row"><div><h3>${name}</h3>
      ${why && html`<p>${why}</p>`}</div>${(url || command) && btn("Use this one", { act: "addUse", val: i })}</li>`)}</ul></section>`}`;
}

/** Services whose address AMC knows. One of them fills in the form; nobody is called before the password. */
function ready(services, saved) {
  const open = services.filter(({ id }) => !saved.some((one) => one.id === id));
  return open.length > 0 && html`<section class="block"><h2>Ready to use</h2><ul class="s-rows">${open.map(({ id, name, what, wants }) => html`<li class="s-row"><div><h3>${name}</h3><p>${what} ${wants}</p></div>
    ${btn(`Choose ${name}`, { act: "addReady", val: id })}</li>`)}</ul>
    <p>These services belong to other companies. AMC only knows their address. What you allow here goes to them.</p></section>
    <section class="block"><h2>Something else</h2></section>`;
}

function form(add, { ready: services = [], servers }) {
  const program = add.way === "program";
  return html`<a class="l-back" href="${LIST}">${ico("back")} Tool programs</a>
    ${lede("Add a tool program.", "", "It gives your AIs more tools. You see each tool before you allow it.")}
    ${!add.filled && ready(services, servers)}
    ${seg("addWay", add.way, WAYS, "How do you add it?")}
    ${add.note && html`<p class="l-result" data-result>${add.note}</p>`}
    ${add.way === "text" ? pasted(add) : html`<form class="l-add" data-act="addPlan">
      ${text("add-name", "Name", "Short, in letters and digits. Your AIs see it too.", add.name, "notes", 200)}
      ${program ? text("add-line", "What starts it", "The line from the service. AMC reads it as one program with its arguments, and no other sign in it does anything.", add.line, "node /home/anna/notes.js")
        : text("add-address", "Address", "The service shows it, often with mcp at the end.", add.address, "https://mcp.example.com/mcp")}
      ${add.askKey && program && tick("noKey", add.marks.noKey, "There is no key in it.")}
      <fieldset><legend>Keys</legend><p>${add.keys.length === 0 ? "None. Many services want one, or a sign-in." : "Write only the name here. You write the key itself in the next step."}</p>
        ${add.keys.map((name, i) => html`<div class="l-key">${text(`add-key-${i}`, "Name of the key", "", name, program ? "NOTES_TOKEN" : "Authorization", 128)}${btn("Take it out", { act: "addNoKey", val: i, quiet: true })}</div>`)}
        ${btn("Add a key", { act: "addKey", icon: "plus" })}</fieldset>
      <fieldset><legend>Who may use it?</legend>${seg("addScope", add.scope, [["user", "Only for me"], ["project", "For this folder"]], "Who may use it?")}
        <p>${add.scope === "user" ? "It is there in every folder that you work in, after one yes in each." : "It belongs to this folder. Others who get the folder see its settings, never your keys."}</p></fieldset>
      <button type="submit" class="btn go">Go on</button></form>`}`;
}

function key(add, { name, saved, ref }, i) {
  if (saved && !add.marks[`again${i}`]) return html`<li class="s-row"><div><h3>${name}</h3><p>${ref ? html`Gets the saved key <code>${ref}</code>. Something else may use it too.` : "Saved. AMC gives it to this program alone."}</p></div>${!add.saved && btn("Write it again", { act: "addAgain", val: i })}</li>`;
  return html`<li class="s-row wide"><form class="l-add" data-act="addSaveKey" data-val="${i}">${field(`add-value-${i}`, `The key for ${name}`, `AMC keeps it in its key store${ref ? ` as ${ref}, where something else may use it too` : ""}. It is not shown again.`,
    html`<input id="add-value-${i}" type="password" required maxlength="16384" autocomplete="off" aria-describedby="add-value-${i}-hint">`)}
    ${add.runs.address && isKeyHeader(name) && tick(`bearer${i}`, add.marks[`bearer${i}`] ?? true, "The service wants the word Bearer before the key.")}
    <button type="submit" class="btn">Save the key</button></form></li>`;
}

function start(add) {
  const { runs } = add, ready = add.asks.every(({ saved }) => saved);
  return html`<a class="l-back" href="${add.saved ? `${LIST}&name=${encodeURIComponent(add.full)}` : LIST}">${ico("back")} ${add.saved ? add.id : "Tool programs"}</a>
    ${lede(runs.address ? "Check the address." : "Check what starts.", "", runs.address ? `AMC calls it once and asks ${add.id} for its tools.` : `AMC starts ${add.id} once and asks for its tools.`)}
    ${add.why && html`<p class="l-result" data-result>${add.why}</p>`}
    ${add.running && html`<p role="status">One moment. This can take half a minute.</p>`}
    ${add.notes.map((note) => html`<p>${note}</p>`)}
    ${runs.address ? info([["Address", runs.address]]) : html`${info([["Program", runs.program], ...runs.args.map((one, i) => [`Argument ${i + 1}`, one === "" ? "(empty)" : one])])}
      <p>It runs with your own rights on this computer, outside the fence that AMC puts around its own commands. Only start a program that you trust.</p>`}
    ${add.asks.length > 0 && html`<section class="block"><h2>Keys</h2><ul class="s-rows">${add.asks.map((one, i) => key(add, one, i))}</ul></section>`}
    <form class="block l-add" data-act="addLook">
      ${add.unpinned && tick("unpinned", add.marks.unpinned, `${add.id} fetches its program again at each start, or picks it then, so AMC cannot tell you when it changes. Use it all the same.`)}
      ${field("add-word", "Your password", ready ? "" : "Save its keys first.", html`<input id="add-word" type="password" autocomplete="current-password" required maxlength="1024"${!ready && html` disabled`}>`)}
      <div class="actions"><button type="submit" class="btn go"${(!ready || add.running) && html` disabled`}>Look at its tools</button>${!add.saved && btn("Change it", { act: "addBack" })}</div></form>`;
}

const steps = { form, start, sign: signInScreen, tools: toolsScreen, manyStart, manyTools };
export function addServer(s) {
  if (!canManage(s)) return html`${lede("Add a tool program.", "", "Open AMC on the computer where it runs, as its owner. Tool programs start there.")}${btn("Go to Connections", { to: "./integrations", go: true })}`;
  const add = s.add ?? empty;
  return steps[add.step](add, s.mcp);
}

/** Ticks and lists live in the state, because a redraw would forget them. Written words stay by themselves. */
export function keepMarks(main, api) {
  const listen = ({ target }) => {
    const { mark } = target.dataset ?? {}, add = api.state.add ?? empty;
    if (mark) api.draw({ add: { ...add, marks: { ...add.marks, [mark]: target.type === "checkbox" ? target.checked : target.value } } });
  };
  main.addEventListener("change", listen);
  const leave = signing.waitHere(api);
  return () => { main.removeEventListener("change", listen); leave(); };
}

/* ---- the steps ---- */

const written = (id, before) => document.getElementById(id)?.value ?? before;
/** What stands in the form now. */
const typed = ({ state }) => {
  const add = state.add ?? empty;
  return { ...add, name: written("add-name", add.name), address: written("add-address", add.address), line: written("add-line", add.line), keys: add.keys.map((name, i) => written(`add-key-${i}`, name)) };
};
const draw = (api, more) => api.draw({ add: { ...api.state.add ?? empty, ...more } });
/** The next screen begins at its top. */
const turn = (api, more) => { draw(api, more); scrollTo(0, 0); };
const again = (api, more) => api.draw({ add: { ...typed(api), note: "", ...more } });

const signing = signInActs(turn, fresh);
/** AMC reads what is written, starts nothing, and gives back the whole start with a word for the next step. */
async function plan(api, body, more = {}) {
  const { word, notes, name, id, saved, runs, keys, fetches } = await change(api, "mcp/servers/plan", body);
  turn(api, { step: "start", body, word, notes, full: name, id, saved, runs, asks: keys, unpinned: fetches === true, why: "", running: false, note: "", ...more });
}
/** A look that ended needs a new word. What was written stays. */
const OVER = ["MCP_LOOK_ENDED", "MCP_TOOLS_CHANGED"];
async function fresh(api, run) {
  try { await run(); } catch (error) {
    if (api.me && OVER.includes(error.code)) await plan(api, api.state.add.body).catch(() => draw(api, { step: "form", running: false }));
    throw error;
  }
}

/** A saved program once more, from its own page: look at its tools, or sign in to its service. */
export async function lookAgain(api, { sha256 }, name, signIn = false) {
  api.set({ view: "add-server", add: empty, result: "", gone: "" });
  try {
    await plan(api, { saved: name, sha256 }, signIn ? { step: "sign", sign: { state: "start" } } : {});
    if (signIn) await signing.begin(api);
  } catch (error) { api.draw({ view: "servers", add: undefined }); throw error; }
}

const fromText = ({ name, url, command, args }) => ({ ...empty, filled: true, name, ...(url ? { way: "address", address: url } : { way: "program", line: lineOf([command, ...args]) }) });
const use = (api, one) => api.draw({ add: { ...fromText(one), keys: one.keys, note: `AMC filled in the form. Check it, then go on.${one.why ? ` ${one.why}` : ""}` } });

export const addActs = {
  addWay: (way, _, api) => again(api, { way, askKey: false, programs: [] }),
  addScope: (scope, _, api) => again(api, { scope }),
  addKey: (_, __, api) => { const { keys, way } = typed(api); again(api, { keys: [...keys, way === "address" && keys.length === 0 ? "Authorization" : ""] }); },
  addNoKey: (at, _, api) => again(api, { keys: typed(api).keys.filter((__, i) => i !== Number(at)) }),
  addAgain: (at, _, api) => draw(api, { marks: { ...api.state.add.marks, [`again${at}`]: true } }),
  addBack: (_, __, api) => turn(api, { step: "form", why: "" }),
  addUse: (at, _, api) => use(api, api.state.add.programs[at]),
  ...toolActs(fresh), ...signing.acts,
  ...writes({
    addReady: async (id, _, api) => {
      const { url, keys, page, wants } = api.state.mcp.ready.find((one) => one.id === id);
      api.set({ add: { ...fromText({ name: id, url }), keys } });
      await plan(api, { name: id, scope: "user", keys, url }, { marks: {}, notes: [`The address stands on ${page}`, wants] });
    },
    addText: async (_, box, api) => {
      const area = box.querySelector("textarea"), { programs } = await change(api, "mcp/servers/text", { text: area.value });
      area.value = "";
      if (programs.length === 1 && (programs[0].url || programs[0].command)) use(api, programs[0]);
      else draw(api, { programs });
    },
    addPlan: async (_, __, api) => {
      const add = typed(api), { name, scope, keys, way } = add, words = way === "program" ? wordsOf(add.line) : [];
      api.set({ add });
      if (words === null) return api.toast("A quotation mark in the line is not closed. Close it, then go on.", { stay: true });
      const [command = "", ...args] = words;
      try {
        await plan(api, { name, scope, keys: keys.map((one) => one.trim()), ...(way === "program" ? { command, args, ...(add.askKey && add.marks.noKey && { notAKey: true }) } : { url: add.address.trim() }) }, { marks: { noKey: add.marks.noKey } });
      } catch (error) {
        if (error.code === "MCP_KEY_HERE" && api.me) draw(api, { askKey: true });
        throw error;
      }
    },
    addSaveKey: async (at, box, api) => fresh(api, async () => {
      const input = box.querySelector('input[type="password"]'), value = input.value, add = api.state.add, { name } = add.asks[at];
      const bearer = Boolean(add.runs.address) && isKeyHeader(name) && (add.marks[`bearer${at}`] ?? true);
      input.value = "";
      await change(api, "mcp/servers/key", { word: add.word, name, value, ...(bearer && { bearer }) });
      draw(api, { asks: add.asks.map((one) => one.name === name ? { ...one, saved: true } : one), marks: { ...add.marks, [`again${at}`]: false } });
      api.say(`${name} is saved.`);
    }),
    addLook: async (_, box, api) => fresh(api, async () => {
      const input = box.querySelector('input[type="password"]'), password = input.value, { add } = api.state;
      if (add.unpinned && !add.marks.unpinned) return api.toast("Tick the sentence above your password first, or go back without saving.", { stay: true });
      input.value = "";
      draw(api, { running: true, why: "" });
      try {
        const { state, word, why, ...seen } = await change(api, "mcp/servers/look", { word: add.word, password, ...(add.unpinned && { unpinned: true }) });
        if (state === "tools") turn(api, { step: "tools", word, seen, marks: {} });
        else if (state === "unpinned") draw(api, { word, unpinned: true, why: "It was not started yet. Read the sentence above your password, then write the password again." });
        else if (state === "sign-in") turn(api, { step: "sign", word, sign: { state: "start" } });
        // The word is used up, so the next press needs a new one.
        else await plan(api, add.body, { unpinned: add.unpinned, why: `That did not work. ${why}` });
      } finally { if (api.state.add?.running) draw(api, { running: false }); }
    })
  })
};
