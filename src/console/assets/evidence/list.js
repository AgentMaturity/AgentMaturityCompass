// The page Evidence: the drawer of case files, the records of today, and how strong a record is.
import { apiDownload, apiGet, withBase } from "../api.js";
import { bookmark } from "../look/boxes.js";
import { fill, html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, cmd, seg } from "../look/kit.js";
import { seal } from "../look/parts/seal.js";
import { sign } from "../look/parts/signs.js";
import { STRENGTHS, mark, strengthName } from "../look/parts/strength.js";
import { group, lede } from "../look/parts/facts.js";
import { askAgents, askAll, askFiles, askNames, askRecords, checkChain, merge, nextStep, today } from "./ask.js";
import { drawer } from "./folders.js";
import { GROUPS, moreActs, openGroup } from "./more.js";
import { maySave, summaryActs } from "./summary.js";
import { KINDS, bare, chainWords, clock, count, day, exactClock, found, important, midnight } from "./words.js";

const POLL = 30_000;
const recordLink = (id) => `./evidence?record=${encodeURIComponent(id)}`;

/* ---- what stands on the page ---- */

const top = ({ firstAt, records, owner, operator, agent, roles }) => {
  const words = firstAt !== null ? lede("AMC wrote down what it saw.", "What do you want to show?", "A case file puts the results for one reader in one sealed file.")
    : lede(records.length ? "AMC wrote down what you did." : "Nothing is recorded yet.", "The example makes your first record of an agent.",
      "It takes about three minutes. The data is made up, and no AI runs.");
  const example = firstAt === null && operator;
  return html`<div class="e-top">${words}<div class="actions">
    ${example && btn("Go on with the example", { to: "./a4?try=1", go: true })}
    ${owner ? btn("Make a case file", { to: agent ? `./auditBinder?agent=${encodeURIComponent(agent)}` : "./auditBinder", go: !example, icon: "plus" }) : html`<p class="soft">An owner can make a case file.</p>`}
    ${maySave(roles) && firstAt !== null && btn("Save a summary", { act: "summary" })}
    <a class="btn" href="./assets/desktop-check.html">Check a file</a></div></div>`;
};

const row = (record) => html`<li><a class="e-row" href="${recordLink(record.id)}"><time datetime="${new Date(record.at).toJSON()}"><span class="simple-only">${clock(record.at)}</span><span
  class="pro">${exactClock(record.at)}</span></time><span class="e-mark">${mark(record.strength, 30)}</span><strong>${bare(record.sentence)}</strong>
  <span class="e-how">${record.agentName && html`<span>${record.agentName}</span>`}<span>${strengthName(record.strength)}</span></span>
  <code class="pro e-print">${record.fingerprint.slice(0, 16)}</code>${sign("open")}</a></li>`;

const rows = (list, now) => list.map((record, at) => {
  const first = midnight(record.at) !== midnight(at ? list[at - 1].at : now);
  return html`${first && html`<li class="e-day">${day(record.at, now)}</li>`}${row(record)}`;
});

/** Without a filter the page starts with what matters most, when there is something of that kind. */
const front = (state) => (state.all || state.kind || state.q || state.agent ? [] : important(state.records));

/** Records from before today stand in the list: somebody went further back, or midnight has passed since. */
const goesBack = (state) => state.older || state.records.some(({ at }) => at < midnight(Date.now()));

function heading(state) {
  if (state.agent) return `What AMC recorded about ${nameOf(state, state.agent)}`;
  if (front(state).length) return state.next?.cursor ? `The most important of the newest ${count(state.records.length, "record")}` : `The most important records${goesBack(state) ? "" : " of today"}`;
  return goesBack(state) ? "What AMC recorded" : "What AMC recorded today";
}

const nameOf = ({ names, records }, id) => names[id] ?? records.find((record) => record.agentId === id)?.agentName ?? id;

function nothing(state) {
  const filtered = state.kind || state.q;
  if (state.older || state.next?.cursor) return html`<p class="e-none">${state.next ? `AMC looked back to ${midnight(state.lookedTo) === midnight(Date.now()) ? clock(state.lookedTo) : day(state.lookedTo)}. No record fits so far.` : "No record fits."}</p>`;
  return filtered ? html`<p class="e-none">No record from today fits. ${btn("Show all of today", { act: "clear", quiet: true })}</p>`
    : html`<p class="e-none">Nothing was recorded today.</p>`;
}

