// What this folder tells the AI: the instruction files in the order in which an AI gets them, why one does not count, and
// one of them open to read or to change. The server decides which files these are; the page only sends their names back.
import { draft, keepDraft } from "./chat/bar.js";
import { start } from "./look/frame.js";
import { html } from "./look/html.js";
import { ico } from "./look/icons.js";
import { btn, cmd } from "./look/kit.js";
import { facts, lede, points, toFolders } from "./look/parts/facts.js";
import { change, get, loadMine, notice, unavailable, writes } from "./mine/common.js";

const PAGE = "folder-instructions", TITLE = "What this folder tells the AI";
const FOR = { "AGENTS.md": "For everybody who works in this folder.", "AGENTS.local.md": "For this copy of the folder. It wins over the shared files." };
const STATES = { counts: "Counts", waits: "Waits", "left-out": "Left out", "too-long": "Too long", "no-room": "No room", same: "Same text", unreadable: "Cannot be read" };
const kb = (bytes) => `${Math.ceil(bytes / 1024)} KB`;
const read = (name) => get(`instructions/file?name=${encodeURIComponent(name)}`);

/** A second name of a file that counts is not left out: the AI gets its words. A rule for some files only waits for one of them. */
const isOut = ({ state }) => !["counts", "same", "waits"].includes(state);
/** An owner may leave out what an AI gets. AMC's own rules always go along. */
const hasSwitch = (one, s) => s.owner && !s.readOnly && !one.always && ["counts", "waits", "left-out"].includes(one.state) && !one.sameAs;

/* ---- drawing ---- */

/** The text of the organisation, word for word. It stands above the files, because every AI gets it first. */
const ofOrganisation = ({ list: { organisation } }) => organisation && html`<section class="pane f-org" aria-labelledby="f-org"><h2 id="f-org">Your organisation tells every AI this</h2>
  <p>Every AI on this computer reads it first, in every folder. Where a file of the folder says something else, this text counts. Whoever looks after this computer wrote it, and nobody can change it here.</p>
  <pre class="f-text" tabindex="0" dir="auto" aria-label="The text of your organisation">${organisation}</pre></section>`;

/** What the numbers say together, as the two sentences of the headline. */
function headline({ list: { above: higher, files, trusted } }) {
  const taken = higher.filter(({ state }) => state === "counts").length, counts = files.filter(({ state }) => state === "counts").length + taken, out = files.filter(isOut).length;
  if (files.length + taken === 0) return ["This folder tells the AI nothing yet.", ""];
  if (!trusted) return ["This folder has instructions.", "They do not count yet."];
  return [counts === 1 ? "One file tells the AI how to work here." : `${counts || "No"} files tell the AI how to work here.`,
    out > 0 && (out === 1 ? "One does not count." : `${out} do not count.`)];
}

const inside = (one, s) => html`<li class="f-in"><button type="button" class="f-row" data-act="f-open" data-val="${one.name}"
  aria-current="${String(s.file?.name === one.name)}"${!s.owner && html` disabled`}>${ico("file", 18)}<span><strong>${one.name}</strong>
  <small>${kb(one.bytes)}, comes along with it</small></span></button></li>`;

function row(one, s) {
  const out = isOut(one);
  return html`<li class="${out && "is-out"}"><button type="button" class="f-row" data-act="f-open" data-val="${one.name}"
    aria-current="${String(s.file?.name === one.name)}"${!s.owner && html` disabled`}>${ico(out ? "alert" : one.state === "same" ? "copy" : "file")}
    <span><strong>${one.name}</strong><small>${one.why ?? [kb(one.bytes), FOR[one.name]].filter(Boolean).join(". ")}</small></span>
    ${!hasSwitch(one, s) && html`<em class="chip ${out && "wait"}">${one.always ? "Always counts" : one.state === "counts" && !s.list.trusted ? "Waits" : STATES[one.state]}</em>`}</button>
    ${hasSwitch(one, s) && html`<button type="button" class="s-sw" role="switch" id="f-on-${one.name}" data-act="f-switch" data-val="${one.name}"
      aria-checked="${String(one.state !== "left-out")}" aria-label="${one.name} counts"><i></i>${one.state === "left-out" ? "Left out" : s.list.trusted ? "Counts" : "Will count"}</button>`}
    ${one.notes.map(note => html`<p class="f-note">${ico("alert", 18)}<span>${note}</span></p>`)}
    ${one.sha256 && html`<p class="f-sum mono tiny pro">SHA-256 ${one.sha256}</p>`}
    ${one.takesIn.length > 0 && html`<ul>${one.takesIn.map(taken => inside(taken, s))}</ul>`}</li>`;
}

