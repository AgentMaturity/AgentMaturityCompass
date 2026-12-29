// The sheet "Which AI should answer?". It connects an AI in one or two steps and hands it to the page that opened it:
//
//   await openWays(api, { can, helpers, waiting, done })       and  acts: { ...wayActs }  in the page
//
// A key stands only in its field, never in what this file remembers. It leaves the field when AMC has answered, and the
// frame empties the box when it closes. waysView.js draws the sheet.
import { whyRefused } from "./aiRules.js";
import { PLAN, PROGRAMS, SMALL, known, offerOf } from "../../chat/ais.js";
import { keys, modelsOf, options, plan, signKept } from "../../chat/server.js";
import { bookmark } from "../boxes.js";
import { fill } from "../html.js";
import { NOTHING, USUAL, draw, keyDoes, keyWords, usualOf } from "./waysView.js";

const PLAN_WAITS = 400, LOOK_EVERY = 2000; // milliseconds
const DOTS = 18; // as many signs of a key as the drawing has room for
const AWAY = "AMC does not answer. Try again in a moment.";
/** Where a person says yes. An address from the server that leads anywhere else is not opened. */
const DOORS = { [PLAN]: "https://auth.openai.com/api/accounts/authorize", openrouter: "https://openrouter.ai/auth" };
/** How a sign-in on the page of a company can end. OpenRouter's own reasons come from the server. */
const ENDS = {
  denied: "You said no on OpenAI's page.", expired: "The time for the sign-in is over. Start again.",
  failed: "OpenAI could not confirm this account. Try again, or use another account.",
  unavailable: "OpenAI does not let this account use its plan here. An AI with a key can answer you."
};

let sheet = null; // the open sheet. `run` changes with every step, so a late answer knows that nobody waits for it any more
let drawn = {}; // what stands under the field for a key now
const isOpen = () => document.querySelector("#pop[open] .u-title") !== null;
const closed = () => { if (!isOpen()) sheet = null; };

/** Draws the sheet again. The first control of the new step gets the focus, and the voice reads what happened. */
function show(api, patch = {}, come = false) {
  sheet = { ...sheet, run: {}, bad: "", question: "", said: "", testing: "", ...patch };
  api.show(draw(sheet), { label: sheet.title, look: "ways" });
  const pop = document.getElementById("pop"), lock = pop.querySelector(".u-lock");
  if (come) pop.querySelector(".u-vault")?.classList.add("u-come");
  const next = pop.querySelector(".u-lock .btn.go") ?? pop.querySelector(".u-lock .btn");
  if (sheet.step && !pop.querySelector("[autofocus]")) next?.focus();
  const told = lock && [...lock.querySelectorAll("h2, h2 + p")].map(({ textContent }) => textContent).join(" ");
  if (told) api.say(told);
  drawn = { "u-say": String(keyWords(sheet, NOTHING)), "u-do": String(keyDoes(sheet, NOTHING)) };
  field()?.addEventListener("input", () => see());
  if (sheet.step === "local") {
    // Where the words go can be different for each AI.
    document.getElementById("u-name")?.addEventListener("change", ({ target }) => change(api, { model: target.value }));
  }
}

/** Another choice in the same step: the person stays at the control that was used. */
function change(api, patch) {
  const back = bookmark(document.activeElement);
  show(api, patch);
  back()?.focus();
}

/** Asks AMC something. `then` runs only when the person still waits for it: no other step, no closed sheet. */
async function ask(work, then, otherwise) {
  const { run } = sheet, waits = () => sheet?.run === run && (!run || isOpen());
  let answer;
  try {
    answer = await work;
  } catch (error) {
    if (error?.status === 401) throw error; // the page says it itself: you are signed out
    return waits() ? otherwise(error?.status ? sentence(error) : AWAY, error) : undefined;
  }
  return waits() ? then(answer) : undefined;
}
/** The routes write "CODE: sentence". A person gets the sentence. */
const sentence = ({ message }) => message.replace(/^[A-Z0-9_]+: /, "");

/* ---- opening ---- */

/** Who may connect, which companies there are, and whether their keys can be read. */
async function readKeys() {
  try {
    const { companies, store, reason } = await keys("status");
    return { mine: true, companies, locked: store === "locked" ? reason : "" };
  } catch (error) {
    if (error?.status !== 403) throw error;
    return { mine: false, companies: [], locked: "" };
  }
}

/**
 * Opens the sheet.
 * @param {object} api of the page
 * @param {{ can: object, waiting?: string, helpers?: object, way?: string, provider?: string, title?: string, done: (ai: object) => unknown }} wish
 *   can: what AMC offers now (`options`). waiting: words that a person wants to send. way: "key" or "chatgpt", when it is
 *   known already which one is needed. done: gets { provider, model, name, leaves, pictures } as soon as an AI can answer
 */
