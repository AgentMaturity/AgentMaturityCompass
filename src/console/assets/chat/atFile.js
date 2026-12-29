// `@` in a message: the files of the folder, to pick one. Only the place of the file goes into the words. The AI reads the file
// with its own tool, under the rules of the folder, and that step stands in the record. In a chat whose AI may use helpers, the
// kinds of helper of the folder stand there too. A press writes the words that call one.
import { apiNativeRequest } from "../api.js";
import { owner } from "../home/facts.js";
import { fill, html } from "../look/html.js";
import { btn, line } from "../look/kit.js";
import { field, keepDraft, write } from "./bar.js";
import { now } from "./flow.js";
import { pageLines } from "./offers.js";
import { menu } from "./menus.js";
import { fileNames } from "./server.js";
import { mayUseHelpers } from "./tune.js";

const SHOWN = 50, NO_FOLDER = "This chat has no folder, so the AI cannot read files.";
const NONE = "No file with this name. AMC leaves out files with keys or passwords, files that .gitignore names, and folders such as node_modules and dist.";
let names = [], more = false, helpers = [], none = "", place = { from: 0, to: 0 }, round = 0, told = false;

/** The words on the sign: a name with a space stands in quotes. */
const sign = (path) => /\s/.test(path) ? `@"${path}"` : `@${path}`;

/** The kinds of helper that work here, or in words why none stands in the list. Only an owner gets an answer about them, and only a chat with helpers has a use for them. */
async function kindsHere({ state, me }) {
  if (!await mayUseHelpers(state)) return { why: html`No helper stands here, because the AI may not use helpers in this chat. ${btn("Look at the switch", { act: "tune", quiet: true })}` };
  if (!owner(me)) return { why: "Only an owner sees the helpers of this folder here." };
  const { kinds, used } = await apiNativeRequest("/api/v1/helper-kinds"), here = used ? kinds.filter(({ on, problem }) => on && !problem) : [];
  return { here, why: here.length === 0 && html`This folder has no helpers of its own. ${btn("Make one", { to: "./settings#chat.helpers", quiet: true })}` };
}

/** The files that fit the small letters, those with them in their own name first. The newest stand first in both parts. */
function fitting(all, wanted) {
  const own = [], other = [];
  for (const path of all) {
    const small = path.toLowerCase();
    if (small.slice(small.lastIndexOf("/") + 1).includes(wanted)) own.push(path);
    else if (small.includes(wanted)) other.push(path);
  }
  return [...own, ...other];
}

function counted(found) {
  if (!found.length) return names.length ? NONE : "AMC found no file in this folder that the AI may read.";
  const all = found.length === 1 ? "1 file." : `${found.length.toLocaleString("en")} files.`;
  return `${all}${found.length > SHOWN ? ` The first ${SHOWN} stand here. Type more of the name.` : ""}${
    more ? " AMC did not list every file of this folder." : ""}`;
}

/** Draws the helpers and the files that fit the letters in the search field. */
export function findFile(box, api) {
  const list = document.getElementById("c-names");
  if (!list || !box || list.dataset.ready === undefined) return;
  const wanted = box.value.trim().toLowerCase(), found = fitting(names, wanted), words = counted(found);
  const theirs = helpers.filter(({ name }) => name.toLowerCase().includes(wanted));
  const files = html`<p class="tiny">${words}</p>${found.slice(0, SHOWN).map((path) => {
    const cut = path.lastIndexOf("/");
    return line("file", path.slice(cut + 1), { act: "at-take", val: path, text: cut > 0 && path.slice(0, cut) });
  })}`;
  fill(list, theirs.length === 0 ? html`${files}${none && !wanted && html`<p class="tiny">${none}</p>`}` : html`<h2 class="menu-head">Your helpers</h2>${theirs.map(({ name, description }) =>
    line("agents", name, { act: "at-helper", val: name, text: description }))}${found.length > 0 && html`<h2 class="menu-head">Files of the folder</h2>${files}`}`);
  api.say(theirs.length === 0 ? words : `${theirs.length === 1 ? "1 helper" : `${theirs.length} helpers`}. ${found.length > 0 ? words : "No file."}`);
}

