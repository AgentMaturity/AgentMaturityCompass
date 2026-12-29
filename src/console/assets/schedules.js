import { remember, same } from "./chat/ais.js";
import { options, read } from "./chat/server.js";
import { readAgents } from "./chat/setup.js";
import { turnsOf } from "./chat/turns.js";
import { keyActs } from "./folders/key.js";
import { start } from "./look/frame.js";
import { fill, html } from "./look/html.js";
import { btn } from "./look/kit.js";
import { openWays, wayActs } from "./look/parts/ways.js";
import { change, get, loadMine, problem, writes } from "./mine/common.js";
import { onReturn } from "./self/reads.js";
import { bodyOf, choices, costWords, fieldsOf, filesWords, promise, whenWords } from "./schedules/facts.js";
import { aiOptions, formView, listView, password } from "./schedules/view.js";

const query = new URLSearchParams(location.search), changing = query.get("change"), planning = query.get("new") === "1" || changing;

/** One question of the person's own chat with the AI that answered it, or null when AMC cannot read it. */
async function questionOf(id, turn) {
  const { task, events } = await read(id), found = turnsOf(events, task).find(({ n }) => String(n) === turn);
  return found?.you ? { words: found.you, folder: task.tools === "workspace", ai: { provider: found.provider ?? task.provider, model: found.model ?? task.model } } : null;
}

/** The questions, and beside them everything else that AMC does by itself. The second list never keeps the first one away. */
async function lists() {
  const [data, all] = await Promise.all([get("schedules"), get("schedules/all").catch(() => null)]);
  return { ...data, all };
}

const load = ({ me }) => loadMine(me, "schedules", async () => {
  const listed = await lists(), chat = query.get("chat"), agent = query.get("agent") || "default";
  const others = [agent, ...listed.plans?.map(({ agentId }) => agentId) ?? []].some(id => id !== "default");
  const data = { ...listed, ...(others && { agents: await readAgents(me) }) };
  if (!planning) return data;
  const plan = changing && data.plans.find(({ id }) => id === changing), question = chat ? await questionOf(chat, query.get("turn")).catch(() => null) : null;
  if (changing && !plan) return { ...data, result: "This plan is not here any more." };
  // A plan keeps its own AI at the head, also when AMC has no key for it now. The server says so when it is chosen.
  const ais = choices(data.ais, plan || null, question?.ai);
  const fields = fieldsOf(plan || null, question?.words ?? "", agent);
  // A question from a chat with this folder keeps its files. The tick stands there, and the password signs what it says.
  return { ...data, form: { fields: { ...fields, folder: fields.folder || Boolean(question?.folder) }, ais, digest: data.digest, missing: !!chat && !question, from: chat && "./chat?" + new URLSearchParams({ chat, agent }) } };
});

const planAt = (api, id) => api.state.plans.find(plan => plan.id === id);
const show = (api, data, result) => { api.draw({ ...data, form: null, pending: null, result }); };
const step = (api, id, what, more = {}) => change(api, "schedules/step", { id, what, digest: api.state.digest, ...more });
/** The button is busy until AMC answered. A refusal stands beside the words that it is about. */
const said = (id, error) => {
  if (error.status === 401 || error.code === "ACCOUNT_NEEDED") throw error;
  fill(document.getElementById(id), html`${problem(error)}`);
};
/** AMC checks everything before it looks at the password. So the first try goes without one, and only a plan that fits asks for it. */
async function ready(run, where) {
  try { await run(""); } catch (error) {
    if (error.code === "PASSWORD_NEEDED") return true;
    if (!where) throw error;
    said(where, error);
  }
  return false;
}

