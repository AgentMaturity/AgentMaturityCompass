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
import { led, withWork } from "./setup.js";
import { agent } from "./taskAddress.js";
import { along, wordsOnly } from "./turns.js";

const toolsOf = ({ web, search = null, folder, mcp }) => (search ? "workspace" : web ? "web" : folder || mcp?.names.length > 0 ? "workspace" : "none");
const withoutAccount = () => getCurrentUser()?.settings === undefined;
const keptHere = () => Object.keys(chosenHere()).some((id) => id.startsWith("chat.") || id === EACH);

/** The levels for single AIs, one line each: company, "/", model, a space, level. Both ways of OpenAI are one company (src/settings/chat/thinking.ts). */
const EACH = "ai.effort";
const lineOf = ({ provider, model }) => `${provider === "openai-responses" ? "openai" : provider}/${model ?? ""} `;
const ownLevel = (ai) => (chosenHere()[EACH] ?? []).filter((line) => line.startsWith(lineOf(ai))).at(-1)?.slice(lineOf(ai).length);

/** The words for "the AI decides" name the value it takes by itself, where its company says which. */
const withUsual = (one) => { const { control, usual } = one, { values, default: first } = control;
  return usual === undefined ? one : { ...one, control: { ...control, values: { ...values, [first]: `${values[first]} (${values[usual]})` } } }; };

/** The faster way of an AI (src/llm/fastRules.ts). It costs more, so it is no setting that somebody could keep: it counts for one new chat. */
const FAST = "fast";
const SIZE = "ai.memory-size";
const fastRow = (fast) => (fast ? [{ id: FAST, title: "Faster, for more money", pro: true, takesEffect: "At once", control: { kind: "switch", default: false }, value: false,
  help: `The same AI answers sooner. Its company takes ${fast.times} times the usual price in this chat.`, from: fast.why ? "ai" : "default", note: fast.why ?? "" }] : []);
const fastNow = (one, task) => ({ ...one, value: task.fast === true, from: "ai",
  note: task.fast ? "This chat keeps its speed. A copy of it answers at the usual speed and price." : "Choose this before the first question of a new chat." });

const noPrice = (rows) => rows.find(({ id }) => id === "chat.stop-usd")?.offered?.length === 0;
/** What the AI takes, and what a new chat with it starts with. Without an account this browser keeps the usual choices. */
let last = { of: "", rows: [] };
async function rowsFor(ai, tools, secret, effort = withoutAccount() ? ownLevel(ai) ?? chosenHere()["chat.effort"] : undefined) {
  const query = String(new URLSearchParams({ provider: ai.provider, ...(ai.model && { model: ai.model }), tools, agentId: agent(), ...(effort && { effort }), ...(secret && { private: "true" }) })), of = query + JSON.stringify(chosenHere());
  if (last.of !== of) {
    const { settings, fast } = await apiNativeRequest(`/api/v1/settings/chat?${query}`);
    // Tokens are the only limit for an AI without a known price, so the field for them is not for Pro alone there.
    const rows = noPrice(settings) ? settings.map((one) => one.id === "chat.stop-tokens" ? { ...one, pro: false } : one) : settings;
    last = { of, rows: [...rows.map(withUsual), ...fastRow(fast)] };
  }
  return !withoutAccount() ? last.rows : last.rows.map((one) => {
    const own = one.id === "chat.effort" ? ownLevel(ai) : undefined, value = own ?? chosenHere()[one.id], takes = own ? one.offered : one.known;
    return value === undefined || one.from !== "default" || (takes && value !== one.control.default && !takes.includes(value)) ? one : { ...one, value, from: "you", ...(own && { forAi: true }) };
  });
}

