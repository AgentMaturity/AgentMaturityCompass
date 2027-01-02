import { apiGet } from "./api.js";
import { keptSkillFile, reviewSkill } from "./keptSkill.js";
import { chatDraft, chats, read } from "./chat/server.js";
import { agentBrief } from "./chat/taskAddress.js";
import { turnsOf } from "./chat/turns.js";
import { when } from "./connections/facts.js";
import { fill, html } from "./look/html.js";
import { ico } from "./look/icons.js";
import { btn } from "./look/kit.js";
import { back, facts, lede } from "./look/parts/facts.js";
import { words } from "./look/words.js";
import { change, get, loadMine, notice, problem, unavailable, writes } from "./mine/common.js";
import { confirmSkill, takePassword } from "./skills/actions.js";
import { blankName, bodyOf, draftFrom, draftOf, hasBlanks, issueWith, personal, slug } from "./skills/draft.js";
import { detailPath, skillLink, titleOf, topRows } from "./skills/facts.js";
import { use } from "./skills/view.js";

export function keepFromChat(chat, turn, agent = "default") {
  return "./skills?" + new URLSearchParams({ new: "1", chat, turn: String(turn), agent });
}

async function sourceOf(id, n) {
  const draft = await chatDraft(id);
  let say = draft.lastAnswer;
  // Older numbered links still refer to that answer, even if the chat has moved on.
  if (n !== null) {
    const { task, events } = await read(id);
    if (task.revision !== draft.revision || task.history?.status !== "authenticated") return null;
    const turns = turnsOf(events, task);
    const selected = turns.find(t => String(t.n) === n);
    if (!selected?.say) return null;
    if (selected !== turns.at(-1)) say = selected.say;
  }
  return { firstQuestion: draft.firstQuestion, lastAnswer: say, title: draft.firstQuestion, chat: id, say,
    agent: new URLSearchParams(globalThis.location?.search).get("agent") || "default" };
}

export const loadForm = params => ({ me }) => loadMine(me, "skills", async () => {
  const id = params.get("chat");
  const [list, users, source] = await Promise.all([
    get("skills").catch(() => null), apiGet("/users").catch(() => null),
    id ? sourceOf(id, params.get("turn")).catch(() => null) : null
  ]);
  const people = namesOf(users);
  return { skills: list?.skills ?? [], unchecked: !list, people: people ?? [], noPeople: !people,
    source, missing: !!id && !source, chats: id ? [] : undefined,
    draft: draftOf(source), user: me.userId };
});

const namesOf = users => users?.users?.flatMap(p => [p.username, p.fullName].filter(Boolean));

/** The words of a skill that stands there. They were read when somebody accepted it, so only new words are checked for names. */
export const loadEdit = (name, digest) => ({ me }) => loadMine(me, "skills", async () => {
  const [paper, list, users] = await Promise.all([get(detailPath(name, digest)), get("skills").catch(() => null), apiGet("/users").catch(() => null)]);
  const people = namesOf(users) ?? [], draft = paper.edit && draftFrom(name, paper.edit);
  const allowed = draft && Object.fromEntries([["about", draft.about], ...draft.steps.entries()].map(([key, text]) => [key, personal(text, people).map(h => h.at + ":" + h.word)]));
  return { edit: { ...paper.edit, of: paper.skill, top: paper.top }, draft, allowed, skills: list?.skills ?? [], people, noPeople: !users, chats: [], user: me.userId };
});
const ownName = s => s.edit?.own ? s.edit.of.name : "";
const wordsOf = s => ({ ...bodyOf(s.draft, s.edit?.blanks), ...(ownName(s) && { name: ownName(s) }) });

/** Beside the form of a skill that stands there. */
function stays({ edit }) {
  const others = edit.otherFiles === 0 ? "" : edit.otherFiles === 1 ? " Its other file comes along." : ` Its ${edit.otherFiles} other files come along.`;
  return html`<div class="q-source q-pick"><h2>${edit.own ? "What stays" : "The original stays"}</h2>
    <p>${edit.own ? "AMC keeps the version before. You can go back to it on the page Skills." : "AMC puts your copy into its own folder. A change of the original does not reach it." + others}</p>
    ${edit.own && edit.otherFiles > 0 && html`<p>${edit.otherFiles === 1 ? "Its other file stays" : `Its ${edit.otherFiles} other files stay`} as ${edit.otherFiles === 1 ? "it is" : "they are"}.</p>`}
    ${edit.top.length > 0 && html`<div class="pro"><h2>The lines at the top</h2>${facts(topRows(edit.top))}</div>`}</div>`;
}