function goOn(state) {
  if (front(state).length) return btn(goesBack(state) ? "All of these records" : "All records of today", { act: "all" });
  if (!state.next) return state.older && state.records.length > 0 && html`<p class="soft">These are all of them.</p>`;
  return btn(state.next.since === undefined ? (state.records.length ? "Show older records" : state.older ? "Look further back" : "Look at the days before") : goesBack(state) ? "Show more" : "Show more of today", { act: "older" });
}

const chainPart = ({ chain, total, checking }) => {
  const { state, title, lines, first } = chainWords(chain, total);
  const label = { whole: "Whole seal", broken: "Broken seal", grey: "Grey seal" }[state];
  return html`<div class="e-chain">${seal({ size: 64, state, label })}<div><strong>${title}</strong>${lines.map((line) => html`<p>${line}</p>`)}
    ${first && html`<a class="link" href="${recordLink(first)}">Open the first record that does not fit</a>`}
    ${chain?.keyPinned === false && html`<p class="pro">Nobody confirmed the key for these records on this computer. <a class="link" href="./folders#key">Confirm it</a></p>`}
    ${checking ? html`<p class="soft">AMC checks all records now. That can take some minutes.</p>` : btn(chain ? "Check again" : "Check now", { act: "check", quiet: true })}</div></div>`;
};

export const listPart = (state, now = Date.now()) => {
  if (state.failed) return html`<p class="e-none" role="alert">AMC could not load these records. ${btn("Try again", { act: "retry" })}</p>`;
  const shown = front(state).length ? front(state) : state.records;
  return html`${state.stale && html`<p class="e-stale">This is from ${clock(state.stale)}.</p>`}
    ${shown.length ? html`<ol class="e-list">${rows(shown, now)}</ol>` : nothing(state)}<div class="e-on">${goOn(state)}</div>
    ${state.elsewhere && html`<p class="soft">This list does not show all chats. Some lie in another store.</p>`}${chainPart(state)}`;
};

const tools = ({ q, kind }) => html`<label class="e-find">${ico("search", 20)}<span class="sr">Search the records</span><input id="e-q" type="search" maxlength="200"
  value="${q}" placeholder="A name, a time or a word" autocomplete="off"></label><div id="e-kinds">${kinds(kind)}</div>`;
const kinds = (kind) => seg("kind", kind, KINDS, "Show");

const scale = () => html`<aside class="e-scale"><h2>How strong is a record?</h2><p class="soft">The more ink in the mark, the stronger the evidence.</p><ul>${
  Object.entries(STRENGTHS).filter(([kind]) => kind !== "none").map(([kind, [name, text]]) =>
    html`<li>${mark(kind, 34)}<span><strong>${name}</strong><span>${text}</span></span></li>`)}</ul></aside>`;

const agentOptions = (state) => state.agents.map((id) => html`<option value="${id}"${id === state.look && html` selected`}>${
  nameOf(state, id) === id ? id : `${nameOf(state, id)} (${id})`}</option>`);

const closer = (state) => html`<section class="pro e-closer"><h2>Look closer at one agent</h2>
  <div class="e-pick"><label class="labelled"><span>Agent</span><select id="e-agent">${agentOptions(state)}</select></label>
    ${btn("Save its records as CSV", { act: "csv" })}${btn("Save its records as JSON", { act: "json" })}</div>
  <div id="e-commands">${commands(state)}</div>
  <div class="e-groups">${GROUPS.map(({ id, title }) => group(`g-${id}`, title, html`<p class="soft">One moment.</p>`))}</div>
  <p><a class="link" href="./transparency">The signed list of seals</a></p></section>`;
const commands = ({ look, owner }) => html`<p class="e-ways"><a class="link" href="${withBase("/trace-reviews")}">Records you were asked to judge</a>
  ${owner && html`<a class="link" href="${withBase(`/trace-investigation?agent=${encodeURIComponent(look)}`)}">Search the traces of this agent</a>`}</p>
  ${cmd(`amc evidence export --format pdf --agent ${look} --out ${look}.pdf`, "The same as PDF, in the terminal.")}
  ${cmd("amc verify", "Checks the whole chain.")}`;

export const render = (state) => html`${top(state)}<div id="e-files">${drawer(state)}</div>
  <section class="e-book"><div>${state.agent && html`<p class="e-only">Only records of ${nameOf(state, state.agent)}. <a class="link" href="./evidence">Show all agents</a></p>`}
    <h2 id="e-head">${heading(state)}</h2><div class="e-tools">${tools(state)}</div><p class="e-hint">AMC searches names and actions, not the texts.</p>
    <div id="e-list">${listPart(state)}</div></div>${scale()}</section>${closer(state)}`;