/** Files above this folder in the same repository: off until an owner read one and switched it on. */
function above(s) {
  const { list } = s;
  if (list.above.length === 0) return "";
  const can = (one) => s.owner && !s.readOnly && (one.state === "counts" ||
    (["off", "new", "changed"].includes(one.state) && s.file?.name === one.name && s.file.sha256 === one.sha256));
  return html`<section class="f-above"><h2>From above this folder</h2>
    <p class="soft">This folder is a part of a larger repository. These files lie above it. Read one, then switch it on when it should count here too. The files of this folder win over it.</p>
    <ol class="f-list">${list.above.map(one => { const on = one.state === "counts"; return html`<li class="${!on && "is-out"}"><button type="button" class="f-row" data-act="f-open" data-val="${one.name}"
      aria-current="${String(s.file?.name === one.name)}"${(!s.owner || !one.sha256) && html` disabled`}>${ico(one.state === "changed" ? "alert" : "file")}
      <span><strong>${one.name.slice(one.name.lastIndexOf("../") + 3)}</strong><small>In <bdi data-named>${one.folder}</bdi>. ${one.why ?? `${kb(one.bytes)}.`}</small></span>
      ${!can(one) && html`<em class="chip ${!on && "wait"}">${on ? list.trusted ? "Counts" : "Waits" : "Off"}</em>`}</button>
      ${can(one) && html`<button type="button" class="s-sw" role="switch" id="f-on-${one.name}" data-act="f-switch" data-val="${one.name}" data-sum="${one.sha256}"
        aria-checked="${String(on)}" aria-label="${one.name} counts"><i></i>${!on ? "Off" : list.trusted ? "Counts" : "Will count"}</button>`}
      ${one.notes.map(note => html`<p class="f-note">${ico("alert", 18)}<span>${note}</span></p>`)}
      ${one.sha256 && html`<p class="f-sum mono tiny pro">SHA-256 ${one.sha256}</p>`}</li>`; })}</ol></section>`;
}

const first = (s) => s.owner && !s.readOnly && s.list.first.length > 0 && html`<section class="f-first"><h2>${s.list.files.length ? "Write one more" : "Write the first one"}</h2>
  <ul>${s.list.first.map(name => html`<li><button type="button" class="f-row" data-act="f-open" data-val="${name}">${ico("plus")}
    <span><strong>${name}</strong><small>${FOR[name]}</small></span></button></li>`)}${s.list.first.includes("AGENTS.md") && html`<li><button type="button" class="f-row" data-act="f-ai">${ico("chat")}
    <span><strong>Let an AI write AGENTS.md</strong><small>Opens a chat that works in this folder, with the task /init in it. Nothing goes out before you send it.</small></span></button></li>`}</ul></section>`;

/** One field for each part that a person may change. AMC's own part stands between them and is no field. */
const field = (name, part, label, text, rows) => html`<label class="sr" for="f-${part}-${name}">${label}</label>
  <textarea class="f-text mono" id="f-${part}-${name}" name="${part}" rows="${rows}" spellcheck="false">${"\n"}${text}</textarea>`;

function paper(s) {
  const { file, list, readOnly } = s, outside = file?.name.startsWith("../");
  if (!file) return html`<section class="pane f-paper f-none"><p>${s.owner ? list.files.length > 0 ? "Choose a file to read it here." : "Choose a name on the left and write what an AI should know here." : "Only an owner opens and changes these files, at the computer where AMC runs."}</p></section>`;
  const write = file.changeable && !readOnly, behind = file.after.trim() !== "";
  const amc = file.amc && html`<figure class="f-amc"><figcaption>${ico("lock", 16)}<span>AMC wrote this part. Run <code>amc guide</code> to change it.</span></figcaption><pre class="mono">${file.amc}</pre></figure>`;
  return html`<section class="pane f-paper" data-lamp><h2 tabindex="-1" id="f-name">${file.name}</h2>
    <p class="soft">${outside ? "It lies above this folder. Change it there." : !file.changeable ? "You can read this file here. Change it in the folder itself." : file.sha256 === null
      ? `This file does not exist yet. ${FOR[file.name]}` : FOR[file.name] ?? "Every AI that works in this folder reads it."}</p>
    ${write ? html`<form data-act="f-save">${field(file.name, "before", `The words of ${file.name}`, file.before, behind || file.amc ? 12 : 22)}${amc}
      ${behind && field(file.name, "after", "The words behind the part of AMC", file.after, 8)}
      <div class="actions"><button type="submit" class="btn go">${file.sha256 === null ? "Write this file" : "Save"}</button>
        ${btn("Close it", { act: "f-close", quiet: true })}<span class="tiny">At most ${kb(list.limits.fileBytes)}. No keys and no passwords.</span></div>
      ${s.result && html`<p class="f-done" data-result role="status">${s.result}</p>`}</form>`
    : html`<pre class="f-text mono" tabindex="0" aria-label="${file.name}">${file.before}</pre>${amc}${behind && html`<pre class="f-text mono">${file.after}</pre>`}`}</section>`;
}

const forPro = ({ list }) => html`<section class="pro f-more"><h2>The details</h2>${facts([
  ["AMC looks for", list.searched.join(", ")],
  ["Limits", `${kb(list.limits.fileBytes)} for one file, ${kb(list.limits.allBytes)} for all files together`],
  ["In subfolders", "The same names count there as soon as an AI opens a file in that folder. This list shows the top folder only. Rule files count in the top folder only."]])}
  ${list.findings.length > 0 && html`<h3>What amc harness audit says</h3>${points(list.findings)}`}
  ${cmd("amc instructions", "The same list in the terminal")}</section>`;