function source(s) {
  if (s.edit) return stays(s);
  if (s.source) return html`<div class="q-source"><div class="paper q-answer"><p class="q-by"><strong data-named>${s.source.title}</strong>
    <span>${s.source.madeUp ? "Made-up data. No AI ran." : s.source.model}</span></p><div class="words">${words(s.source.say)}</div></div>
    ${s.blank && btn("Return to my draft", { act: "q-blank" })}</div>`;
  return html`<div class="q-source q-pick"><h2>Or start from an answer</h2>${btn("Open a chat", { to: "./chat" })}
    ${s.missing && html`<p>AMC could not open that answer. Write the steps here.</p>`}
    ${s.chats === undefined && html`<p role="status">Looking for your chats…</p>`}
    ${s.chats === null && html`<p>AMC could not read your chats.</p>`}
    <ul>${s.chats?.map((task, i) => html`<li style="--i:${i}"><button class="paper q-slip" type="button"
      data-act="q-from" data-val="${task.taskId}"><strong data-named>${task.title || task.model || "Chat"}</strong>
      <span>${when(task.updatedAt, s.now)}</span></button></li>`)}</ul></div>`;
}

const value = (d, key) => key === "name" || key === "about" ? d[key] : d.steps[Number(key)];
const changed = (d, key, text) => key === "name" || key === "about" ? { ...d, [key]: text } :
  { ...d, steps: d.steps.map((t, i) => i === Number(key) ? text : t) };
const hit = (s, key) => personal(value(s.draft, key), s.people).find(h => !s.allowed?.[key]?.includes(h.at + ":" + h.word));
function warning(s, key) {
  const h = hit(s, key);
  return h ? html`${ico("alert", 18)}<strong>${h.reason} “<bdi data-named>${h.word}</bdi>”</strong>
    <button type="button" data-act="q-cut" data-val="${key}">Take it out</button>
    ${/^\d+$/.test(key) && html`<button type="button" data-act="q-swap" data-val="${key}">Make it a blank</button>`}
    <button type="button" data-act="q-leave" data-val="${key}">Leave it in</button>` : html``;
}

/** A skill from a chat begins with the name of the chat and the first line of its question. */
const chatName = s => s.source && html` data-named`;

function field(s, key, label, example = "") {
  const text = value(s.draft, key);
  return html`<span class="q-edit"${["name", "about"].includes(key) && chatName(s)}><span class="q-ghost" aria-hidden="true">${text}&nbsp;</span>
    <textarea id="q-${key}" data-q="${key}" name="${key}" aria-label="${label}" rows="1" placeholder="${example}"
      aria-describedby="q-w-${key}" ${key === "name" && html`maxlength="64"`}>${text}</textarea></span>`;
}
const command = name => slug(name) && "/" + slug(name);
const warn = (s, key) => html`<span class="q-spot" id="q-w-${key}" role="status">${warning(s, key)}</span>`;

/** AMC makes the file of a skill that stands there, because only AMC knows its other lines. */
const fileOf = s => s.edit ? s.checked?.file ?? "One moment." : keptSkillFile(wordsOf(s));
const tryIt = s => html`<section class="q-try"><label for="q-typed"><strong>Try the blanks</strong> What you type after <bdi${chatName(s)}>${command(wordsOf(s).name) || "the name"}</bdi></label>
  <input id="q-typed" name="typed" type="text" maxlength="4096" autocomplete="off" aria-describedby="q-typed-help" placeholder="${wordsOf(s).blanks.map(blank => `[${blank}]`).join(" ")}" value="${s.typed ?? ""}">
  <p id="q-typed-help">Several words for one blank go in quotes. Without words, the text stays as it is written.</p>
  <h3>The AI then reads</h3><pre id="q-preview" role="status">${s.checked?.preview ?? s.draft.steps.join("\n")}</pre></section>`;