export async function openWays(api, { can, helpers, waiting = "", way = "", provider = "", title = "Which AI should answer?", note = "", done }) {
  const facts = api.me && !api.me.thisComputer && !api.me.roles.includes("OWNER")
    ? { mine: false, companies: [], locked: "" } : await readKeys(), late = new Promise((wake) => setTimeout(wake, PLAN_WAITS));
  const signIn = facts.mine && plan("status").then(({ state }) => state, () => null); // an AMC without it has no such row
  // What runs here stands in the list as soon as it opens, or not at all: a list that moves is pressed in the wrong place.
  const near = provider || way ? [] : programsHere(can).then(found => found.filter(({ models }) => models?.length), () => []);
  const [state, found = []] = await Promise.all([Promise.race([signIn, late]), Promise.race([near, late])]);
  // Only an owner signs an address, because it counts for everybody here. The person without an account is told what is missing.
  const may = api.me?.thisComputer ? "account" : facts.mine && api.me?.roles.includes("OWNER") ? "sign" : "";
  sheet = { ...facts, may, can, helpers, waiting, title, note, done, plan: state, found, step: "", limit: 10, days: 30 };
  document.getElementById("pop").addEventListener("close", closed);
  if (provider && way !== "place") return choose(api, provider);
  if (way && facts.mine) await open(api, way, provider); else show(api);
  if (state === undefined) void signIn.then((plan) => {
    if (!plan || sheet?.done !== done || !isOpen()) return; // an AMC without the plan, or a sheet that is closed
    if (sheet.step) sheet = { ...sheet, plan }; else change(api, { plan });
  });
}

/** One way, opened from the list. The field for an address begins with the program that the person looks at. */
function open(api, way, which = sheet.pick) {
  if (way === "local") return look(api);
  if (way === PLAN && sheet.plan === "connected") return choose(api, PLAN);
  return show(api, { step: way, way, whose: "", state: "", ...(way === "place" && which && { which }) }, Boolean(way));
}

/** An AI can answer: the sheet closes, and the page goes on with it. */
function ready(api, { provider, id = null, name = "", leaves = null, pictures = null, reads }) {
  const rule = offerOf(sheet.can, { provider });
  if (rule?.refused) return api.toast(whyRefused(rule));
  const { done } = sheet;
  api.shut();
  sheet = null;
  return done({ provider, model: id, name, leaves, pictures, ...(reads && Object.hasOwn(PROGRAMS, provider) && { reads }) });
}

/** Takes the usual AI of a company. Where there is none, or AMC cannot get the list, the person names one. */
const choose = (api, provider, said = "") => offerOf(sheet.can, { provider })?.refused ? show(api, { step: "" }) : ask(modelsOf(provider), ({ models, suggested }) => {
  const usual = models.find(({ id }) => id === suggested);
  return usual ? ready(api, { provider, ...usual }) : show(api, { step: "name", provider, models, said });
}, (words, error) => show(api, provider === PLAN ? { step: PLAN, way: PLAN, plan: "disconnected", said: words }
  // Somebody who works from another computer gets no list, and can still say which AI.
  : { step: "name", provider, models: [], said: said || (error?.status === 403 && !sheet.mine ? "" : words) }));

/* ---- a key ---- */

const field = () => document.getElementById("u-key");
/** Whose key it is: AMC knows most of them by their beginning, else the person says it. */
function whose(key) {
  const sure = sheet.companies.find(({ keyStarts }) => keyStarts && key.startsWith(keyStarts));
  return { company: sure ?? sheet.companies.find(({ id }) => id === sheet.whose), sure: Boolean(sure) };
}

/** What AMC may know about the key while it is typed: its length and its company, never the key. */
function typed() {
  const key = field().value.trim();
  return { size: key.length, ...whose(key) };
}

/** The key in the drawing, the words and the button follow while a person types. The field itself is never drawn again. */
function see(patch = {}) {
  sheet = { ...sheet, question: "", ...patch };
  const now = typed(), { size, company } = now, lock = field().closest(".u-vault");
  // Only what says something new is drawn again: a screen reader reads the words under the field each time.
  for (const [id, words] of [["u-say", keyWords(sheet, now)], ["u-do", keyDoes(sheet, now)]]) {
    if (drawn[id] === String(words)) continue;
    fill(document.getElementById(id), words);
    drawn[id] = String(words);
  }
  lock.classList.toggle("on", size > 0);
  lock.classList.toggle("no", size === 0 && sheet.bad !== "");
  lock.style.setProperty("--n", Math.min(size, DOTS));
  lock.querySelector(".u-head strong").textContent = company?.name ?? "Your key";
  lock.querySelector(".u-row dd").textContent = `Go to ${company?.name ?? "that company"}`;
}

