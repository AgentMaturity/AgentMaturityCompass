import { apiGet } from "./api.js";
import { keptSkillFile, reviewSkill } from "./keptSkill.js";
import { chatDraft, chats, read } from "./chat/server.js";
import { agentBrief } from "./chat/taskAddress.js";
import { turnsOf } from "./chat/turns.js";
import { when } from "./connections/facts.js";
import { fill, html } from "./look/html.js";
import { ico } from "./look/icons.js";
import { btn } from "./look/kit.js";
import { back, lede } from "./look/parts/facts.js";
import { change, get, loadMine, notice, unavailable, writes } from "./mine/common.js";
import { confirmSkill, takePassword } from "./skills/actions.js";
import { bodyOf, draftOf, issueWith, personal, slug } from "./skills/draft.js";
import { skillLink } from "./skills/facts.js";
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
  const people = users?.users?.flatMap(p => [p.username, p.fullName].filter(Boolean));
  return { skills: list?.skills ?? [], unchecked: !list, people: people ?? [], noPeople: !people,
    source, missing: !!id && !source, chats: id ? [] : undefined,
    draft: draftOf(source), user: me.userId };
});

function source(s) {
  if (s.source) return html`<div class="q-source"><div class="paper q-answer"><p class="q-by"><strong>${s.source.title}</strong>
    <span>${s.source.madeUp ? "Made-up data. No AI ran." : s.source.model}</span></p><pre>${s.source.say}</pre></div>
    ${s.blank && btn("Return to my draft", { act: "q-blank" })}</div>`;
  return html`<div class="q-source q-pick"><h2>Or start from an answer</h2>${btn("Open a chat", { to: "./chat" })}
    ${s.missing && html`<p>AMC could not open that answer. Write the steps here.</p>`}
    ${s.chats === undefined && html`<p role="status">Looking for your chats…</p>`}
    ${s.chats === null && html`<p>AMC could not read your chats.</p>`}
    <ul>${s.chats?.map((task, i) => html`<li style="--i:${i}"><button class="paper q-slip" type="button"
      data-act="q-from" data-val="${task.taskId}"><strong>${task.title || task.model || "Chat"}</strong>
      <span>${when(task.updatedAt, s.now)}</span></button></li>`)}</ul></div>`;
}

const value = (d, key) => key === "name" || key === "about" ? d[key] : d.steps[Number(key)];
const changed = (d, key, text) => key === "name" || key === "about" ? { ...d, [key]: text } :
  { ...d, steps: d.steps.map((t, i) => i === Number(key) ? text : t) };
const hit = (s, key) => personal(value(s.draft, key), s.people).find(h => !s.allowed?.[key]?.includes(h.at + ":" + h.word));
function warning(s, key) {
  const h = hit(s, key);
  return h ? html`${ico("alert", 18)}<strong>${h.reason} “${h.word}”</strong>
    <button type="button" data-act="q-cut" data-val="${key}">Take it out</button>
    <button type="button" data-act="q-leave" data-val="${key}">Leave it in</button>` : html``;
}

function field(s, key, label, example = "") {
  const text = value(s.draft, key);
  return html`<span class="q-edit"><span class="q-ghost" aria-hidden="true">${text}&nbsp;</span>
    <textarea id="q-${key}" data-q="${key}" name="${key}" aria-label="${label}" rows="1" placeholder="${example}"
      aria-describedby="q-w-${key}" ${key === "name" && html`maxlength="64"`}>${text}</textarea></span>`;
}
const command = name => slug(name) && "/" + slug(name);
const warn = (s, key) => html`<span class="q-spot" id="q-w-${key}" role="status">${warning(s, key)}</span>`;

function card(s) {
  return html`<article class="q-big q-draft"><div class="q-tab"><span class="q-label">Name</span>
    ${field(s, "name", "Name", "For example: Weekly note")}${ico("edit", 18)}</div><div class="paper q-paper"><h2 class="sr">The new card</h2>
    ${warn(s, "name")}<div class="q-field q-lead"><span class="q-label">Use this when</span>
      ${field(s, "about", "Use this when", "For example: I need my weekly note.")}${warn(s, "about")}</div>
    <p class="q-label">What to do, step by step.</p><ol class="q-lines">
    ${s.draft.steps.map((_, i) => html`<li class="q-field">${field(s, String(i), "Step " + (i + 1), i ? "Then…" : "For example: Read the notes I paste.")}
      ${s.draft.steps.length > 1 && html`<button type="button" class="icon-btn" data-act="q-less" data-val="${i}"
        aria-label="Take step ${i + 1} out">${ico("close", 18)}</button>`}${warn(s, String(i))}</li>`)}</ol>
    <button type="button" class="q-plus" data-act="q-more">${ico("plus")}Add a step</button>
    <details><summary>The exact file</summary><pre id="q-file">${keptSkillFile(bodyOf(s.draft))}</pre></details></div></article>`;
}