function card(s) {
  return html`<article class="q-big q-draft"><div class="q-tab"><span class="q-label">Name</span>
    ${ownName(s) ? html`<strong>${ownName(s)}</strong>` : html`${field(s, "name", "Name", "For example: Weekly note")}${ico("edit", 18)}`}</div><div class="paper q-paper"><h2 class="sr">${s.edit ? "The words of the skill" : "The new card"}</h2>
    ${!ownName(s) && warn(s, "name")}<div class="q-field q-lead"><span class="q-label">Use this when</span>
      ${field(s, "about", "Use this when", "For example: I need my weekly note.")}${warn(s, "about")}</div>
    <p class="q-label">${s.draft.whole ? "The whole text." : "What to do, step by step."}</p>
    ${s.draft.whole && s.source && html`<p class="q-hint">Does something change each time, such as a name or a date? Mark it, then press “Add a blank”.</p>`}<ol class="q-lines${s.draft.whole && " q-whole"}">
    ${s.draft.steps.map((_, i) => html`<li class="q-field">${field(s, String(i), s.draft.whole ? "The whole text" : "Step " + (i + 1), i ? "Then…" : "For example: Read the notes I paste.")}
      ${s.draft.steps.length > 1 && html`<button type="button" class="icon-btn" data-act="q-less" data-val="${i}"
        aria-label="Take step ${i + 1} out">${ico("close", 18)}</button>`}${warn(s, String(i))}</li>`)}</ol>
    ${!s.draft.whole && html`<button type="button" class="q-plus" data-act="q-more">${ico("plus")}Add a step</button>`}
    <button type="button" class="q-plus" data-act="q-hole">${ico("edit")}Add a blank</button>
    <p class="q-check" id="q-check" role="status">${s.checked?.problem}</p>
    ${hasBlanks(s.draft) && tryIt(s)}
    <details><summary>The exact file</summary><pre id="q-file"${chatName(s)}>${fileOf(s)}</pre></details></div></article>`;
}

export function newView(s) {
  const fallback = unavailable(s, "Skills");
  if (fallback) return fallback;
  if (s.edit && !s.kept && !(s.draft && s.edit.of.state === "ready")) return html`${back(skillLink(s.edit.of), titleOf(s.edit.of.name))}${lede("Not yet.", "Read and accept it first.", "Then you can change it, or make your own copy.")}`;
  if (s.readOnly) return html`${lede("A new card.")}${notice(s)}${back("./skills", "Skills")}`;
  if (s.kept) return html`${back("./skills", "Skills")}<section data-lamp>
    ${lede(s.saved ? "Saved." : "Kept.", s.kept.start ? "Type " + s.kept.start + " in a chat." : s.kept.why)}
    <div class="actions">${use(s.kept)}${btn("Read the skill", { to: skillLink(s.kept) })}</div>
    ${s.keptFrom && btn("Let an agent do this", { to: agentBrief(s.keptFrom.chat, s.keptFrom.agent), icon: "agents", quiet: true })}</section>`;
  return html`${s.edit ? back(skillLink(s.edit.of), titleOf(s.edit.of.name)) : s.source?.chat ? back("./chat?" + new URLSearchParams({ chat: s.source.chat, agent: s.source.agent || "default" }), "Back to the chat")
    : back("./skills", "Skills")}${notice(s)}
    ${s.edit ? lede(titleOf(s.edit.of.name) + ".", s.edit.own ? "Change its words." : "Make it your own.", "A blank is a gap in the text, such as the name of a customer. You fill it when you use the skill.") : s.source ? lede("These are the words of your chat.", "Change them, then keep them.", reviewSkill) :
      lede("A new card.", "Write what an AI should do.", "One step on each line. Any of your AIs can follow it.")}
    ${s.noPeople && html`<p>AMC could not check names against the people here.</p>`}
    ${s.unchecked && html`<p>AMC will check the name when you save.</p>`}
    <div class="q-stage q-make q-done"><i class="q-sun" data-lamp="1.2"></i><div class="q-bench ${!s.source && "q-blank"}">
      ${source(s)}${card(s)}</div><i class="q-rear"></i><section class="q-fixed" aria-label="Your decision">
      <div class="q-tell"><strong id="q-command"${chatName(s)}>${command(wordsOf(s).name)}</strong>
      <span>Check names, addresses and numbers. AMC cannot see everything. ${s.edit ? "Saving also accepts it." : "Keeping a skill also accepts it."}</span>
      ${s.edit?.numbered && html`<span>In this text, $0 and $1 are blanks with a number, and so is $5. For an amount, write \\$5.</span>`}
      ${!s.edit?.numbered && s.draft.steps.some(step => /\$\d{1,2}\b/.test(step)) && html`<span>AMC adds a backslash before amounts like $5 so the number stays in the text.</span>`}</div>
      ${btn(s.edit ? "Review and save" : "Review and keep", { act: "q-keep", go: true })}</section></div>`;
}

