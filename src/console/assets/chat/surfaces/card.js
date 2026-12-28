// The card of one product beside the chat, in the place where "What the AI made" opens (chat/made.js): one answer, a few
// facts, what to do next, and a way to ask the AI about it. The chat goes on beside it.
//
// The answer, the facts and the steps come from AMC as text. This file adds only what a step does, and who may do it.
import { apiPost } from "../../api.js";
import { bookmark } from "../../look/boxes.js";
import { clock, day } from "../../look/dates.js";
import { fill, html } from "../../look/html.js";
import { ico } from "../../look/icons.js";
import { address, btn, cmd } from "../../look/kit.js";
import { stillHere } from "../../self/reads.js";
import { field, keepDraft, write } from "../bar.js";
import { shutMade } from "../made.js";
import { inRow } from "../menus.js";
import { scope } from "../programView.js";
import { leaveSlash } from "../slash.js";
import { agent, agentName } from "../taskAddress.js";
import { cardOf, readCard } from "./cards.js";
import { SURFACES, surfaceOf, textOf } from "./words.js";

/** What a step with `run` does here: the route with its own check, who may, and what the card says meanwhile. */
const AGENT = (id) => ({ scopeType: "AGENT", scopeId: id }), WORKERS = ["OWNER", "OPERATOR"];
const RUNS = {
  score: { who: WORKERS, to: (id) => `/agents/${encodeURIComponent(id)}/full-score`, body: () => ({}), doing: "AMC measures this agent now. It can take two minutes." },
  shield: { who: WORKERS, to: () => "/assurance/run", body: (id) => ({ ...AGENT(id), pack: "all" }), doing: "AMC tries its tricks on this agent now. It can take some minutes." },
  comply: { who: ["OWNER"], to: () => "/api/v1/compliance/init", body: () => ({}), doing: "AMC begins the list now. It takes a moment." },
  passport: { who: WORKERS, to: () => "/passport/create", body: AGENT, doing: "AMC makes the passport now. It takes some seconds." }
};
const may = (me, run) => me?.isAdmin === true || RUNS[run].who.some((role) => me?.roles?.includes(role));
const whoMay = (run) => RUNS[run].who.length > 1 ? "An owner or an operator can do this" : "An owner can do this";

let shown = null; // { surface, aside, of, back, text }: the card beside the chat, its agent, the button that opened it, what is drawn
let running = null; // { surface, of }: the one step that AMC does now. It goes on when the card is shut
let told = {}; // what a card says about its last step, or why there is no card
/** made.js can take the place for something that the AI made. Then no card stands there. */
const open = () => shown?.aside.isConnected ? shown : null;

/* ---- drawing ---- */

/** What the chat can do itself: make an agent in a box, and show the plan of an agent in this place (chat/a4). */
function pressOf({ page = "" }) {
  if (page === "./a4?new=1") return { act: "agent-make" };
  const { pathname, searchParams } = new URL(page, location.href), id = searchParams.get("project");
  return pathname.endsWith("/a4Project") && id ? { act: "agent-plan", val: id } : null;
}

/** A link that leads nowhere is left out: the card still stands there without it. */
function link(label, to, how) {
  try { address(to); } catch { return false; }
  return btn(label, { to, ...how });
}

function steps(api, { surface, steps: all }) {
  const { me } = api;
  if (me?.thisComputer) return html`<div class="actions">${me.account ? btn("Sign in", { to: "./login", go: true }) : btn("Make an account", { act: "amc-account", val: "Make an account", go: true })}</div>
    <p class="small">${me.account ? "Sign in to go on from here." : "With an account you can go on from here. Your chats stay yours."}</p>`;
  const can = all.filter(({ run }) => !run || Object.hasOwn(RUNS, run) && may(me, run)), not = all.filter((step) => !can.includes(step) && Object.hasOwn(RUNS, step.run));
  const [first] = can, busy = running !== null;
  return html`<div class="actions">${can.map((step) => step.run ? btn(step.label, { act: "surface-run", val: step.run, go: step === first, off: busy })
    : pressOf(step) ? btn(step.label, { ...pressOf(step), go: step === first }) : step.page && link(step.label, step.page, { go: step === first }))}</div>
    ${not.map(({ label, run }) => html`<p class="small">${label}: ${whoMay(run)}.</p>`)}
    ${can.map(({ label, command, page, run }) => command && cmd(`amc ${command}`, page || run ? `${label}, in the terminal` : null))}
    ${running && html`<p class="s-doing" role="status"><i class="s-turns"></i>${running.surface === surface && running.of === agent() ? `${RUNS[running.run].doing} You can go on with the chat.` : `AMC still works on ${surfaceOf(running.surface).name}. Then you can start the next step.`}</p>`}`;
}