function render(s) {
  const fallback = unavailable(s, TITLE);
  if (fallback) return fallback;
  const { list } = s;
  return html`${notice({ readOnly: s.readOnly })}${lede(...headline(s), list.files.length > 0 ? "An AI that works here reads these files before your question. When two of them disagree, the lower one wins."
      : "An AI that works here reads such a file before your question, for example how to test and what to leave alone.")}
    ${!list.trusted && [...list.files, ...list.above].length > 0 && html`<section class="pane f-trust"><h2>Decide about this folder</h2>
      <p>${list.why} Read the files first. An owner who agrees with them trusts the folder on the page Folders.</p>${s.owner && !s.readOnly && btn("Open Folders", { to: toFolders(), go: true })}</section>`}
    ${list.switchesBroken && html`<p class="f-broken" role="alert">${ico("alert", 20)}<span>AMC could not verify the list. Local files count again. Files above this folder stay off.</span></p>`}
    ${ofOrganisation(s)}
    <div class="f-desk"><div>${list.files.length > 0 && html`<h2 class="sr">The files</h2><ol class="f-list">${list.files.map(one => row(one, s))}</ol>`}${above(s)}${first(s)}</div>
      ${paper(s)}</div>${forPro(s)}`;
}

/* ---- what the presses do ---- */

const plain = (text) => text.replace(/\r\n?/g, "\n");
const typed = (part) => document.querySelector(`.f-paper textarea[name="${part}"]`);
const unsaved = ({ file }) => Boolean(file) && ["before", "after"].some(part => typed(part) && typed(part).value !== plain(file[part]));

let selection = 0;
async function open(api, name) {
  if (unsaved(api.state)) {
    api.toast(`Save ${api.state.file.name} first, or close it without saving.`, { stay: true });
    return;
  }
  const request = ++selection, { me } = api;
  const file = await read(name);
  if (!me || api.me !== me || request !== selection || api.state.busy || unsaved(api.state)) return;
  api.draw({ file, result: "" });
  document.getElementById("f-name")?.focus();
}

/** The ready task `/init` (src/skills/ready/texts.ts) in a new chat with this folder. The person reads it there and sends it. */
function letAiWrite(_, button, api) {
  const page = location.pathname.replace(/\/folder-instructions(?:\.html)?$/, "/chat");
  if (unsaved(api.state)) return api.toast(`Save ${api.state.file.name} first, or close it without saving.`, { stay: true });
  if (!["", "/init "].includes(draft("new", page))) return api.toast("Words of yours wait in a new chat already. Send them or take them out first.", { stay: true });
  keepDraft("new", "/init ", page);
  location.assign("./chat?chat=new&folder=1");
}

const acts = {
  "f-ai": letAiWrite,
  "f-close": (_, button, api) => { selection++; api.draw({ file: null, result: "" }); },
  ...writes({
    "f-save": async (_, form, api) => {
      const { file } = api.state, { before, after } = form.elements;
      const text = before.value + (file.amc ?? "") + (after?.value ?? file.after);
      if (api.state.result) api.draw({ result: "" }); // of the save before this one
      const { file: saved, ...list } = await change(api, "instructions/file", { name: file.name, text, sha256: file.sha256 }, "PUT");
      if (!api.me) return;
      const one = list.files.find(({ name }) => name === file.name);
      api.draw({ list, file: saved, at: Date.now(), result: !list.trusted ? "Saved. It counts once this folder is trusted."
        : one?.state === "counts" ? "Saved. It counts from the next step on, in open chats too." : `Saved. ${one?.why ?? ""}` });
    },
    "f-switch": async (name, button, api) => {
      const counts = button.getAttribute("aria-checked") !== "true", { sum } = button.dataset;
      if (counts && name.startsWith("../") && (!sum || api.state.file?.name !== name || api.state.file.sha256 !== sum)) return;
      const list = await change(api, "instructions/counts", { name, counts, ...(sum && { sha256: sum }) }, "PUT");
      if (!api.me) return;
      api.draw({ list, result: "" });
      api.toast(counts ? list.trusted ? `${name} counts from the next step on.` : `${name} counts once this folder is trusted.` : `${name} is left out. No AI gets it from the next step on.`);
    }
  }),
  "f-open": async (name, _, api) => {
    if (api.state.busy) return;
    try { await open(api, name); } catch (error) { api.toast(error.message, { stay: true }); }
  }
};

async function load({ me }) {
  const s = await loadMine(me, PAGE, async () => ({ list: await get("instructions") }));
  if (!s.list) return s;
  const owner = Boolean(me.roles?.includes("OWNER")), last = s.list.files.findLast(({ state }) => state === "counts");
  // The file that wins is open already. Somewhere else than at the computer of AMC even an owner reads only the list.
  const file = owner && last ? await read(last.name).catch(() => null) : null;
  return { ...s, owner: owner && (!last || file !== null), file };
}

void start({ page: PAGE, title: TITLE, place: "", render, acts, load });