/* ---- what it asks for ---- */

/** An answer of the server as a part of the state. */
const taken = (asked, answer) => ({ next: nextStep(asked, answer), lookedTo: answer.searchedTo, total: answer.total, chain: answer.chain,
  firstAt: answer.firstAgentRecordAt, elsewhere: answer.elsewhere, at: Date.now(), stale: null });

/** since: what agents did from this time on, also before midnight. Home leads here with it, and a card beside a chat with `which`, the kind of records. */
export const load = (agent, since, which) => async ({ me }) => {
  const kind = KINDS.some(([one]) => one && one === which) ? which : since > 0 ? "action" : "", longer = kind !== "" && since < midnight(Date.now());
  const asked = { ...today({ agent, kind }), ...(longer && { since }) };
  const answer = await (kind ? askAll : askRecords)(asked);
  const roles = me.roles ?? [];
  return { agent, kind, q: "", all: longer, older: longer, records: answer.records, names: {}, agents: [agent || "default"], look: agent || "default",
    owner: roles.includes("OWNER"), operator: roles.includes("OWNER") || roles.includes("OPERATOR"), roles, ...taken(asked, answer) };
};

/** Draws one part anew. What had the focus there gets it back. */
function repaint(id, content) {
  const part = document.getElementById(id);
  if (!part) return;
  const back = part.contains(document.activeElement) ? bookmark(document.activeElement) : undefined;
  fill(part, content);
  back?.()?.focus({ preventScroll: true });
}
function drawList({ state }) {
  repaint("e-head", html`${heading(state)}`);
  repaint("e-list", listPart(state));
}

/** Asks again from the newest record on, with the filters of now. A slower answer to an older question is dropped. */
async function search(api, patch) {
  api.set({ ...patch, all: true, older: false });
  const { agent, kind, q } = api.state;
  repaint("e-kinds", kinds(kind));
  const asked = today({ agent, kind, q });
  const still = () => api.state.kind === kind && api.state.q === q;
  let answer;
  try {
    answer = await askAll(asked);
  } catch (error) {
    // The old list does not belong to the new question, so it goes.
    if (still()) { api.set({ records: [], next: null, failed: true }); drawList(api); }
    throw error;
  }
  if (!still()) return;
  api.set({ records: answer.records, failed: false, ...taken(asked, answer) });
  drawList(api);
  api.say(found(answer.records.length, Boolean(answer.nextCursor)));
}

/** New records come in at the top by themselves, while the window is open. The rest of the list stays as it is. */
async function refresh(api) {
  const { agent, kind, q } = api.state;
  try {
    const asked = today({ agent, kind, q }), newest = await askRecords(asked), held = api.state.records;
    // After a long pause the newest part may not reach down to the old list. A list with a hole would not be true.
    const reaches = !newest.nextCursor || newest.searchedTo <= (held[0]?.at ?? api.state.at) || newest.records.some(({ id }) => held.some((record) => record.id === id));
    const answer = reaches || !(kind || q) ? newest : await askAll(asked);
    const { state } = api;
    if (state.kind !== kind || state.q !== q) return;
    if (!reaches || state.failed) api.set({ next: nextStep(asked, answer), older: false });
    const records = reaches ? merge(state.records, answer.records) : answer.records;
    // Who reads the whole list keeps it, also when the first important record of the day comes in.
    const all = state.all || (state.records.length > 0 && !front(state).length);
    const same = !state.failed && JSON.stringify([records, answer.chain, state.stale]) === JSON.stringify([state.records, state.chain, null]) && answer.total === state.total;
    api.set({ records, all, failed: false, chain: answer.chain, total: answer.total, firstAt: answer.firstAgentRecordAt, at: Date.now(), stale: null });
    // At midnight the same records are no longer those of today.
    if (!same || document.getElementById("e-head")?.textContent !== heading(api.state)) drawList(api);
  } catch {
    // The frame says what is wrong. The page only says how old its list is.
    if (api.state.stale) return;
    api.set({ stale: api.state.at });
    drawList(api);
  }
}

/** The folders first, then the names on them, then the names in the list of agents. */
async function loadFiles(api) {
  try {
    const { list, damaged } = await askFiles();
    api.set({ files: list, damaged });
    repaint("e-files", drawer(api.state));
    await loadAgents(api, list.slice(0, 4));
  } catch {
    if (!Array.isArray(api.state.files)) api.set({ files: "failed" });
  }
  repaint("e-files", drawer(api.state));
}