async function openList(api) {
  const button = document.querySelector('[data-act="add"]');
  // The pages of the tool programs stand below the files, or alone where the chat has no folder.
  const theirs = pageLines(api), pages = theirs.length > 0 && html`<h2 class="menu-head">Pages of your tool programs</h2>${theirs}`;
  if (!now(api.state).folder) {
    return menu(api, button, pages ? "What do you want to add?" : "A file of the folder", html`${pages}<p>${NO_FOLDER}</p>${btn("Choose a folder", { act: "may" })}`);
  }
  const mine = ++round;
  menu(api, button, "What do you want to add?", html`<input type="search" data-seek="file" placeholder="Find a file" aria-label="Find a file"
    autocomplete="off" spellcheck="false" autofocus><div id="c-names" class="pop-lines"><p class="tiny">AMC looks through the folder…</p></div>${pages}`);
  let failed = "";
  try {
    let theirKinds; // the files stand there without them too
    [{ files: names, more }, theirKinds] = await Promise.all([fileNames(now(api.state).folderCopy), kindsHere(api).catch(() => ({}))]);
    helpers = theirKinds.here ?? [];
    none = theirKinds.why || "";
  } catch (error) {
    failed = error?.code === "CHAT_PRIVATE" ? "Sign in on this computer to see the files of this folder." : error?.code === "COPY_GONE" ? error.message
      : "AMC could not read the names of the files.";
  }
  const list = document.getElementById("c-names");
  if (mine !== round || !list) return undefined;
  if (failed) {
    fill(list, html`<p>${failed}</p>${btn("Try again", { act: "at-again" })}`);
    return api.say(failed);
  }
  list.dataset.ready = "";
  const box = document.querySelector('[data-seek="file"]');
  if (helpers.length > 0) box.placeholder = box.ariaLabel = "Find a file or a helper";
  return findFile(box, api);
}

/** After each letter in the message: `@` at the start or behind a space opens the list. In an e-mail address it does not. */
export function atSign(event, box, api) {
  if (!event.data?.endsWith("@") || event.isComposing || api.state.ai?.helperId) return;
  const to = box.selectionStart;
  if (!/(?:^|\s)@$/.test(box.value.slice(0, to))) return;
  if (now(api.state).folder || pageLines(api).length > 0) {
    place = { from: to - 1, to };
    void openList(api);
  } else if (!told) {
    told = true; // somebody can write @Anna here, so one short note is enough
    api.toast(NO_FOLDER);
  }
}

/** Writes the place of a file, or the words that call a helper, where the @ stands. */
function putIn(words, api) {
  api.shut();
  const box = field(), { value } = box;
  // The words can have changed behind the box. Then the new ones go to their end.
  const { from, to } = place.to <= value.length && ["", "@"].includes(value.slice(place.from, place.to)) ? place : { from: value.length, to: value.length };
  const before = value.slice(0, from), after = value.slice(to), put = `${before && !/\s$/.test(before) ? " " : ""}${words}${/^\s/.test(after) ? "" : " "}`;
  const text = before + put + after, caret = before.length + put.length;
  write(text);
  keepDraft(api.state.open, text);
  api.set({ typed: text });
  box.focus();
  box.setSelectionRange(caret, caret);
}

export const atActs = {
  "at-list"(_, __, api) {
    const at = field().selectionEnd;
    place = { from: at, to: at };
    return openList(api);
  },
  "at-again": (_, __, api) => openList(api),
  "at-take": (path, _, api) => putIn(sign(path), api),
  "at-helper": (name, _, api) => putIn(`Use the helper ${name} for this:`, api) // as Settings copies them (preferences/parts/helpers.js)
};
