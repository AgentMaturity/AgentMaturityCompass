// Skills from somewhere else: from an address in two steps (look, then take), or from a folder of this computer. And one skill as a file.
import { apiNativeRequest } from "../api.js";
import { quiet } from "../look/boxes.js";
import { fill, html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { back, facts, lede } from "../look/parts/facts.js";
import { change, get, loadMine, notice, unavailable, writes } from "../mine/common.js";
import { field } from "../plugins/add.js";
import { hostOf, many, short } from "../plugins/facts.js";
import { detailPath, skillLink, titleOf } from "./facts.js";
import { takePassword } from "./actions.js";
import { secret } from "./view.js";

const MOST_CHOSEN = 50, MOST_BYTES = 700_000, MOST_FILES = 256;
const TOO_MUCH = "This is more than AMC takes at once. Take a folder of up to 256 files and 700 KB.";
// The list is only read here to know that this person may do it, before they type anything.
export const loadTake = way => ({ me }) => loadMine(me, "skills", async () => { await get("skills"); return { way, typed: { address: "", version: "", folder: "" }, chosen: [] }; });

const form = ({ typed }) => html`${lede("Take a skill from an address.", "Where is it?", "AMC asks only the address that you type. It starts nothing from there, and every skill waits until you read it.")}
  <form class="p-form" data-act="t-look">
    ${field("t-address", "address", "Address", typed.address, "It begins with https://. Best is the link to the skill's folder.", true)}
    ${field("t-version", "version", "Version", typed.version, "The whole commit, 40 letters and digits. Leave it empty when the link names it.")}
    ${field("t-folder", "folder", "Folder", typed.folder, "Only if AMC should look in one part, for example skills/letter.")}
    <div class="actions"><button type="submit" class="btn go">Look at it</button></div></form>`;

const words = one => html`<strong>${one.name}</strong><span>${one.why || one.about}</span>${one.folder && html`<small>${one.folder}</small>`}`;
const row = (one, i, chosen) => one.why ? html`<li><span class="t-none"></span><div>${words(one)}</div></li>`
  : html`<li><input type="checkbox" id="t-${i}" data-folder="${one.folder}"${chosen.includes(one.folder) && html` checked`}><label for="t-${i}">${words(one)}</label></li>`;
const choice = n => html`${btn("Change the address", { act: "t-back" })}${n > 0 && btn(n > 1 ? `Take these ${n}` : "Take it", { act: "t-take", go: true })}`;
function found({ found: one, chosen }) {
  const fit = one.skills.filter(skill => !skill.why).length;
  return html`${lede(one.skills.length + one.more === 1 ? "There is one skill." : `There are ${one.skills.length + one.more} skills.`, fit === 0 ? "AMC can take none of them." : fit === 1 ? "Take it?" : "Which ones?")}
    ${facts([["Address", one.address], ["Computer that answers", one.host], ["Version", one.version], one.folder && ["Folder", one.folder]])}
    <ul class="t-list" id="t-list" aria-label="Skills at this address">${one.skills.map((skill, i) => row(skill, i, chosen))}</ul>
    ${one.more > 0 && html`<p class="soft">And ${one.more} more. Name a folder to see them.</p>`}
    ${fit === 0 ? html`<div class="actions">${btn("Change the address", { act: "t-back" })}</div>` : html`<section class="pane p-decide"><div><h2>Tick what you want</h2><p>AMC fetches exactly this version once more and copies that into its own folder. No AI uses it before you accept it.</p></div>
      <div class="actions" id="t-choice">${choice(chosen.length)}</div></section>`}`;
}

const chosenFolder = folder => folder && html`<section class="pane p-decide"><div><h2>${folder.name}</h2><p>${many(folder.files.length, "file")}. ${folder.hidden > 0 && `AMC leaves ${many(folder.hidden, "hidden file")} there.`}</p></div>
    <div class="actions">${btn("Take it", { act: "t-folder", go: true })}</div></section>`;
const pick = ({ folder }) => html`${lede("Take a skill from a folder.", "Which one?", "A skill is a folder with a file SKILL.md in it. AMC copies it, and the copy waits until you read it.")}
  <div class="p-form"><label class="field-in" for="t-pick"><span>Folder</span><input id="t-pick" type="file" webkitdirectory aria-describedby="t-pick-hint">
    <small id="t-pick-hint">Your browser may ask whether you want to upload it. The files go to AMC on this computer and nowhere else.</small></label>
  <label class="field-in" for="t-one"><span>Or a single file</span><input id="t-one" type="file" accept=".md,text/markdown" aria-describedby="t-one-hint">
    <small id="t-one-hint">A skill that somebody sent you as SKILL.md.</small></label></div>
  <div id="t-chosen">${chosenFolder(folder)}</div>`;

const done = ({ done: { taken, left, counts } }) => html`${lede(taken.length === 0 ? "Nothing came along." : taken.length === 1 ? `${titleOf(taken[0].name)} is here.` : `${taken.length} skills are here.`, taken.length > 0 && "Now read what came.", taken.length > 0 && counts)}
  ${taken.some(one => one.notes.length > 0) && html`<section><h2>Look at this first</h2><ul class="t-list">${taken.filter(one => one.notes.length > 0).map(one => html`<li><span class="t-none"></span><div><strong>${one.name}</strong>${one.notes.map(note => html`<span>${note}</span>`)}</div></li>`)}</ul></section>`}
  ${left.length > 0 && html`<section><h2>Stays there</h2>${facts(left.map(one => [one.name, one.why]))}</section>`}
  <div class="actions" data-lamp>${btn(taken.length === 1 ? "Read it" : "Open Skills", { to: taken.length === 1 ? skillLink(taken[0]) : "./skills", go: true })}</div>`;

export function takeView(s) {
  const fallback = unavailable(s, "Skills");
  if (fallback) return fallback;
  const way = back("./skills", "Skills");
  if (s.readOnly) return html`${way}${notice(s)}${lede("Take a skill.", "Not now.")}`;
  if (s.fetching) return html`${way}${lede("One moment.", s.way === "folder" ? "AMC copies the files." : "AMC fetches the files.", s.way !== "folder" && "This can take up to two minutes.")}`;
  return html`${way}${s.done ? done(s) : s.way === "folder" ? pick(s) : s.found ? found(s) : form(s)}`;
}

const ask = (api, box) => api.show(box, { label: "Confirm your decision", look: "ask" });
const toTop = () => { scrollTo(0, 0); document.querySelector("#main h1")?.focus(); };
/** Git may need two minutes, so this waits longer than the other steps. */
async function step(api, path, body) {
  api.shut();
  quiet();
  api.draw({ fetching: true });
  try { return await apiNativeRequest("/api/v1/skills/" + path, { body, method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, signal: AbortSignal.timeout(300000) }); }
  catch (error) { api.draw({ fetching: false }); throw error; }
}

export const takeActs = {
  "t-look": (_, form, api) => {
    const { address, version, folder } = form.elements, typed = { address: address.value.trim(), version: version.value.trim(), folder: folder.value.trim() };
    api.set({ typed });
    if (!typed.address.startsWith("https://") || !hostOf(typed.address)) return api.toast("AMC needs an address that begins with https://.", { stay: true });
    if (!/(?:^|[/ ])[0-9a-f]{40}(?:$|[/ ?#])/i.test(`${typed.address} ${typed.version}`)) return api.toast("AMC needs the exact version, 40 letters and digits. On GitHub, open the folder and press the key y: the link then holds it.", { stay: true });
    quiet(); // what was wrong in a try before this one
    ask(api, html`<h2 tabindex="-1">Ask ${hostOf(typed.address)}</h2>${facts([["Address", typed.address], typed.version && ["Version", typed.version], typed.folder && ["Folder", typed.folder]])}
      <p>AMC writes down that you asked, then it fetches the files.</p>${secret("t-looked", "", "Fetch it")}`);
  },
  "t-back": (_, b, api) => { api.draw({ found: null }); toTop(); },
  "t-take": (_, b, api) => {
    const { found: one, chosen } = api.state, names = one.skills.filter(skill => chosen.includes(skill.folder)).map(skill => skill.name);
    if (names.length > MOST_CHOSEN) return api.toast(`Take at most ${MOST_CHOSEN} at once.`, { stay: true });
    if (names.length > 0) ask(api, html`<h2 tabindex="-1">Take ${names.length === 1 ? names[0] : `these ${names.length} skills`}</h2>${names.length > 1 && html`<p class="q-names">${names.join(", ")}</p>`}
      ${facts([["From", one.address], ["Version", short(one.version)]])}${secret("t-taken", "", "Take it")}`);
  },
  "t-folder": (_, b, api) => ask(api, html`<h2 tabindex="-1">Take ${api.state.folder.name}</h2><p>AMC copies ${many(api.state.folder.files.length, "file")} into its own folder. No AI uses them before you accept them.</p>${secret("t-copied", "", "Take it")}`),
  ...writes({
    "t-looked": async (_, form, api) => {
      const password = takePassword(form);
      if (!password) return;
      const one = await step(api, "look", { ...api.state.typed, password }), fit = one.skills.filter(skill => !skill.why);
      api.draw({ fetching: false, found: one, chosen: fit.length === 1 ? [fit[0].folder] : [] });
      toTop();
    },
    "t-taken": async (_, form, api) => {
      const password = takePassword(form), { found: one, chosen } = api.state;
      if (!password) return;
      const result = await step(api, "take", { address: one.address, version: one.version, folder: one.folder, chosen, password });
      api.draw({ fetching: false, found: null, done: result });
      toTop();
    },
    "t-copied": async (_, form, api) => {
      const password = takePassword(form), { name, files } = api.state.folder;
      if (!password) return;
      const result = await step(api, "folder", { folder: name, files: await Promise.all(files.map(async ({ path, file }) => ({ path, content: await base64(file) }))), password });
      api.draw({ fetching: false, folder: null, done: result });
      toTop();
    }
  })
};

/** @param {Blob} file */
const base64 = file => new Promise((done, failed) => {
  const reader = new FileReader();
  reader.onload = () => done(String(reader.result).split(",")[1] ?? "");
  reader.onerror = () => failed(Object.assign(new Error("Your browser could not read a file of this folder. Nothing was changed."), { code: "SKILL_FOLDER" }));
  reader.readAsDataURL(file);
});

/** Files whose name begins with a dot hold settings and keys of other programs. The browser does not even read them. */
const isHidden = path => path.split("/").some(part => part.startsWith("."));
/** Only this part is drawn anew, so the field above still says what was chosen. */
function showFolder(folder, api) {
  api.set({ folder });
  fill(document.getElementById("t-chosen"), chosenFolder(folder));
}
function chooseFolder(list, api) {
  const all = [...list].map(file => ({ file, whole: file.webkitRelativePath })), name = all[0]?.whole.split("/")[0];
  if (!name) return;
  const mine = all.map(({ file, whole }) => ({ file, path: whole.slice(name.length + 1) })), files = mine.filter(one => !isHidden(one.path));
  const mains = files.filter(one => /(?:^|\/)SKILL\.md$/.test(one.path));
  if (!files.some(one => one.path === "SKILL.md")) {
    return api.toast(mains.length > 0 ? `This folder holds ${many(mains.length, "skill")}. Choose the folder of one, for example ${mains[0].path.split("/").slice(0, -1).join("/")}.` : "There is no file SKILL.md in this folder.", { stay: true });
  }
  if (files.length > MOST_FILES || files.reduce((sum, one) => sum + one.file.size, 0) > MOST_BYTES) return api.toast(TOO_MUCH, { stay: true });
  quiet();
  showFolder({ name, files, hidden: mine.length - files.length }, api);
}
function chooseFile([file], api) {
  if (!file) return;
  if (file.size > MOST_BYTES) return api.toast(TOO_MUCH, { stay: true });
  quiet();
  const name = file.name.replace(/\.[^.]*$/, "");
  showFolder({ name: name === "SKILL" ? "skill" : name, files: [{ path: "SKILL.md", file }], hidden: 0 }, api);
}

export function watchTake(main, api) {
  const folder = main.querySelector("#t-pick"), one = main.querySelector("#t-one"), list = main.querySelector("#t-list");
  if (folder) folder.onchange = () => chooseFolder(folder.files, api);
  if (one) one.onchange = () => chooseFile(one.files, api);
  if (list) list.onchange = () => {
    const chosen = [...list.querySelectorAll("input:checked")].map(box => box.dataset.folder);
    api.set({ chosen });
    fill(document.getElementById("t-choice"), choice(chosen.length));
  };
}

/** One skill as a file. What looks like a person's address is said before the file is saved. */
async function give(sure, api) {
  const { name, digest } = api.state.paper.skill, { file, warnings, content } = await change(api, detailPath(name) + "/file", { digest, sure });
  if (content === null) {
    return api.show(html`<h2 tabindex="-1">Look at these places first</h2><ul>${warnings.map(one => html`<li>${one}</li>`)}</ul>
      <div class="actions">${btn("Save it as it is", { act: "t-gave", go: true })}${btn("Not now", { act: "amc-shut" })}</div>`, { label: "Save it as a file", look: "ask" });
  }
  api.shut();
  const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(content), sign => sign.charCodeAt(0))], { type: file.endsWith(".zip") ? "application/zip" : "text/markdown" }));
  Object.assign(document.createElement("a"), { download: file, href: url }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  api.toast(`${file} is saved. Whoever gets it opens Skills, then “Take one from a folder”.`);
}
export const giveActs = writes({ "t-give": (_, b, api) => give(false, api), "t-gave": (_, b, api) => give(true, api) });
