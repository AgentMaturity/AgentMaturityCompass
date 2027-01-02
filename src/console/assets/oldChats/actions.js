// What the page Old chats does. The files are read in this window: only the chats that a person ticks go to AMC.
import { apiNativeRequest } from "../api.js";
import { draft, keepDraft } from "../chat/bar.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { plainErrorText } from "../plainError.js";
import { carryOver, readOldChats } from "./read.js";
import { chats, ON_PAGE } from "./view.js";
import { chatTexts, isZip } from "./zip.js";

const PATH = "/api/v1/chats/brought", MOST_FILES = 2_000, MOST_FILE_BYTES = 200 * 1024 * 1024, MOST_SENT = 850_000, MOST_AT_ONCE = 200;
const read = path => apiNativeRequest(path, { signal: AbortSignal.timeout(60_000) });
const change = (api, path, body) => apiNativeRequest(path, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body, signal: AbortSignal.timeout(60_000) });
const asked = () => /^#([a-f0-9]{32})$/.exec(location.hash)?.[1] ?? null;
const keyOf = ({ program, source }) => `${program} ${source}`;

async function whatIsOpen() {
  const id = asked();
  return { one: id && await read(`${PATH}/${id}`) };
}
export const load = async () => ({ list: await read(PATH), ...await whatIsOpen(), bringing: location.hash === "#bring" });

/** Another address in this page: the list, one chat, or the way to bring more. */
export function mount(main, api) {
  main.onchange = ({ target }) => { if (target.dataset.tick) tick(target.dataset.tick, api); };
  const moved = () => void whatIsOpen().then(open => { api.draw({ ...open, bringing: location.hash === "#bring" }); scrollTo(0, 0); }, error => {
    if (error.status === 401 || error.code === "ACCOUNT_NEEDED") return location.reload();
    api.toast(wordsOf(error), { stay: true });
    history.replaceState(null, "", location.pathname + location.search);
    api.draw({ one: null, bringing: false });
  });
  addEventListener("hashchange", moved);
  return () => removeEventListener("hashchange", moved);
}
const wordsOf = error => /^OLD_CHAT/.test(error.code ?? "") ? error.message : plainErrorText(error);
/** A refusal in words. The end of a session goes on to the frame. */
const careful = act => async (value, control, api) => {
  try { await act(value, control, api); } catch (error) {
    if (error.status === 401 || error.code === "ACCOUNT_NEEDED") throw error;
    api.toast(wordsOf(error), { stay: true });
  }
};

/** Opens the window for choosing. A folder gives all files in it. */
function choose(api, folder) {
  const input = Object.assign(document.createElement("input"), { type: "file", multiple: true, webkitdirectory: folder, ...(!folder && { accept: ".jsonl,.json,.zip" }) });
  input.onchange = () => void look([...input.files], api);
  input.click();
}

/** The texts of a file that can hold chats. Of a ZIP file only the parts with chats are read. */
async function* textsOf(file) {
  if (isZip(file.name)) yield* chatTexts({ size: file.size, read: async (from, to) => new Uint8Array(await file.slice(from, to).arrayBuffer()) });
  else yield await file.text();
}

async function look(chosen, api) {
  const all = chosen.filter(file => isZip(file.name) || (/\.jsonl?$/i.test(file.name) && file.size <= MOST_FILE_BYTES)).sort((a, b) => b.lastModified - a.lastModified), files = all.slice(0, MOST_FILES);
  if (files.length === 0) return api.toast("There is no chat file. AMC reads files that end in .jsonl, .json or .zip.", { stay: true });
  const reading = { done: 0, of: files.length }, found = new Map();
  let problem = "";
  api.draw({ bringing: true, found: null, shown: ON_PAGE, reading });
  for (const [index, file] of files.entries()) {
    try {
      for await (const text of textsOf(file)) for (const one of readOldChats(text)) if (!found.has(keyOf(one))) found.set(keyOf(one), one);
    } catch (error) { problem ||= error.plain ? `“${file.name}”: ${error.plain}` : ""; } // the other files go on
    if (api.state.reading !== reading) return; // the person went away from this
    if (index % 20 === 19) {
      const place = document.getElementById("o-progress");
      if (place) place.textContent = `${index + 1} of ${files.length}`;
    }
  }
  if (found.size === 0) {
    api.draw({ reading: null });
    return api.toast(problem || "AMC found no chat in these files. See below what to choose.", { stay: true });
  }
  const here = new Map(api.state.list.chats.map(one => [`${one.program} ${one.at} ${one.turns}`, one])), titles = new Set(api.state.list.chats.map(({ program, title }) => `${program} ${title}`));
  const list = [...found.values()].sort((a, b) => b.at - a.at).map(one => ({ ...one, key: keyOf(one),
    here: here.has(`${one.program} ${one.at} ${one.turns.length}`) ? "same" : titles.has(`${one.program} ${one.title}`) ? "older" : null }));
  if (problem) api.toast(problem, { stay: true });
  api.draw({ reading: null, found: { chats: list, left: all.length - files.length }, picked: new Set(list.filter(one => one.here !== "same").map(({ key }) => key)) });
}

