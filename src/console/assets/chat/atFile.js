// `@` in a message: the files of the folder, to pick one. Only the place of the file goes into the words. The AI reads the file
// with its own tool, under the rules of the folder, and that step stands in the record.
import { fill, html } from "../look/html.js";
import { btn, line } from "../look/kit.js";
import { field, keepDraft, write } from "./bar.js";
import { now } from "./flow.js";
import { pageLines } from "./offers.js";
import { menu } from "./menus.js";
import { fileNames } from "./server.js";

const SHOWN = 50, NO_FOLDER = "This chat has no folder, so the AI cannot read files.";
const NONE = "No file with this name. AMC leaves out files with keys or passwords, files that .gitignore names, and folders such as node_modules and dist.";
let names = [], more = false, place = { from: 0, to: 0 }, round = 0, told = false;

/** The words on the sign: a name with a space stands in quotes. */
const sign = (path) => /\s/.test(path) ? `@"${path}"` : `@${path}`;

/** The files that fit, those with the letters in their own name first. The newest stand first in both parts. */
function fitting(all, typed) {
  const wanted = typed.trim().toLowerCase(), own = [], other = [];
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

/** Draws the files that fit the letters in the search field. */
export function findFile(box, api) {
  const list = document.getElementById("c-names");
  if (!list || !box || list.dataset.ready === undefined) return;
  const found = fitting(names, box.value), words = counted(found);
  fill(list, html`<p class="tiny">${words}</p>${found.slice(0, SHOWN).map((path) => {
    const cut = path.lastIndexOf("/");
    return line("file", path.slice(cut + 1), { act: "at-take", val: path, text: cut > 0 && path.slice(0, cut) });
  })}`);
  api.say(words);
}

async function openList(api) {
  const button = document.querySelector('[data-act="add"]');
  // The pages of the tool programs stand below the files, or alone where the chat has no folder.
  const theirs = pageLines(api), pages = theirs.length > 0 && html`<h2 class="menu-head">Pages of your tool programs</h2>${theirs}`;
  if (!now(api.state).folder) {
    return menu(api, button, pages ? "What do you want to add?" : "A file of the folder", html`${pages}<p class="c-group">${NO_FOLDER}</p>${btn("Choose a folder", { act: "may" })}`);
  }
  const mine = ++round;
  menu(api, button, "A file of the folder", html`<input type="search" data-seek="file" placeholder="Find a file" aria-label="Find a file"
    autocomplete="off" spellcheck="false" autofocus><div id="c-names" class="pop-lines"><p class="tiny">AMC looks through the folder…</p></div>${pages}`);
  let failed = "";
  try {
    ({ files: names, more } = await fileNames());
  } catch (error) {
    failed = error?.code === "CHAT_PRIVATE" ? "Sign in on this computer to see the files of this folder."
      : "AMC could not read the names of the files.";
  }
  const list = document.getElementById("c-names");
  if (mine !== round || !list) return undefined;
  if (failed) {
    fill(list, html`<p>${failed}</p>${btn("Try again", { act: "at-again" })}`);
    return api.say(failed);
  }
  list.dataset.ready = "";
  return findFile(document.querySelector('[data-seek="file"]'), api);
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

function take(path, _, api) {
  api.shut();
  const box = field(), { value } = box;
  // The words can have changed behind the box. Then the file goes to their end.
  const { from, to } = place.to <= value.length && ["", "@"].includes(value.slice(place.from, place.to)) ? place : { from: value.length, to: value.length };
  const before = value.slice(0, from), after = value.slice(to), put = `${before && !/\s$/.test(before) ? " " : ""}${sign(path)}${/^\s/.test(after) ? "" : " "}`;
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
  "at-take": take
};