async function lockIn(replace, _, api) {
  if (sheet?.testing || !field()) return;
  const input = field(), key = input.value.trim(), { company } = whose(key);
  if (document.querySelector("#u-do .btn.go").disabled) return field().focus();
  input.readOnly = true;
  see({ testing: company.name });
  return ask(keys("save", { provider: company.id, key, ...(replace === "replace" && { confirmed: true }) }), ({ test, reason }) => {
    input.value = "";
    // The same answer comes for a company without a test, and for one that AMC did not reach.
    if (test === "accepted" || !company.canList) return choose(api, company.id, test === "accepted" ? "" : reason);
    return show(api, { step: "untested", provider: company.id, said: reason });
  }, (words, error) => {
    input.readOnly = false;
    see({ testing: "" });
    if (!error?.status) return api.toast(`${words} Your key is still in the field.`, { stay: true });
    if (error.code === "A4_KEY_REPLACE") { see({ question: words }); return document.querySelector("#u-do .btn.go").focus(); }
    input.value = "";
    if (error.status === 423) return show(api, { locked: words });
    see({ bad: words, whose: "" });
    return field().focus();
  });
}

const testAgain = (provider, _, api) => ask(keys("test", { provider }), ({ test, reason }) => {
  if (test === "accepted") return choose(api, provider);
  return show(api, test === "refused" ? { step: "key", bad: reason } : { step: "untested", provider, said: reason });
}, (words) => show(api, { step: "untested", provider, said: words }));

/* ---- an AI on this computer ---- */

/** Asks AMC once what runs on this computer. The small AI of the Mac app needs no asking. */
function programsHere(can) {
  const own = can.providers.find(p => p.id === SMALL && !p.refused)?.models ?? [];
  const small = own.slice(0, 1).map(({ id }) =>
    ({ id: SMALL, name: "Small AI", models: [{ id, name: "Small AI", leaves: false, pictures: false }], suggested: id }));
  const offered = Object.entries(PROGRAMS).filter(([id]) => can.providers.some(p => p.id === id && !p.refused));
  const asked = offered.length ? keys("programs").then(({ programs }) => programs, () => []) : Promise.resolve([]);
  return asked.then((here) => [...small, ...offered.map(([id, name]) => ({ id, name, models: null, ...here.find(({ provider }) => provider === id) }))]
    .sort((one, two) => rank(one) - rank(two)));
}

/** The first one found stands in the middle, or the one whose address the person has just typed. */
function look(api, wanted = "") {
  return ask(programsHere(sheet.can), (programs) => {
    const first = programs.find(({ id }) => id === wanted) ?? programs[0], [second, ...rest] = programs.filter((one) => one !== first);
    return show(api, { step: "local", way: "local", programs: [second, first, ...rest].filter(Boolean), ...picked(first) }, true);
  }, (words) => api.toast(words, { stay: true }));
}
/** What can answer now, then what runs without an AI, then the rest. */
const rank = ({ models }) => (models?.length ? 0 : models ? 1 : 2);
const picked = (program) => (program?.models ? { pick: program.id, model: program.suggested ?? program.models[0]?.id }
  : { pick: "", model: "" });

/** The person uses this program from now on, so AMC may ask it what this AI can do. Without an answer the AI stays as the list named it. */
function use(api, provider, ai) {
  const go = (one = ai) => ready(api, { provider, ...one });
  return Object.hasOwn(PROGRAMS, provider) ? ask(modelsOf(provider), ({ models }) => go(models.find(({ id }) => id === ai.id)), () => go()) : go();
}

function useLocal(_, __, api) {
  const { pick: provider, model, programs } = sheet;
  return use(api, provider, programs.find(({ id }) => id === provider).models.find(({ id }) => id === model));
}

/** The usual AI of a program that the list named: one press, and the words that wait go out. */
function useFound(provider, _, api) {
  return use(api, provider, usualOf(sheet.found.find(({ id }) => id === provider)));
}

/* ---- one of these programs at another address ---- */

/** As people copy it from their program: without http://, with "localhost", with /v1 at the end. */
const written = (typed) => typed.trim().replace(/^(?![a-z]+:\/\/)/i, "http://").replace(/^http:\/\/localhost(?=[:/]|$)/i, "http://127.0.0.1")
  .replace(/\/+$/, "").replace(/\/v1$/, "");
const isHere = ({ protocol, hostname }) => protocol === "http:" && /^(?:127(?:\.\d{1,3}){3}|\[::1\])$/.test(hostname);

/** Signs where AMC asks this program (an empty address: at the usual place again), then looks there. */
const askThere = (api, provider, address) => ask(signKept("ai.addresses", ({ [provider]: _, ...others }) => (address ? { ...others, [provider]: address } : others))
  .then(options), (can) => { sheet = { ...sheet, can }; return look(api, provider); }, (words) => show(api, { step: "place", which: provider, typed: address, said: words }));