/** Only what changed is drawn: the page is drawn again with every part of an answer, and the card keeps its place meanwhile. */
function draw(api) {
  if (api.state.signedOut) return shutCard();
  const { surface, aside } = shown, { name, icon, asks } = surfaceOf(surface), card = cardOf(surface), note = told[surface];
  const content = html`<div class="c-made-top"><button type="button" class="btn quiet c-made-back" data-act="surface-shut">${ico("back", 20)}<span>Back to the chat</span></button>
      <span class="s-sign">${ico(icon, 24)}</span><h2 id="s-name" tabindex="-1">${name}<small>${agentName(agent(), api.state.agents) || "Your agent"}</small></h2>
      <button type="button" class="icon-btn c-made-x" data-act="surface-shut" aria-label="Close">${ico("close", 20)}</button></div>
    <div class="s-tabs" role="group" aria-label="AMC’s own tools">${SURFACES.map((one) => html`<button type="button" class="icon-btn" data-act="surface" data-val="${one.id}" aria-pressed="${String(one.id === surface)}" aria-label="${one.name}" title="${one.name}">${ico(one.icon, 22)}</button>`)}</div>
    <div class="s-card" tabindex="0" role="region" aria-label="${name}">
      <p class="s-asks">${asks}</p>
      ${card ? html`<p class="s-says is-${card.state}">${card.says}</p>
        ${card.facts.length > 0 && html`<dl class="s-facts">${card.facts.map(({ label, value }) => html`<div><dt>${label}</dt><dd>${value}</dd></div>`)}</dl>`}
        ${steps(api, card)}${note && html`<p class="s-note" role="status">${note}</p>`}
        ${card.at && html`<p class="tiny">Measured on ${day(card.at)}, ${clock(card.at)}.</p>`}`
    : note ? html`<p class="s-note" role="status">${note}</p><div class="actions">${btn("Try again", { act: "surface", val: surface, icon: "retry" })}</div>` : html`<p class="s-note">One moment.</p>`}</div>
    ${card && html`<div class="c-made-foot"><div class="actions">${field() && btn("Ask the AI about this", { act: "surface-ask", icon: "chat" })}${!api.me?.thisComputer && link("Open the whole page", card.page, { quiet: true, icon: "open" })}</div></div>`}`;
  if (shown.text === String(content)) return undefined;
  shown.text = String(content);
  const held = aside.contains(document.activeElement) ? document.activeElement : null, again = bookmark(held);
  aside.setAttribute("aria-label", `Beside the chat: ${name}`);
  fill(aside, content);
  if (held && !held.isConnected) (again() ?? document.getElementById("s-name")).focus({ preventScroll: true });
  return undefined;
}

/** After every drawing of the page. The card stands outside of what the frame draws, so it follows by itself. */
export function followCard(api) {
  if (!open()) return;
  if (shown.of === agent()) return draw(api);
  shown.of = agent();
  void look(api, shown.surface);
}

function shutCard() {
  open()?.aside.remove();
  shown = null;
}
/** The session ended: the next person sees nothing of this one. */
export function forgetCard() {
  shutCard();
  running = null;
  told = {};
}
function leave() {
  const back = shown?.back;
  shutCard();
  (back?.() ?? field())?.focus({ preventScroll: true });
}

/* ---- the presses ---- */

const here = (surface, of) => open()?.surface === surface && of === agent();

async function look(api, surface) {
  const of = agent();
  draw(api);
  try {
    await readCard(surface);
    if (!running) delete told[surface];
  } catch {
    if (!cardOf(surface)) told[surface] = "AMC could not read this now.";
  }
  if (!api.state.signedOut && here(surface, of)) draw(api);
}