const acts = writes({
  async "p-save"(_, form, api) {
    fill(document.getElementById("p-problem"), html``);
    const data = new FormData(form), body = bodyOf(data, api.state.form), ai = api.state.form.ais[Number(data.get("ai"))];
    if (!await ready(word => change(api, "schedules", { ...body, password: word }), "p-problem")) return;
    api.set({ pending: { path: "schedules", body, done: "AMC signed the plan and switched it on." } });
    const { folder, usualSteps } = api.state.files, files = body.readsFolder && filesWords(folder, body.maxSteps ?? usualSteps);
    api.show(password("Sign this plan", [promise(body), costWords(ai), ...files ? [files] : [], "It then asks without you, for as long as AMC runs. You can pause it at any time."], "save", "Sign and switch on"), { label: "Sign this plan", look: "ask" });
  },
  async "p-go"(id, _, api) {
    const body = { id, what: "go-on", digest: api.state.digest }, plan = planAt(api, id);
    if (!await ready(() => change(api, "schedules/step", body))) return;
    api.set({ pending: { path: "schedules/step", body, done: "The plan goes on." } });
    api.show(password("Let it go on", [`${whenWords(plan)}.`, costWords(plan), ...plan.reads ? [filesWords(api.state.files.folder, plan.reads.maxSteps)] : []], "go-on", "Sign and go on"), { label: "Let it go on", look: "ask" });
  },
  async "p-sign"(_, form, api) {
    const field = form.elements.password, word = field.value, { path, body, done } = api.state.pending;
    field.value = "";
    fill(document.getElementById("p-wrong"), html``);
    let data;
    try { data = await change(api, path, { ...body, password: word }); } catch (error) { return said("p-wrong", error); }
    api.shut();
    history.replaceState(null, "", "./schedules");
    show(api, data, done);
  },
  async "p-pause"(id, _, api) { show(api, await step(api, id, "pause"), "Paused. It asks nothing until you press Go on."); },
  async "p-remove"(id, _, api) {
    const data = await step(api, id, "remove");
    api.shut();
    show(api, data, "Removed. The chats that it made stay.");
  },
  // These rows stand far down on the page, so a short message comes to the person instead of a line at the top.
  async "p-own-pause"(id, _, api) { api.draw({ all: await change(api, "schedules/all", { id, on: false }) }); api.toast("Paused."); },
  async "p-own-go"(id, _, api) { api.draw({ all: await change(api, "schedules/all", { id, on: true }) }); api.toast("It goes on."); },
  async "p-tests-pause"(id, _, api) {
    await change(api, `agents/${encodeURIComponent(id)}/tests-plan`, { what: "pause", seen: api.state.all.tests.seen });
    api.draw({ all: await get("schedules/all") });
    api.toast("Paused. Tests that run now go on to their end.");
  },
  async "p-start"(id, _, api) {
    await step(api, id, "start");
    show(api, await get("schedules"), "AMC asks now. The answer comes as a chat.");
  }
});
/** The sheet of the chat page: it lists what each company and program has, and connects one. The plan takes the AI only when it can answer alone. */
acts["p-other"] = async (_, button, api) => openWays(api, { can: await options(), title: "Which AI should answer the plan?", done: async chosen => {
  const { ais } = await get("schedules"), form = api.state.form;
  if (!ais.some(({ id }) => id === chosen.provider)) return fill(document.getElementById("p-problem"), html`This AI answers only while you are here. Choose an AI with a key, or one on this computer.`);
  const ai = remember(chosen, false), first = form.ais.length === 0;
  api.set({ form: { ...form, ais: [ai, ...form.ais.filter(one => !same(one, ai))] } });
  if (first) return api.draw();
  const field = document.getElementById("p-ai");
  fill(field, html`${aiOptions(api.state.form.ais)}`);
  field.dispatchEvent(new Event("change", { bubbles: true }));
  field.focus();
} });
acts["p-out"] = (id, _, api) => api.ask("Remove this plan?", "AMC then asks this question no more. The chats that it made stay.", btn("Remove it", { act: "p-remove", val: id }));

/** Shows the fields of the chosen kind only. A hidden field is switched off, so it neither asks for words nor sends any. */
function followForm(form, api) {
  const follow = () => {
    const kind = new FormData(form).get("kind");
    for (const part of form.querySelectorAll("[data-for]")) part.hidden = part.disabled = !part.dataset.for.split(" ").includes(kind);
    const data = new FormData(form);
    const { files } = api.state, help = form.querySelector("#p-folder-help");
    fill(form.querySelector("#p-cost"), html`${costWords(api.state.form.ais[Number(data.get("ai"))])}`);
    if (help) fill(help, html`${filesWords(files.folder, data.get("maxSteps") || files.usualSteps)}`);
    fill(form.querySelector("#p-sum"), html`${promise(bodyOf(data, api.state.form))}`);
  };
  follow();
  form.addEventListener("change", follow);
}

function mount(main, api) {
  const form = main.querySelector(".p-form");
  if (form) return followForm(form, api);
  if (!api.state.plans) return;
  const again = async () => {
    if (document.hidden || api.state.busy || document.querySelector("dialog[open]")) { timer = setTimeout(again, 5000); return; }
    const before = api.state;
    try {
      const data = await lists();
      if (api.state === before) return api.draw({ ...data, result: "" }); // else the person did something meanwhile, and that answer is newer
    } catch { /* The next look comes by itself. */ }
    timer = setTimeout(again, 30_000);
  };
  // While a plan asks, its answer is near. Otherwise the page looks again when the next time has come.
  const next = Math.min(...api.state.plans.filter(plan => plan.state === "on" && plan.next).map(plan => plan.next - Date.now()));
  let timer = setTimeout(again, api.state.plans.some(({ state }) => state === "asking") ? 4000 : Math.min(Math.max(next + 5000, 5000), 300_000));
  const stop = onReturn(api, async (_, safe) => { const data = await lists(); if (safe()) api.draw({ ...data, result: "" }); });
  return () => { clearTimeout(timer); stop?.(); };
}

void start({ page: "schedules", title: "Schedules", place: "", load, render: s => s.form ? formView(s) : listView(s), acts: { ...wayActs, ...keyActs({ after: async api => api.draw(await load(api)) }), ...acts }, mount });