/** What goes out with a new chat: the choices for this chat, over the usual ones that only this browser keeps. */
export async function chosenFor({ tune = {}, web, search, folder, mcp, setup }, ai) {
  if (!withoutAccount() || !keptHere()) return tune;
  const usual = (await rowsFor(ai, toolsOf({ web, search, folder, mcp }), isPrivate({ tune }), tune["chat.effort"])).filter(({ from, id }) => from === "you" && !(id in (setup?.settings ?? {}))).map(({ id, value }) => [id, value]);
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
  const rows = await rowsFor(ai, toolsOf(now(api.state)), isPrivate(now(api.state)), tune["chat.effort"]);
  const lost = rows.filter(({ id, offered, control }) => id in tune && offered && tune[id] !== control.default && !offered.includes(tune[id]));
  lost.push(...Object.keys(withoutPrivate(tune)).filter((id) => id !== FAST && !rows.some((one) => one.id === id)).map((id) => ({ id })));
  if (tune[FAST] && isFixed(rows.find(({ id }) => id === FAST) ?? { from: "ai" })) lost.push({ ...fastRow({})[0], value: true });
  if (!lost.length || api.state.tune !== tune) return;
  api.draw({ tune: Object.fromEntries(Object.entries(tune).filter(([id]) => !lost.some((one) => one.id === id))) });
  if (!lost[0].title) return api.toast(`${nameOf(ai)} does not use all the settings of this chat. AMC took out what it does not use.`);
  api.toast(lost[0].control.kind === "switch" ? lost[0].note : `${nameOf(ai)} does not have “${valueWords({ ...lost[0], value: tune[lost[0].id] })}” for “${lost[0].title}”.`);
}

/** Nothing from "About you" goes to a private chat, whatever is chosen, so the box has no switch for it there. */
const ABOUT = "chat.about-me", NO_ABOUT = html`<p class="c-why">A private chat gets nothing from About you, and not your own way of answering.</p>`;
/** How freely the AI chooses its words (src/settings/register/fine.ts). */
const isFine = ({ id }) => ["chat.temperature", "chat.top-p", "chat.top-k", "chat.seed"].includes(id);
/** Some AIs take them only without thinking, so with another level they go. */
const fineFor = (tune, rows) => Object.fromEntries(Object.entries(tune).filter(([id]) => !rows.some((one) => one.id === id && isFine(one) && one.offered?.length === 0)));
const isFixed = ({ from }) => from === "organisation" || from === "ai";
/**
 * The choices of a chat that this AI goes on with: the ones that AMC knows it to have. A value that only the AI before
 * needed stays behind. The server does the same when it copies a chat (src/studio/nativeTaskSettings.ts).
 */
export async function carried(task, ai) {
  const chosen = Object.entries(task.settings ?? {});
  if (same(ai, task) || (!chosen.length && !(chosenHere()[EACH] ?? []).length)) return Object.fromEntries(chosen);
  const secret = isPrivate({ task }), before = await rowsFor(task, task.tools, secret), after = await rowsFor(ai, task.tools, secret), at = (rows, id) => rows.find((one) => one.id === id);
  const owns = after.filter(({ forAi }) => forAi).map(({ id, value }) => [id, value]); // a level that the person keeps for this AI
  return Object.fromEntries([...chosen.filter(([id, value]) => {
    if (id === "chat.private") return true; // the copy of a private chat is private too
    const to = at(after, id);
    return to && at(before, id)?.from !== "ai" && (!to.known || to.known.includes(value) || value === to.control.default);
  }), ...owns]);
}

/** The owner allows less now than this chat started with, so it goes on with the highest value allowed. */
const over = ({ highest, offered, control }, value) => highest !== undefined && value !== undefined && value !== control.default && !offered.includes(value);
/** What the open chat has. The note tells why a usual choice does not count, so it goes where the chat has a choice of its own. */
const recorded = (one, has) => isFixed(one) ? one : over(one, has[one.id]) ? { ...one, value: one.highest, from: "default" } : { ...one, value: has[one.id] ?? one.control.default, from: "default", note: one.id in has ? "" : one.note };
/** The choice that waits for the next message stands over what the chat has. */
const shown = ({ tune = {} }, rows) => rows.map((one) => one.id in tune && !isFixed(one) ? { ...one, value: tune[one.id], from: "chat", note: "" } : one);

/** Whether AMC cannot go on with this chat in a copy that has other settings. */
export const keepsSettings = (view) => view.canCopyChat === false || !view.task || !canMove(view.task) || led(view.task);
/** Why this chat keeps the settings that it started with, or "". `web`: the web goes on or off only in a chat of words.
 *  @param {boolean} [web] */