function update(api, patch, key, place = Infinity) {
  if (api.state.busy) return;
  api.draw({ allowed: {}, marked: null, ...patch });
  const el = document.getElementById("q-" + key), at = Math.min(place, el?.value.length ?? 0);
  el?.focus();
  el?.setSelectionRange(at, at);
}
/** Where a blank goes: over the marked words, where the person wrote last, or at the end. */
function placeOf({ draft, last = Infinity, marked }) {
  const at = Math.min(last, draft.steps.length - 1), end = draft.steps[at].length;
  const [from, to] = marked?.at === at && marked.to <= end ? [marked.from, marked.to] : [end, end];
  return { at, from, to };
}
function steps(api, start, remove, extra = []) {
  const d = api.state.draft;
  const list = [...d.steps.slice(0, start), ...extra, ...d.steps.slice(start + remove)];
  update(api, { draft: { ...d, steps: list } }, Math.max(0, start + extra.length - 1));
}
function check(s) {
  const error = issueWith(s.draft, s.skills, ownName(s));
  if (error) return error;
  const keys = [...(ownName(s) ? [] : ["name"]), "about", ...s.draft.steps.keys()].map(String);
  const key = keys.find(k => hit(s, k));
  if (key) {
    document.getElementById("q-" + key)?.focus();
    return "Decide whether to keep the marked words first.";
  }
}

export const draftActs = {
  "q-more": (_, b, api) => steps(api, api.state.draft.steps.length, 0, [""]),
  "q-less": (v, b, api) => steps(api, Number(v), 1),
  "q-cut": (v, b, api) => {
    const { draft } = api.state, h = hit(api.state, v), text = value(draft, v);
    update(api, { draft: changed(draft, v, text.slice(0, h.at) + text.slice(h.at + h.word.length).replace(/^,?\s*/, "")) }, v);
  },
  "q-leave": (v, b, api) => {
    const { allowed = {} } = api.state, h = hit(api.state, v);
    update(api, { allowed: { ...allowed, [v]: [...allowed[v] ?? [], h.at + ":" + h.word] } }, v);
  },
  "q-blank": (_, b, api) => update(api, { draft: api.state.blank, source: null, blank: null }, "name"),
  "q-from": async (id, _, api) => {
    const source = await sourceOf(id, null).catch(() => null);
    if (!source) return api.toast("AMC could not read an answer. Your draft is still here.");
    if (api.me && !api.state.source && !api.state.kept) update(api, { source, blank: api.state.draft, draft: draftOf(source) }, "name");
  },
  "q-keep": (_, b, api) => {
    const error = check(api.state);
    if (error) return api.toast(error, { stay: true });
    api.set({ reviewed: api.state.draft });
    confirmSkill(api, api.state.edit ? api.state.edit.own ? "changed" : "copied" : "keep", wordsOf(api.state).name);
  },
  "q-swap": (v, b, api) => {
    const h = hit(api.state, v);
    api.set({ last: Number(v), marked: { at: Number(v), from: h.at, to: h.at + h.word.length } });
    draftActs["q-hole"](v, b, api);
  },
  "q-hole": (_, b, api) => {
    const { at, from, to } = placeOf(api.state), over = api.state.draft.steps[at].slice(from, to).replace(/\s+/g, " ").trim();
    api.show(html`<h2 tabindex="-1">Add a blank</h2><p>${over ? `It takes the place of “${over.length > 60 ? over.slice(0, 60) + "…" : over}”.` : "It comes to the place where you wrote last."}</p>
    <form data-act="q-holed"><label class="field-in" for="q-hole-name">What goes in there</label><input id="q-hole-name" name="blank" type="text" maxlength="60" required autocomplete="off" placeholder="For example: customer">
    <div class="actions"><button type="submit" class="btn go">Add this blank</button>${btn("All words after the name", { act: "q-holed" })}</div></form>`, { label: "Add a blank", look: "ask" });
  },
  "q-holed": (_, form, api) => {
    const typed = form.elements?.blank?.value, name = typed === undefined ? "ARGUMENTS" : blankName(typed), { draft } = api.state;
    if (!name) return api.toast("Write a word with letters from A to Z.");
    const { at, from, to } = placeOf(api.state), step = draft.steps[at], before = step.slice(0, from), behind = step.slice(to);
    const until = `${before}${from === to && /\S$/.test(before) ? " " : ""}$${name}`;
    api.shut();
    update(api, { allowed: { ...api.state.allowed, [at]: [] }, draft: { ...draft, blanks: name === "ARGUMENTS" || draft.blanks?.includes(name) ? draft.blanks : [...draft.blanks ?? [], name],
      steps: draft.steps.with(at, `${until}${/^\w/.test(behind) ? " " : ""}${behind}`) } }, at, until.length);
  },
  ...writes({
    "q-confirm": async (_, form, api) => {
      const password = takePassword(form);
      if (!password || api.state.reviewed !== api.state.draft || check(api.state)) {
        api.shut();
        return api.toast("It changed while you were reading. Open it again.");
      }
      if (api.state.retryAt > Date.now()) return api.toast("Wait before trying again.");
      const { edit } = api.state, { name, ...words } = wordsOf(api.state);
      const kept = await (edit ? change(api, detailPath(edit.of.name) + "/text", { digest: edit.of.digest, ...words, ...(!edit.own && { as: name }), password })
        : change(api, "skills", { name, ...words, password })).catch(error => {
        if (error.retryAfterSeconds > 0) api.set({ retryAt: Date.now() + error.retryAfterSeconds * 1000 });
        throw error;
      });
      api.shut();
      const source = api.state.source;
      api.draw({ kept, saved: !!edit, keptFrom: source && { chat: source.chat, agent: source.agent }, draft: null, reviewed: null, blank: null, source: null });
    }
  })
};