async function loadAgents(api, files) {
  const { ids, named } = await askAgents();
  api.set({ agents: [...new Set([...api.state.agents, ...ids])] });
  api.set({ names: { ...api.state.names, ...await askNames(files.filter(({ scopeType }) => scopeType === "AGENT").map(({ scopeId }) => scopeId), named) } });
  const pick = document.getElementById("e-agent");
  if (pick) fill(pick, html`${agentOptions(api.state)}`);
}

function save(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const exportPath = (agent, format) => `/api/v1/evidence/export?agentId=${encodeURIComponent(agent)}&format=${format}`;
/** The server hides the reason of a failed export, and "nothing was changed" would only confuse here. */
async function saving(work) {
  try {
    return await work();
  } catch (error) {
    if (error.status !== 500) throw error;
    throw Object.assign(new Error("AMC could not make this file. Run amc verify in the workspace folder."), { status: 500 });
  }
}

export const acts = {
  ...moreActs, ...summaryActs,
  kind: (kind, _, api) => search(api, { kind }),
  retry: (_, __, api) => search(api, {}),
  all(_, __, api) {
    api.set({ all: true });
    drawList(api);
    document.querySelector(".e-list a")?.focus({ preventScroll: true });
    api.say(found(api.state.records.length, Boolean(api.state.next?.cursor)));
  },
  async clear(_, __, api) {
    const field = document.getElementById("e-q");
    field.value = "";
    field.focus({ preventScroll: true });
    await search(api, { kind: "", q: "" });
  },
  async older(_, __, api) {
    const { next, kind, q } = api.state;
    const answer = await askRecords(next);
    // Another question came in between, or the list began anew: this answer does not belong to it.
    if (api.state.next !== next || api.state.kind !== kind || api.state.q !== q) return;
    const { records } = api.state;
    api.set({ records: [...records, ...answer.records], all: true, older: api.state.older || next.since === undefined, ...taken(next, answer) });
    drawList(api);
    document.querySelectorAll(".e-list a")[records.length]?.focus({ preventScroll: true });
    api.say(answer.records.length ? `${count(answer.records.length, "more record", "more records")}.` : "No older record fits.");
  },
  async check(_, __, api) {
    api.set({ checking: true });
    drawList(api);
    try {
      api.set(await checkChain());
    } finally {
      api.set({ checking: false });
      drawList(api);
    }
    document.querySelector(".e-chain [data-act=check]")?.focus({ preventScroll: true });
    api.say(chainWords(api.state.chain, api.state.total).title);
  },
  files(_, __, api) {
    api.set({ files: undefined });
    repaint("e-files", drawer(api.state));
    return loadFiles(api);
  },
  csv: (_, __, api) => saving(async () => api.toast(`Saved ${await apiDownload(exportPath(api.state.look, "csv"))}.`)),
  json: (_, __, api) => saving(async () => {
    const name = `evidence-${api.state.look}.json`;
    save(name, (await apiGet(exportPath(api.state.look, "json"))).data, "application/json");
    api.toast(`Saved ${name}.`);
  })
};

export function mount(main, api) {
  let typing = 0;
  const stop = new AbortController();
  const on = (target, type, listener, options) => target.addEventListener(type, listener, { signal: stop.signal, ...options });
  on(main.querySelector("#e-q"), "input", ({ target }) => {
    clearTimeout(typing);
    typing = setTimeout(() => search(api, { q: target.value.trim() }).catch((error) => { if (error.status !== 401) api.toast(error.message, { stay: true }); }), 300);
  });
  on(main.querySelector("#e-agent"), "change", ({ target }) => {
    api.set({ look: target.value });
    repaint("e-commands", commands(api.state));
    for (const open of main.querySelectorAll(".e-groups details")) open.open = false;
  });
  on(main, "toggle", ({ target }) => { if (target.open && target.id.startsWith("g-")) void openGroup(target, api); }, { capture: true });
  const again = () => { if (!document.hidden) void refresh(api); };
  const timer = setInterval(again, POLL);
  on(document, "visibilitychange", () => { if (Date.now() - api.state.at > POLL) again(); });
  on(window, "pageshow", (event) => { if (event.persisted) again(); });
  if (api.state.files === undefined) void loadFiles(api);
  return () => { stop.abort(); clearInterval(timer); clearTimeout(typing); };
}