export function fixed(view, web) {
  if (view.busy) return "The AI is writing. You can change this after the answer.";
  if (!view.task && !view.pending) return ""; // a new chat, or a first question that did not arrive
  return keepsSettings(view) || web && (withWork(view.task) || !wordsOnly(view.turns)) ? "This chat keeps the settings it started with." : "";
}

function content(view, rows) {
  const why = fixed(view), all = shown(view, rows), about = isPrivate(view) && NO_ABOUT, tuned = Object.keys(withoutPrivate(view.tune)).some((id) => id !== FAST);
  if (why) return html`<p class="c-why">${why}</p>${about}<ul class="s-rows">${all.map((one) => row({ ...one, from: "ai", note: "" }, "tune"))}</ul>${programs(view)}
    ${!view.busy && html`<div class="c-tuned">${btn("Start a new chat", { act: "new-access" })}</div>`}`;
  const fine = all.filter(isFine), used = document.querySelector("#c-tune details")?.open || fine.some(({ id, value }) => value !== null || id in (view.tune ?? {}));
  return html`${about}<ul class="s-rows">${all.filter((one) => !isFine(one)).map((one) => row(one, "tune"))}</ul>
    ${fine.length > 0 && html`<details class="c-work pro"${used && html` open`}><summary>Fine values</summary><ul class="s-rows">${fine.map((one) => row(one, "tune"))}</ul></details>`}${programs(view)}
    <div class="c-tuned"><p>${view.task && along(view, view.task) === "written" && "Your questions and the finished answers go on in a new chat with your choice. The steps and pictures stay here, and so do the files as they are. "}${view.setup && `This chat starts with the set-up “${view.setup.name}”. `}${view.task ? "A change counts from your next message." : "A change counts for this chat."}</p>
    ${tuned && btn("Use for all new chats", { act: "tune-keep" })}${view.tune?.["chat.effort"] && view.ai?.model && btn(`Always with ${nameOf(view.ai)}`, { act: "tune-always" })}<a href="./settings#chat">All settings</a></div>`;
}

/** The rows for the chat that stands there: with what it holds, or with what a new one starts with. */
async function rowsHere(state) {
  const { ai, task, settings, ...view } = now(state), has = task && await carried(task, ai), signed = task ? {} : state.setup?.settings ?? {};
  // Helpers belong to a folder. Work in the background goes on without the person, so helpers are not part of it, and its words are fixed.
  const helped = !settings?.detached && (task ? !onlyPrograms(task) : Boolean(view.folder));
  const rows = (await rowsFor(ai, toolsOf(view), isPrivate({ task, tune: view.tune }), view.tune?.["chat.effort"] ?? (has ? has["chat.effort"] ?? "auto" : signed["chat.effort"])))
    .filter(({ group, id }) => (helped || group !== "helpers") && !(settings?.detached && id === "chat.style") && (id !== ABOUT || !isPrivate({ task, tune: view.tune })));
  const ofSetup = (one) => one.id === "chat.style" ? { ...one, value: signed[one.id], from: "ai", note: "This set-up answers as its own words say." } : { ...one, value: signed[one.id], from: "default", note: "" };
  // The record of every chat names its steps, also when nobody chose them.
  return has ? rows.map((one) => one.id === FAST ? fastNow(one, task) : recorded(one, { ...has, "chat.steps": task.maxSteps })) : rows.map((one) => one.id in signed && !isFixed(one) ? ofSetup(one) : one);
}

/** Whether the AI of this chat may send out helpers, from the next message on. */
export const mayUseHelpers = async (state) => shown(state, await rowsHere(state)).some(({ id, value }) => id === "chat.helpers" && value === true);

/**
 * The next higher level that this AI has and may use here, for the last question once more (two.js). null: it thinks as
 * hard as it can already, or nobody knows how hard it thinks now.
 * @returns {Promise<{ tune: object, level: string, before: string } | null>} the choices of the second chat, and both levels in words
 */
export async function harder(state) {
  const { task } = now(state), one = (await rowsHere(state)).find(({ id }) => id === "chat.effort");
  if (!task || !one || isFixed(one)) return null;
  const { known = [], usual, control: { values, default: decides } } = one, value = one.value === decides ? usual : one.value;
  const next = value === undefined ? undefined : known[known.indexOf(value) + 1];
  if (next === undefined || !known.includes(value)) return null;
  const tune = fineFor({ ...await carried(task, state.ai), "chat.effort": next }, await rowsFor(state.ai, task.tools, isPrivate({ task }), next));
  return { tune, level: values[next], before: values[value] };
}

