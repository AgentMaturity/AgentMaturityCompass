// The settings of one chat (docs/SETTINGS.md). The server knows what each AI takes, so the box shows only what works with
// the AI that answers. A choice here counts for this chat. A chat that runs already goes on in a new one with the same words.
import { apiNativeRequest, getCurrentUser, keepChoices } from "../api.js";
import { chosen, chosenHere } from "../choices.js";
import { fill, html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { controlOf, row, typedValue, valueWords } from "../preferences/rows.js";
import { nameOf, onThisComputer, PLAN, same } from "./ais.js";
import { now } from "./flow.js";
import { menu } from "./menus.js";
import { isPrivate, withoutPrivate } from "./private.js";
import { canMove } from "./server.js";
import { onlyPrograms, programs, readServers, switched } from "./servers.js";
import { looser } from "./setups.js";
import { withWork } from "./setup.js";
import { agent } from "./taskAddress.js";
import { wordsOnly } from "./turns.js";

const toolsOf = ({ web, search = null, folder, mcp }) => (search ? "workspace" : web ? "web" : folder || mcp?.names.length > 0 ? "workspace" : "none");
const withoutAccount = () => getCurrentUser()?.settings === undefined;
const keptHere = () => Object.keys(chosenHere()).some((id) => id.startsWith("chat."));

const noPrice = (rows) => rows.find(({ id }) => id === "chat.stop-usd")?.offered?.length === 0;
/** What the AI takes, and what a new chat with it starts with. Without an account this browser keeps the usual choices. */
let last = { of: "", rows: [] };
async function rowsFor(ai, tools) {
  const query = String(new URLSearchParams({ provider: ai.provider, ...(ai.model && { model: ai.model }), tools, agentId: agent() })), of = query + JSON.stringify(chosenHere());
  if (last.of !== of) {
    const rows = (await apiNativeRequest(`/api/v1/settings/chat?${query}`)).settings, unpriced = noPrice(rows);
    // Tokens are the only limit for an AI without a known price, so the field for them is not for Pro alone there.
    last = { of, rows: unpriced ? rows.map((one) => one.id === "chat.stop-tokens" ? { ...one, pro: false } : one) : rows };
  }
  return !withoutAccount() ? last.rows : last.rows.map((one) => {
    const value = chosenHere()[one.id];
    return value === undefined || one.from !== "default" || (one.known && !one.known.includes(value)) ? one : { ...one, value, from: "you" };
  });
}

/** What goes out with a new chat: the choices for this chat, over the usual ones that only this browser keeps. */
export async function chosenFor({ tune = {}, web, search, folder, mcp, setup }, ai) {
  if (!withoutAccount() || !keptHere()) return tune;
  const usual = (await rowsFor(ai, toolsOf({ web, search, folder, mcp }))).filter(({ from, id }) => from === "you" && !(id in (setup?.settings ?? {}))).map(({ id, value }) => [id, value]);
  return { ...Object.fromEntries(usual), ...tune };
}

/** Whether the person has a limit for a month and AMC cannot add up this AI. Nobody pays by use for one on this computer or in a plan. */
export async function uncounted({ web, search, folder, mcp }, ai) {
  if (typeof chosen("limit.month-usd") !== "number" || ai.provider === PLAN || onThisComputer(ai)) return false;
  return noPrice(await rowsFor(ai, toolsOf({ web, search, folder, mcp })));
}

/** Another AI takes over. A choice that it does not have goes, and the person hears it. */
export async function fitTo(api, ai) {
  const { tune } = api.state;
  if (!Object.keys(tune ?? {}).length) return;
  const rows = await rowsFor(ai, toolsOf(now(api.state)));
  const lost = rows.filter(({ id, offered, control }) => id in tune && offered && tune[id] !== control.default && !offered.includes(tune[id]));
  if (!lost.length || api.state.tune !== tune) return;
  api.draw({ tune: Object.fromEntries(Object.entries(tune).filter(([id]) => !lost.some((one) => one.id === id))) });
  api.toast(lost[0].control.kind === "switch" ? lost[0].note : `${nameOf(ai)} does not have “${valueWords({ ...lost[0], value: tune[lost[0].id] })}” for “${lost[0].title}”.`);
}

const isFixed = ({ from }) => from === "organisation" || from === "ai";
/**
 * The choices of a chat that this AI goes on with: the ones that AMC knows it to have. A value that only the AI before
 * needed stays behind. The server does the same when it copies a chat (src/studio/nativeTaskSettings.ts).
 */
export async function carried(task, ai) {
  const chosen = Object.entries(task.settings ?? {});
  if (!chosen.length || same(ai, task)) return Object.fromEntries(chosen);
  const before = await rowsFor(task, task.tools), after = await rowsFor(ai, task.tools), at = (rows, id) => rows.find((one) => one.id === id);
  return Object.fromEntries(chosen.filter(([id, value]) => {
    if (id === "chat.private") return true; // the copy of a private chat is private too
    const to = at(after, id);
    return to && at(before, id)?.from !== "ai" && (!to.known || to.known.includes(value) || value === to.control.default);
  }));
}

/** What the open chat has. The note tells why a usual choice does not count, so it goes where the chat has a choice of its own. */
const recorded = (one, has) => isFixed(one) ? one : { ...one, value: has[one.id] ?? one.control.default, from: "default", note: one.id in has ? "" : one.note };
/** The choice that waits for the next message stands over what the chat has. */
const shown = ({ tune = {} }, rows) => rows.map((one) => one.id in tune && !isFixed(one) ? { ...one, value: tune[one.id], from: "chat", note: "" } : one);

/** Why this chat keeps the settings that it started with, or "". */
export function fixed(view) {
  if (view.busy) return "The AI is writing. You can change this after the answer.";
  if (!view.task && !view.pending) return ""; // a new chat, or a first question that did not arrive
  return view.canCopyChat === false || !view.task || withWork(view.task) || !canMove(view.task) || !wordsOnly(view.turns)
    ? "This chat keeps the settings it started with." : "";
}

function content(view, rows) {
  const why = fixed(view), all = shown(view, rows), about = isPrivate(view) && NO_ABOUT, tuned = Object.keys(withoutPrivate(view.tune)).length > 0;
  if (why) return html`<p class="c-why">${why}</p>${about}<ul class="s-rows">${all.map((one) => row({ ...one, from: "ai", note: "" }, "tune"))}</ul>${programs(view)}
    ${!view.busy && html`<div class="c-tuned">${btn("Start a new chat", { act: "new-access" })}</div>`}`;
  return html`${about}<ul class="s-rows">${all.map((one) => row(one, "tune"))}</ul>${programs(view)}
    <div class="c-tuned"><p>${view.setup && `This chat starts with the set-up “${view.setup.name}”. `}${view.task ? "A change counts from your next message." : "A change counts for this chat."}</p>
    ${tuned && btn("Use for all new chats", { act: "tune-keep" })}<a href="./settings#chat">All settings</a></div>`;
}

/** Nothing from "About you" goes to a private chat, whatever is chosen, so the box has no switch for it there. */
const ABOUT = "chat.about-me", NO_ABOUT = html`<p class="c-why">A private chat gets nothing from About you, and not your own way of answering.</p>`;
let open = []; // the rows of the open box
async function tune(from, button, api) {
  if (!api.state.ai) return api.toast("Choose an AI first.");
  if (!api.state.chat) api.set({ served: await readServers(api.me) }); // somebody may have added one in another tab
  const { ai, task, settings, ...view } = now(api.state);
  // Helpers belong to a folder. Work in the background goes on without the person, so helpers are not part of it, and its words are fixed.
  const helped = !settings?.detached && (task ? !onlyPrograms(task) : Boolean(view.folder));
  const rows = (await rowsFor(ai, toolsOf(view))).filter(({ group, id }) => (helped || group !== "helpers") && !(settings?.detached && id === "chat.style")), has = task && await carried(task, ai);
  // The record of every chat names its steps, also when nobody chose them.
  const signed = api.state.setup?.settings ?? {};
  const ofSetup = (one) => one.id === "chat.style" ? { ...one, value: signed[one.id], from: "ai", note: "This set-up answers as its own words say." } : { ...one, value: signed[one.id], from: "default", note: "" };
  open = (has ? rows.map((one) => recorded(one, { ...has, "chat.steps": task.maxSteps })) : rows.map((one) => one.id in signed && !isFixed(one) ? ofSetup(one) : one))
    .filter(({ id }) => id !== ABOUT || !isPrivate({ task, tune: view.tune }));
  menu(api, document.querySelector(".c-tools [data-act=tune]") ?? button, `How ${nameOf(api.state.ai)} works here`, html`<div id="c-tune">${content(now(api.state), open)}</div>`, "c-tune");
  if (from === "programs") document.getElementById("c-programs")?.scrollIntoView();
  document.getElementById("c-tune")?.addEventListener("change", ({ target }) => {
    const one = open.find(({ id }) => id === target.dataset?.setting);
    if (!one || ["text", "list", "map"].includes(one.control.kind)) return;
    if (!target.checkValidity()) return void target.reportValidity();
    use(api, one.id, one.control.kind === "number" ? typedValue(one, target.value) : target.value);
  });
  return undefined;
}

/** `value` undefined: as usual again. The box stays open, so a person can change several things. */
function use(api, id, value) {
  const { [id]: _, ...others } = api.state.tune ?? {}, one = open.find((row) => row.id === id);
  const signed = api.state.setup?.settings?.[id];
  if (value !== undefined && signed !== undefined && looser(id, signed, value ?? one.control.default)) {
    fill(document.getElementById("c-tune"), content(now(api.state), open));
    return api.toast(`This set-up has “${valueWords({ ...one, value: signed })}” for “${one.title}”. A chat can be stricter than its set-up, not looser.`);
  }
  // null is an empty field: what AMC came with, also when the person usually has something else.
  api.draw({ tune: value === undefined ? others : { ...others, [id]: value ?? one.control.default } });
  const box = document.getElementById("c-tune");
  if (box) fill(box, content(now(api.state), open));
  controlOf(id)?.focus();
  const changed = shown(now(api.state), open).find((row) => row.id === id);
  api.say(`${one.title}: ${valueWords(changed)}.`);
}

/** One tool program for this chat alone. With tools another list of settings may count, so the rows are read again. */
async function useServer(setting, _, api) {
  const next = switched(api.state, setting);
  if (!next) return;
  api.draw({ servers: next.servers });
  const { ai } = api.state;
  await fitTo(api, ai).catch(() => undefined);
  open = await rowsFor(ai, toolsOf(now(api.state))).catch(() => open);
  const box = document.getElementById("c-tune");
  if (box) fill(box, content(now(api.state), open));
  controlOf(setting)?.focus();
  api.say(next.says);
}

export const tuneActs = {
  tune,
  "server-switch": useServer,
  "tune-choice": (named, _, api) => use(api, named.split("=", 1)[0], named.slice(named.indexOf("=") + 1)),
  "tune-switch": (id, _, api) => use(api, id, !shown(now(api.state), open).find((one) => one.id === id).value),
  "tune-words": (id, form, api) => use(api, id, typedValue(open.find((one) => one.id === id), form.elements.words.value)),
  "tune-back": (id, _, api) => use(api, id, undefined),
  async "tune-keep"(_, __, api) {
    await keepChoices(withoutPrivate(api.state.tune));
    last = { of: "", rows: [] };
    api.shut();
    api.toast("New chats start with these settings now.");
  }
};