function usePlace(_, __, api) {
  const box = document.getElementById("u-at"), which = document.getElementById("u-which").value, typed = box.value.trim(), address = written(typed);
  if (!box.reportValidity()) return undefined;
  const no = (said, far = false) => show(api, { step: "place", which, typed, said, far });
  if (!URL.canParse(address) || /\s/.test(address)) return no("This is not a whole address. Write it like http://127.0.0.1:1234.");
  if (!isHere(new URL(address))) return no("This address is on another computer, so your words would leave this one. AMC asks such a server only over https:// and with a key of its own.", true);
  // AMC looks at the usual address anyway, so there is something to sign only when another one counts now.
  const usual = new URL(address).host === USUAL[which];
  return usual && !offerOf(sheet.can, { provider: which })?.address ? look(api, which) : askThere(api, which, usual ? "" : address);
}

/* ---- a yes on the page of a company ---- */

const BEGIN = {
  [PLAN]: (kind) => plan(kind === "different" ? kind : "begin", { keep: document.getElementById("u-stay").checked })
    .then(({ authorizeUrl }) => authorizeUrl),
  openrouter: (kind) => keys("begin", {
    provider: "openrouter", limitUsd: sheet.limit, days: sheet.days, ...(kind === "replace" && { confirmed: true })
  }).then(({ open: link }) => link)
};
const HOW_IT_STANDS = {
  [PLAN]: () => plan("status").then(({ state, notice }) => state === "failed" ? { state, reason: notice ?? ENDS[state] } : { state, reason: ENDS[state], notice }),
  openrouter: () => keys("status").then(({ companies }) => companies.find(({ id }) => id === "openrouter").signIn ?? { state: "failed" })
};

function leadsTo(link, way) {
  const { origin, pathname, username, password } = new URL(link);
  if (`${origin}${pathname}` === DOORS[way] && !username && !password) return link;
  throw Object.assign(new Error("The address for signing in is not the one that AMC knows. Nothing was opened."), { status: 502 });
}

function begin(kind, _, api) {
  // The tab opens now, in the press itself. Later the browser would hold it back.
  const { way } = sheet, tab = window.open("", "_blank");
  return ask(BEGIN[way](kind).then((link) => leadsTo(link, way)), (link) => {
    if (tab) { tab.opener = null; tab.location.replace(link); }
    show(api, { step: "wait", link, opened: Boolean(tab) });
    void follow(api);
  }, (words, error) => show(api, { step: way, ...(error?.code === "A4_KEY_REPLACE" ? { question: words } : { said: words }) }))
    .finally(() => { if (sheet?.step !== "wait") tab?.close(); });
}

/** Asks every two seconds, until the person has answered there or does something else here. */
async function follow(api) {
  const { run, way } = sheet;
  while (sheet?.run === run) {
    await new Promise((wake) => setTimeout(wake, LOOK_EVERY));
    if (sheet?.run !== run) return;
    if (document.hidden) continue;
    const seen = await HOW_IT_STANDS[way]().catch((error) => ({ state: error?.status === 401 ? "out" : "waiting" }));
    if (sheet?.run !== run || seen.state === "out") return;
    if (seen.state === "waiting") continue;
    if (seen.notice) api.toast(seen.notice, { stay: true });
    if (seen.state !== "connected") show(api, { step: way, state: seen.state, said: seen.reason ?? "Nothing was connected." });
    else await choose(api, way).catch(() => undefined);
    return;
  }
}

/* ---- the presses ---- */

export const wayActs = {
  "way-open": (to, _, api) => open(api, to),
  "way-in": lockIn,
  "way-test": testAgain,
  "way-whose": (id) => see({ whose: id }),
  "way-look": async (step, _, api) => {
    show(api, { ...await readKeys(), step });
    if (sheet.locked) api.toast("AMC still cannot open your keys.");
  },
  "way-named": (_, __, api) => {
    const box = document.getElementById("u-name"), id = box.value.trim(), { provider, models } = sheet;
    if (!box.reportValidity()) return undefined;
    return ready(api, { ...known({ provider, model: id }), ...models.find((one) => one.id === id), provider, id });
  },
  "way-ready": (provider, _, api) => (provider === "stub" ? ready(api, { provider }) : choose(api, provider)),
  "way-pick": (id, _, api) => change(api, picked(sheet.programs.find((program) => program.id === id))),
  "way-local": useLocal,
  "way-found": useFound,
  "way-place": usePlace,
  "way-usual": (provider, _, api) => askThere(api, provider, ""),
  "way-limit": (usd, _, api) => change(api, { limit: Number(usd) }),
  "way-days": (days, _, api) => change(api, { days: Number(days) }),
  "way-go": begin
};