/** As many chats in one request as AMC takes. */
function* packs(list) {
  let pack = [], size = 0;
  for (const one of list) {
    const bytes = new TextEncoder().encode(JSON.stringify(one)).length;
    if (pack.length === MOST_AT_ONCE || (pack.length > 0 && size + bytes > MOST_SENT)) { yield pack; pack = []; size = 0; }
    pack.push(one); size += bytes;
  }
  if (pack.length > 0) yield pack;
}

async function take(_, button, api) {
  const { found, picked } = api.state;
  if (api.state.sending) return;
  api.draw({ sending: true });
  let done = 0;
  try {
    for (const pack of packs(found.chats.filter(({ key }) => picked.has(key)).map(({ key: _key, here: _here, ...one }) => one))) {
      await change(api, PATH, { chats: pack });
      done += pack.length;
    }
  } finally {
    // What came over stays, also when a later part failed.
    if (done > 0) api.set({ list: await read(PATH) });
    api.draw({ sending: false });
  }
  api.set({ found: null, picked: null, hits: null, wanted: "", shown: ON_PAGE });
  if (location.hash === "#bring") location.hash = ""; else api.draw({ bringing: false });
  api.toast(`${chats(done)} came over.`);
}

function tick(key, api) {
  const picked = new Set(api.state.picked);
  if (!picked.delete(key)) picked.add(key);
  api.draw({ picked });
}

const askToDelete = (api, title, text, val) => api.ask(title, text, html`${btn("Delete for good", { act: "o-gone", val })}${btn("Cancel", { act: "amc-shut" })}`);

export const oldChatsActs = {
  "o-folder": (_, b, api) => choose(api, true),
  "o-files": (_, b, api) => choose(api, false),
  "o-bring": (_, b, api) => { api.set({ found: null, reading: null }); location.hash = "bring"; },
  "o-stop": (_, b, api) => { api.set({ found: null, reading: null }); if (location.hash) location.hash = ""; else api.draw({ bringing: false }); },
  "o-more": (_, b, api) => api.draw({ shown: (api.state.shown ?? ON_PAGE) + ON_PAGE }),
  "o-all": (_, b, api) => api.draw({ hits: null, wanted: "", shown: ON_PAGE }),
  "o-tick-all": (_, b, api) => api.draw({ picked: new Set(api.state.picked.size > 0 ? [] : api.state.found.chats.map(({ key }) => key)) }),
  "o-delete": (id, b, api) => askToDelete(api, "Delete this old chat?", "Its words go from AMC for good. The file of the other program stays as it is.", id),
  "o-delete-all": (_, b, api) => askToDelete(api, `Delete ${api.state.list.chats.length === 1 ? "this old chat" : `all ${chats(api.state.list.chats.length)}`}?`, "Their words go from AMC for good. The files of the other programs stay as they are.", "all"),
  "o-go-on": (_, b, api) => {
    const { chat, turns } = api.state.one, page = location.pathname.replace(/\/old-chats(?:\.html)?$/, "/chat"), typed = draft("new", page), { words } = carryOver({ ...chat, turns });
    if (typed.trim() && !typed.startsWith("This is an earlier chat with ")) return api.toast("You began to write a new chat already. Send it or empty its field first. Then come back here.", { stay: true });
    keepDraft("new", words, page);
    location.href = "./chat?chat=new";
  },
  "o-find": careful(async (_, form, api) => {
    const wanted = form.elements.words.value.trim();
    api.draw({ wanted, shown: ON_PAGE, hits: wanted ? (await change(api, `${PATH}/search`, { words: wanted })).hits : null });
  }),
  "o-take": careful(take),
  "o-gone": careful(async (which, b, api) => {
    api.shut();
    const { deleted } = await change(api, `${PATH}/delete`, { confirmed: true, chats: which === "all" ? api.state.list.chats.map(({ id }) => id) : [which] });
    api.set({ list: await read(PATH), hits: null, wanted: "" });
    if (location.hash) location.hash = ""; else api.draw({});
    api.toast(`${chats(deleted)} deleted.`);
  })
};