/** AMC looks at the words a moment after the last key. It saves nothing. */
function look(api) {
  clearTimeout(api.state.looking);
  api.set({ looking: setTimeout(async () => {
    const { draft, edit, typed = "" } = api.state;
    if (!draft || !draft.about.trim() || !draft.steps.some(step => step.trim())) return;
    const { name, ...words } = wordsOf(api.state);
    const checked = await change(api, "skills/check", { name: name || "my-skill", ...words, typed, ...(edit && { from: { name: edit.of.name, digest: edit.of.digest } }) }).catch(error => ({ problem: edit ? problem(error) : "" }));
    if (api.state.draft !== draft || (api.state.typed ?? "") !== typed) return;
    api.set({ checked });
    const show = (id, text) => { const el = document.getElementById(id); if (el && text != null) el.textContent = text; };
    show("q-check", checked.problem ?? ""); show("q-preview", checked.preview);
    if (edit) show("q-file", checked.file);
  }, 600) });
}

export function mountForm(main, api) {
  if (api.state.draft && !api.state.readOnly && api.state.looked !== api.state.draft) { api.set({ looked: api.state.draft }); look(api); }
  const typed = main.querySelector("#q-typed");
  if (typed) typed.oninput = () => { api.set({ typed: typed.value }); look(api); };
  if (api.state.draft && api.state.chats === undefined && !api.state.reading && !api.state.readOnly) {
    api.set({ reading: true });
    void chats().then(all => api.draw({ chats: all.filter(t => !t.trial && !t.queue).slice(0, 3) }), () => api.draw({ chats: null }));
  }
  for (const el of main.querySelectorAll("[data-q]")) {
    const key = el.dataset.q;
    el.onfocus = () => { if (/^\d+$/.test(key)) api.set({ last: Number(key) }); };
    el.onblur = () => { if (/^\d+$/.test(key)) api.set({ marked: { at: Number(key), from: el.selectionStart, to: el.selectionEnd } }); };
    el.oninput = () => {
      const { draft, allowed } = api.state;
      el.defaultValue = el.value;
      api.set({ draft: changed(draft, key, el.value), allowed: { ...allowed, [key]: [] } });
      el.previousElementSibling.textContent = el.value + "\u00a0";
      fill(document.getElementById("q-w-" + key), warning(api.state, key));
      if (!api.state.edit) document.getElementById("q-file").textContent = fileOf(api.state);
      document.getElementById("q-command").textContent = command(wordsOf(api.state).name);
      look(api);
      if (!draft.whole && /^\d+$/.test(key) && el.value.includes("\n")) steps(api, Number(key), 1, el.value.split("\n"));
    };
    el.onkeydown = e => {
      if (e.isComposing) return;
      if (e.key === "Enter" && !/^\d+$/.test(key)) e.preventDefault();
      if (e.key === "Backspace" && !el.value && /^\d+$/.test(key) && api.state.draft.steps.length > 1) {
        e.preventDefault();
        steps(api, Number(key), 1);
      }
    };
  }
}