/** The button that opens the box says the level that somebody chose, for this chat or for all of theirs. */
export async function showLevel(api) {
  const { ai } = api.state;
  if (!ai || ai.helperId || api.state.readOnly || api.state.stale) return;
  const rows = await rowsHere(api.state).catch(() => null); // when AMC is away, the page says so in another place
  if (!rows || api.state.signedOut || !same(api.state.ai, ai)) return;
  const all = shown(now(api.state), rows), one = all.find(({ id }) => id === "chat.effort"), fast = all.some(({ id, value }) => id === FAST && value);
  const level = [one && one.value !== one.control.default && valueWords(one), fast && "Faster"].filter(Boolean).join(", ");
  if ((api.state.level ?? "") !== level) api.draw({ level });
}

let open = []; // the rows of the open box
async function tune(from, button, api) {
  if (!api.state.ai) return api.toast("Choose an AI first.");
  if (!api.state.chat) api.set({ served: await readServers(api.me) }); // somebody may have added one in another tab
  open = await rowsHere(api.state);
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
async function use(api, id, value) {
  const { [id]: _, ...others } = api.state.tune ?? {}, one = open.find((row) => row.id === id);
  if (value === null && one.control.default === null) value = undefined;
  const signed = api.state.setup?.settings?.[id];
  if (value !== undefined && signed !== undefined && looser(id, signed, value ?? one.control.default)) {
    fill(document.getElementById("c-tune"), content(now(api.state), open));
    return api.toast(`This set-up has “${valueWords({ ...one, value: signed })}” for “${one.title}”. A chat can be stricter than its set-up, not looser.`);
  }
  // null is an empty field: what AMC came with, also when the person usually has something else.
  api.draw({ tune: value === undefined ? others : { ...others, [id]: value ?? one.control.default } });
  if (id === "chat.effort" && open.some(isFine)) {
    open = await rowsHere(api.state).catch(() => open);
    api.draw({ tune: fineFor(api.state.tune, open) });
  }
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
  await fitTo(api, api.state.ai).catch(() => undefined);
  open = await rowsHere(api.state).catch(() => open);
  const box = document.getElementById("c-tune");
  if (box) fill(box, content(now(api.state), open));
  controlOf(setting)?.focus();
  api.say(next.says);
}

export const tuneActs = {
  tune,
  "server-switch": useServer,
  "tune-choice": (named, _, api) => use(api, named.split("=", 1)[0], named.slice(named.indexOf("=") + 1)),
  "tune-switch": (id, _, api) => use(api, id, !shown(now(api.state), open).find((one) => one.id === id).value || (id === FAST ? undefined : false)),
  "tune-words": (id, form, api) => use(api, id, typedValue(open.find((one) => one.id === id), form.elements.words.value)),
  "tune-back": (id, _, api) => use(api, id, undefined),
  async "tune-keep"(_, __, api) {
    const { [FAST]: _fast, ...kept } = withoutPrivate(api.state.tune);
    if (kept[SIZE]) { // a chat shows the size of its own AI only, and those of the others stay
      const all = withoutAccount() ? chosenHere()[SIZE] : (await apiNativeRequest("/api/v1/settings")).settings.find(({ id }) => id === SIZE)?.value;
      kept[SIZE] = { ...all, ...kept[SIZE] };
    }
    await keepChoices(kept);
    last = { of: "", rows: [] };
    api.shut();
    api.toast("New chats start with these settings now.");
  },
  /** Only the level: the other choices stay for this chat. */
  async "tune-always"(_, __, api) {
    const { ai, tune: { "chat.effort": level } } = api.state, line = lineOf(ai);
    await keepChoices({ [EACH]: [...(chosenHere()[EACH] ?? []).filter((one) => !one.startsWith(line)), line + level] });
    last = { of: "", rows: [] };
    api.shut();
    api.toast(`New chats with ${nameOf(ai)} start with “${valueWords({ ...open.find(({ id }) => id === "chat.effort"), value: level })}” now.`);
  }
};