export function newView(s) {
  const fallback = unavailable(s, "Skills");
  if (fallback) return fallback;
  if (s.readOnly) return html`${lede("A new card.")}${notice(s)}${back("./skills", "Skills")}`;
  if (s.kept) return html`${back("./skills", "Skills")}<section data-lamp>
    ${lede("Kept.", s.kept.start ? "Type " + s.kept.start + " in a chat." : s.kept.why)}
    <div class="actions">${use(s.kept)}${btn("Read the skill", { to: skillLink(s.kept) })}</div>
    ${s.keptFrom && btn("Let an agent do this", { to: agentBrief(s.keptFrom.chat, s.keptFrom.agent), icon: "agents", quiet: true })}</section>`;
  return html`${s.source?.chat ? back("./chat?" + new URLSearchParams({ chat: s.source.chat, agent: s.source.agent || "default" }), "Back to the chat")
    : back("./skills", "Skills")}${notice(s)}
    ${s.source ? lede("These are the words of your chat.", "Change them, then keep them.", reviewSkill) :
      lede("A new card.", "Write what an AI should do.", "One step on each line. Any of your AIs can follow it.")}
    ${s.noPeople && html`<p>AMC could not check names against the people here.</p>`}
    ${s.unchecked && html`<p>AMC will check the name when you save.</p>`}
    <div class="q-stage q-make q-done"><i class="q-sun" data-lamp="1.2"></i><div class="q-bench ${!s.source && "q-blank"}">
      ${source(s)}${card(s)}</div><i class="q-rear"></i><section class="q-fixed" aria-label="Your decision">
      <div class="q-tell"><strong id="q-command">${command(s.draft.name)}</strong>
      <span>Check names, addresses and numbers. AMC cannot see everything. Keeping a skill also accepts it.</span>
      ${s.draft.steps.some(step => /\$\d{1,2}\b/.test(step)) && html`<span>AMC adds a backslash before amounts like $5 so the number stays in the text.</span>`}</div>
      ${btn("Review and keep", { act: "q-keep", go: true })}</section></div>`;
}

function update(api, patch, key) {
  if (api.state.busy) return;
  api.draw({ allowed: {}, ...patch });
  document.getElementById("q-" + key)?.focus();
}
function steps(api, start, remove, extra = []) {
  const d = api.state.draft;
  const list = [...d.steps.slice(0, start), ...extra, ...d.steps.slice(start + remove)];
  update(api, { draft: { ...d, steps: list } }, Math.max(0, start + extra.length - 1));
}
function check(s) {
  const error = issueWith(s.draft, s.skills);
  if (error) return error;
  const keys = ["name", "about", ...s.draft.steps.keys()].map(String);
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
    confirmSkill(api, "keep", slug(api.state.draft.name));
  },
  ...writes({
    "q-confirm": async (_, form, api) => {
      const password = takePassword(form);
      if (!password || api.state.reviewed !== api.state.draft || check(api.state)) {
        api.shut();
        return api.toast("It changed while you were reading. Open it again.");
      }
      if (api.state.retryAt > Date.now()) return api.toast("Wait before trying again.");
      const kept = await change(api, "skills", { ...bodyOf(api.state.reviewed), password }).catch(error => {
        if (error.retryAfterSeconds > 0) api.set({ retryAt: Date.now() + error.retryAfterSeconds * 1000 });
        throw error;
      });
      api.shut();
      const source = api.state.source;
      api.draw({ kept, keptFrom: source && { chat: source.chat, agent: source.agent }, draft: null, reviewed: null, blank: null, source: null });
    }
  })
};

export function mountForm(main, api) {
  if (api.state.draft && api.state.chats === undefined && !api.state.reading && !api.state.readOnly) {
    api.set({ reading: true });
    void chats().then(all => api.draw({ chats: all.filter(t => !t.trial && !t.queue).slice(0, 3) }), () => api.draw({ chats: null }));
  }
  for (const el of main.querySelectorAll("[data-q]")) {
    const key = el.dataset.q;
    el.oninput = () => {
      const { draft, allowed } = api.state;
      el.defaultValue = el.value;
      api.set({ draft: changed(draft, key, el.value), allowed: { ...allowed, [key]: [] } });
      el.previousElementSibling.textContent = el.value + "\u00a0";
      fill(document.getElementById("q-w-" + key), warning(api.state, key));
      document.getElementById("q-file").textContent = keptSkillFile(bodyOf(api.state.draft));
      document.getElementById("q-command").textContent = command(api.state.draft.name);
      if (/^\d+$/.test(key) && el.value.includes("\n")) steps(api, Number(key), 1, el.value.split("\n"));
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
