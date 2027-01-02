// What the AI made, beside the chat: a page, a drawing or a document out of a block of an answer, with its versions.
// Nothing is stored. The list is read out of the chat each time, and each version is an answer that the record has.
//
// The text comes from an AI and is shown as data. A page or a drawing stands in a frame without any right (sandbox=""), and
// its own rule loads nothing: no script runs, no request goes out, and the frame cannot reach AMC.
import { bookmark } from "../look/boxes.js";
import { fill, html } from "../look/html.js";
import { day } from "../look/dates.js";
import { btn } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { macApp } from "../look/parts/account.js";
import { madeIn, withSigns, words } from "../look/words.js";
import { known, madeUp, modelOf } from "./ais.js";
import { saveText } from "./save.js";
import { field, keepDraft, write } from "./bar.js";
import { now } from "./flow.js";
import { recordOf } from "./talk.js";
import { over } from "./turns.js";

const NAMES = { page: "A page", drawing: "A drawing", document: "A document" };
const ENDINGS = { page: "html", drawing: "svg", document: "md" };
const MOST = 1024 * 1024; // letters
const RULE = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

/* ---- things and their versions ---- */

/** The beginning of a wish that "Ask for a change" writes. The name in it says which thing the answer changes. */
const WISH = /^(?:Change|Take version \d+ of) “(.{1,140}?)”(?: and change it)?, and write all of it again: ?/;
function titleOf(kind, text) {
  const found = kind === "document" ? /^ {0,3}#{1,6}[ \t]+(.+)$/m.exec(text)?.[1].replace(/[ \t]#+[ \t]*$|[*_`]/g, "") : /<title[^<>]*>([^<]*)</i.exec(text)?.[1];
  return withSigns(found ?? "").trim().slice(0, 120);
}

/**
 * The things of a chat, each with its versions from the oldest to the newest. Two blocks are versions of one thing when they
 * have the same kind and the same title. The answer to a wish for a change is the next version too, also with another title or
 * without one, when it has one block of that kind.
 * @returns {{ key: string, name: string, versions: { kind: string, text: string, turn: object, index: number }[] }[]}
 */
export function madeOf(turns) {
  const things = [], named = new Map(), unnamed = {}, id = (kind, name) => JSON.stringify([kind, name]);
  for (const [index, turn] of turns.entries()) {
    const blocks = turn.helperId ? [] : madeIn(turn.say), wish = WISH.exec(turn.you)?.[1];
    for (const { kind, text } of blocks) {
      const title = titleOf(kind, text), alone = blocks.filter((one) => one.kind === kind).length === 1;
      let thing = (wish && alone && named.get(id(kind, wish))) || (title && named.get(id(kind, title)));
      if (!thing) {
        if (!title) unnamed[kind] = (unnamed[kind] ?? 0) + 1;
        const name = title || (unnamed[kind] > 1 ? `${NAMES[kind].slice(2, 3).toUpperCase()}${NAMES[kind].slice(3)} ${unnamed[kind]}` : NAMES[kind]);
        thing = { key: id(kind, name), name, versions: [] };
        things.push(thing);
      } else if (title) thing.name = title;
      thing.versions.push({ kind, text, turn, index });
      if (!named.has(id(kind, thing.name))) named.set(id(kind, thing.name), thing);
    }
  }
  return things;
}

/** One line of history. It says who wrote it and when, and nothing about whether it is right. */
export function historyOf({ versions }, at) {
  const { turn } = versions[at], ai = known(turn);
  return `${madeUp(ai) ? "Made-up data. No AI ran" : `Written by ${modelOf(ai)}`}${turn.at ? ` on ${day(turn.at)}` : ""}, version ${at + 1} of ${versions.length}.`;
}
/** The text of a file. A page and a drawing have the line as a comment, so it must not end the comment. */
export function fileOf(thing, at) {
  const { kind, text, turn } = thing.versions[at], line = historyOf(thing, at) + (turn.record ? ` Record ${turn.record}` : "");
  return kind === "document" ? `${text.trimEnd()}\n\n---\n\n${line}\n` : `${text.trimEnd()}\n<!-- ${line.replace(/-{2,}|[<>]/g, " ")} -->\n`;
}

/* ---- a frame without rights ---- */