function openCard(surface, button, api) {
  if (!surfaceOf(surface) || api.state.signedOut) return;
  if (button?.closest(".c-part")) leaveSlash("", api); // the list behind the sign /
  else if (document.getElementById("pop").open) api.shut();
  const inside = open()?.aside.contains(button);
  if (!open()) {
    shutMade();
    const aside = Object.assign(document.createElement("aside"), { className: "c-made pane s-pane" });
    aside.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      leave();
    });
    document.querySelector("main > .page").after(aside);
    shown = { surface, aside, of: agent(), back: bookmark(inRow(button?.closest("#pop") ? document.querySelector(".s-open") : button)) };
  }
  shown.surface = surface;
  delete told[surface];
  void look(api, surface);
  if (!inside) document.getElementById("s-name").focus({ preventScroll: true });
}

const failed = (error, what) => what === "shield" && error.status === 409 ? "Nobody has set up yet which AI plays this agent in the test, so nothing was tested. “amc assurance run --help” in a terminal says how."
  : error.status === 403 ? "Your current sign-in cannot do this. Ask an owner."
  : error.status === 423 ? "AMC’s key store is locked. Unlock it on the computer where AMC runs, with “amc vault unlock”, then try again."
    : error.status === 429 ? "AMC is busy. Try again in a moment."
      : error.status ? "AMC could not finish this. Open the whole page to see more." : "AMC did not answer. Look at the card again before you start it a second time.";

async function run(what, _, api) {
  const { surface } = shown, of = agent();
  if (running || !Object.hasOwn(RUNS, what) || !may(api.me, what)) return;
  const mine = running = { surface, of, run: what };
  delete told[surface];
  draw(api);
  let note = "";
  try {
    if (!await stillHere(api)) return forgetCard(); // another person signed in meanwhile: nothing runs in their name
    const answer = await apiPost(RUNS[what].to(of), RUNS[what].body(of));
    if (answer?.ok === false) note = "AMC could not finish this. Open the whole page to see more.";
    else if (answer?.structured?.signed === false) note = "The measurement ran, but AMC could not sign it, so it does not count.";
  } catch (error) { note = failed(error, what); }
  if (running !== mine) return; // the session ended meanwhile
  await readCard(surface).catch(() => { note ||= "It is done. AMC could not read the new card. Open it again."; });
  if (running !== mine) return;
  running = null;
  if (note && of === agent()) told[surface] = note;
  if (open()) draw(api);
  api.say(note || `${surfaceOf(surface).name}: ${cardOf(surface)?.says ?? "done"}`);
  if (!open()) api.toast(note || `${surfaceOf(surface).name} is done.`);
}

/** The facts go along as a text, and a question stands in the box. Nothing goes out before the person sends it. */
async function askAbout(_, __, api) {
  const mine = open();
  if (!mine) return;
  const { surface } = mine, chat = api.state.open, of = agent();
  if (!cardOf(surface) || !field() || api.state.readOnly) return;
  const card = await readCard(surface, true);
  const { state } = api, box = field();
  if (!box || state.readOnly || state.signedOut || state.open !== chat || mine !== open() || !here(surface, of)) return;
  if (state.settings?.detached) return api.toast("Background work takes text only.");
  if (state.ai?.helperId) return api.toast(scope(state.programs));
  const { name, wonder } = surfaceOf(surface), text = `${textOf(card)}\n`, file = { name: `AMC ${name}.txt`, bytes: new TextEncoder().encode(text).byteLength, text };
  if (globalThis.amcNarrow(980).matches) shutCard(); // there it stands over the message
  const typed = box.value.trim() ? box.value : wonder;
  write(typed);
  keepDraft(state.open, typed);
  api.draw({ typed, files: [...state.files.filter((one) => one.name !== file.name), file] });
  const now = field();
  now?.focus();
  now?.setSelectionRange(typed.length, typed.length);
  return undefined;
}

export const cardActs = { surface: openCard, "surface-shut": leave, "surface-run": run, "surface-ask": askAbout };

/** "./chat?surface=score", from Find on another page. The address loses it, so that a reload does not open it again. */
export function cardOfAddress(api) {
  const params = new URLSearchParams(location.search), wanted = params.get("surface");
  if (wanted === null) return;
  params.delete("surface");
  history.replaceState(history.state, "", params.size > 0 ? `?${params}` : location.pathname);
  openCard(wanted, undefined, api);
}