const WEB = /url\((?!\s*(?:['"]\s*)?(?:data:|#))|@import/i; // written so that no text of an AI makes it slow
const isWeb = (value) => value && !/^\s*(?:data:|#)/i.test(value);

/** The text as a page for the frame, and what of it cannot be there. `file`: it stands in the folder already. DOMParser runs and loads nothing. */
function sheetOf({ kind, text, file }) {
  const sheet = new DOMParser().parseFromString(text, "text/html"), all = [...sheet.querySelectorAll("*")];
  const scripts = all.some((one) => (one.localName === "script" && !/json/i.test(one.type)) || one.getAttributeNames().some((name) => name.startsWith("on")));
  const web = all.some((one) => ["src", "srcset", "poster", "data", "background"].some((name) => isWeb(one.getAttribute(name)))
    || (["link", "image", "use", "feimage"].includes(one.localName.toLowerCase()) && ["href", "xlink:href"].some((name) => isWeb(one.getAttribute(name))))
    || (one.localName === "style" && WEB.test(one.textContent)) || WEB.test(one.getAttribute("style") ?? ""));
  const inside = all.some((one) => /^(?:img|image|source)$/i.test(one.localName) && ["src", "href", "xlink:href"].some((name) => /^\s*data:/i.test(one.getAttribute(name) ?? "")));
  const links = all.some((one) => ["a", "area"].includes(one.localName) && ["href", "xlink:href"].some((name) => one.hasAttribute(name)));
  for (const one of all) {
    const name = one.localName.toLowerCase();
    if (["script", "base", "link", "iframe", "frame", "object", "embed", "template"].includes(name) || (name === "meta" && one.hasAttribute("http-equiv"))
      || /href/i.test(one.getAttribute("attributeName") ?? "")) one.remove();
    // A link would lead the frame away from the thing. That counts for "#place" too: the frame has the address of the chat,
    // because it has none of its own, so such a link would load the chat into it.
    else if (["a", "area"].includes(name)) for (const link of ["href", "xlink:href", "ping"]) one.removeAttribute(link);
  }
  const rule = Object.assign(sheet.createElement("meta"), { httpEquiv: "Content-Security-Policy", content: RULE });
  const looks = Object.assign(sheet.createElement("style"), { textContent: kind === "drawing"
    ? "body{margin:0;min-height:100vh;display:grid;place-items:center}svg{max-width:100%;max-height:100vh}" : "" });
  sheet.head.prepend(rule, looks);
  const whole = file ? "Open it from its folder." : "Save it and open it there.";
  return { code: `<!doctype html>${sheet.documentElement.outerHTML}`, note: file && web ? `Some of it lies in other files or on the web, for example its styles. AMC does not load that here. ${whole}`
    : scripts ? `Parts of this page only run in a browser of their own. ${whole}`
    : web ? "It asks for something from the web. AMC does not load it here." : inside ? `Some of its pictures do not show here. ${whole}` : links ? `Its links do nothing here. ${whole}` : "" };
}

/** A page or a drawing, and above it what cannot show. The frame comes with its empty rights, so they count from the first load. */
export function frameOf(version, name) {
  const { code, note } = sheetOf(version);
  return html`${note && html`<p class="c-made-note">${note}</p>`}<iframe class="paper" sandbox="" referrerpolicy="no-referrer" title="${name}" srcdoc="${code}"></iframe>`;
}

/* ---- the panel ---- */

let shown = null; // { chat, key, at, text, back }: what stands beside the chat, and the button that opened it
let awaited = null; // { chat, from }: the person asked for a drawing, and the answer to it comes as the turn `from`
const panel = () => document.querySelector(".c-made");
const thingsNow = (api) => madeOf(now(api.state).turns);

export function shutMade() {
  panel()?.remove();
  shown = null;
}
function leavePanel() {
  const back = shown?.back;
  shutMade();
  (back?.() ?? field())?.focus({ preventScroll: true });
}

/** The place beside the chat, empty at first. */
function stand(label) {
  let aside = panel();
  if (!aside) {
    aside = Object.assign(document.createElement("aside"), { className: "c-made pane" });
    fill(aside, html`<div class="c-made-top"></div><div class="c-made-in"></div><div class="c-made-foot"></div>`);
    aside.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      leavePanel();
    });
    document.querySelector("main > .page").after(aside);
  }
  aside.setAttribute("aria-label", `Beside the chat: ${label}`);
  return aside;
}
const heldIn = (aside) => (aside.contains(document.activeElement) ? document.activeElement : null);
const wayBack = html`<button type="button" class="btn quiet c-made-back" data-act="made-shut">${ico("back", 20)}<span>Back to the chat</span></button>`;
const cross = html`<button type="button" class="icon-btn c-made-x" data-act="made-shut" aria-label="Close">${ico("close", 20)}</button>`;

/**
 * Something else than a thing of the AI, such as the plan of an agent. It stays until the person closes it or opens another
 * chat. `key` names it: the same key draws it anew where it stands, and a press in it keeps the focus.
 */
export function showBeside(api, { key, name, inside, foot, from }) {
  const same = shown?.own === key;
  if (!same) {
    shutMade();
    shown = { own: key, chat: api.state.open, back: from && bookmark(from) };
  }
  const aside = stand(name), held = heldIn(aside), again = bookmark(held), [top, middle, end] = aside.children;
  fill(top, html`${wayBack}<h2 id="c-made-name" tabindex="-1">${name}</h2>${cross}`);
  fill(middle, inside);
  fill(end, foot);
  if (!same) document.getElementById("c-made-name").focus({ preventScroll: true });
  else if (held && !held.isConnected) (again() ?? document.getElementById("c-made-name")).focus({ preventScroll: true });
}
/** The key of what stands there by `showBeside`. */
export const besideNow = () => shown?.own;

/** Draws what changed. The frame is made anew only for another text, because it would load again. */
function drawPanel(api, thing) {
  const { at } = shown, version = thing.versions[at], { kind, text, turn } = version, { length } = thing.versions, view = now(api.state);
  const aside = stand(thing.name), held = heldIn(aside), again = bookmark(held);
  const [top, inside, foot] = aside.children;
  fill(top, html`${wayBack}
    <h2 id="c-made-name" tabindex="-1">${thing.name}</h2>${length > 1 && html`<div class="c-made-steps" role="group" aria-label="Versions">
      <button type="button" class="icon-btn" data-act="made-step" data-val="-1" aria-label="Earlier version"${at === 0 && html` disabled`}>${ico("back", 20)}</button>
      <span>Version ${at + 1} of ${length}</span>
      <button type="button" class="icon-btn is-next" data-act="made-step" data-val="1" aria-label="Later version"${at === length - 1 && html` disabled`}>${ico("back", 20)}</button></div>`}
    ${cross}`);
  if (shown.text !== text || !inside.firstChild) {
    shown.text = text;
    if (text.length > MOST) fill(inside, html`<p class="c-made-note">Too large to show here. Save it as a file.</p>`);
    else if (kind === "document") fill(inside, html`<article class="paper words c-made-doc" tabindex="0" aria-label="${thing.name}">${words(text)}</article>`);
    else fill(inside, frameOf(version, thing.name));
  }
  const asks = !view.readOnly && !over(view.task);
  fill(foot, html`<div class="actions">${asks && btn("Ask for a change", { act: "made-change", icon: "edit" })}${btn("Copy", { act: "made-copy", icon: "copy" })}${
    btn("Save as a file", { act: "made-save", icon: "save" })}${kind === "document" && text.length <= MOST && btn("Print", { act: "made-print", icon: "file" })}</div>
    <p class="tiny">${historyOf(thing, at)}${view.task?.history?.status === "authenticated" && turn.record && html` <a href="${recordOf(turn, view.task.agentId)}">Recorded</a>
      <span class="pro mono">${turn.record}</span>`}</p>`);
  // The panel stands outside of the page that the frame draws, so it keeps the focus itself. Escape is heard in it only.
  if (held && !held.isConnected) (again() ?? document.getElementById("c-made-name")).focus({ preventScroll: true });
}

/** The drawing of the next answer opens by itself, because the person asked to see it. */
export function awaitDrawing(api) { awaited = { chat: api.state.open, from: now(api.state).turns.length }; }
function openAwaited(api) {
  const { turns, busy } = now(api.state), { chat, from } = awaited;
  if (api.state.open === chat && (busy || turns.length <= from)) return;
  awaited = null;
  const thing = api.state.open === chat && thingsNow(api).find(({ versions }) => versions.at(-1).kind === "drawing" && versions.at(-1).index === from);
  if (!thing) return;
  shutMade();
  shown = { chat, key: thing.key, at: thing.versions.length - 1, last: thing.versions.length, text: null };
  api.say(`${thing.name} stands beside the chat.`);
}

/** After every drawing of the page: a new version comes in, and another chat closes the panel. */
export function followMade(api) {
  if (awaited) openAwaited(api);
  if (!shown) return;
  if (shown.own) {
    if (shown.chat === "new") shown = { ...shown, chat: api.state.open }; // a new chat gets its number with the first question
    return shown.chat === api.state.open ? undefined : shutMade();
  }
  const things = thingsNow(api), { chat, key, at, text, last } = shown;
  const thing = things.find((one) => one.key === key);
  // The chat gets another number when another AI goes on in a copy. The thing is there as well, so it stays.
  if (!thing || (api.state.open !== chat && thing.versions[at]?.text !== text)) return shutMade();
  const { length } = thing.versions, comes = length > last && at === last - 1;
  shown = { ...shown, chat: api.state.open, last: length, at: comes ? length - 1 : Math.min(at, length - 1) };
  drawPanel(api, thing);
  if (comes) api.say(`Version ${length} stands beside the chat.`);
}

const thingNow = (api) => thingsNow(api).find(({ key }) => key === shown?.key);

/* ---- the presses ---- */

/** Shows the block that the button stands on. */
function open(_, button, api) {
  const at = [...document.querySelectorAll("#nativeTaskTranscript > .c-turn")].indexOf(button.closest(".c-turn"));
  const text = button.closest(".w-code").querySelector('[data-act="amc-copy"]').dataset.val;
  for (const thing of thingsNow(api)) {
    const version = thing.versions.findIndex((one) => one.index === at && one.text === text);
    if (version < 0) continue;
    shutMade();
    shown = { chat: api.state.open, key: thing.key, at: version, last: thing.versions.length, text: null, back: bookmark(button) };
    drawPanel(api, thing);
    panel().querySelector("h2").focus({ preventScroll: true });
    return;
  }
  api.toast("This part belongs to an answer that is not in the chat any more.");
}

function step(by, button, api) {
  const thing = thingNow(api), at = shown.at + Number(by);
  if (!thing?.versions[at]) return;
  const again = bookmark(button);
  shown = { ...shown, at };
  drawPanel(api, thing);
  const next = again();
  (next && !next.disabled ? next : panel().querySelector(".c-made-steps button:enabled"))?.focus();
  api.say(`Version ${at + 1} of ${thing.versions.length}`);
}

/** The words begin the wish. The person ends it and sends it, so nothing goes out by itself. */
function askChange(_, __, api) {
  const { name, versions } = thingNow(api), latest = shown.at === versions.length - 1;
  const start = `${latest ? `Change “${name}”` : `Take version ${shown.at + 1} of “${name}” and change it`}, and write all of it again: `;
  if (globalThis.amcNarrow(980).matches) shutMade(); // there it stands over the message
  const box = field(), typed = start + box.value.replace(WISH, "");
  write(typed);
  keepDraft(api.state.open, typed);
  api.set({ typed });
  box.focus();
  box.setSelectionRange(typed.length, typed.length);
}

function save(_, __, api) {
  const thing = thingNow(api), { kind } = thing.versions[shown.at], text = fileOf(thing, shown.at);
  if (kind === "document") return saveText(thing.name, text);
  // The Mac app takes no pages and no drawings. And no browser may open one of them as a page of AMC: the kind says only "a file".
  return macApp() ? saveText(thing.name, text, "txt", "text/plain;charset=utf-8") : saveText(thing.name, text, ENDINGS[kind], "application/octet-stream");
}

function printIt() {
  const root = document.documentElement;
  addEventListener("afterprint", () => { delete root.dataset.printMade; }, { once: true });
  root.dataset.printMade = "";
  print();
}

export const madeActs = {
  made: open, "made-step": step, "made-shut": leavePanel, "made-change": askChange, "made-save": save, "made-print": printIt,
  "made-copy": (_, button, api) => api.copy(thingNow(api).versions[shown.at].text, { button })
};
