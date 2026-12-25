// Whole set-ups for chats under one name, on the page Agents (docs/HELPERS.md). The owner fills in a form, reads the entry
// as it will stand in the signed file, and signs it. AMC checks every value again (src/presets/presetForm.ts).
import { apiNativeRequest } from "./api.js";
import { companyOf, known, PROGRAMS, madeUp, modelOf, nameOf, offerOf, same } from "./chat/ais.js";
import { usable } from "./chat/flow.js";
import { modelsOf, options } from "./chat/server.js";
import { owner } from "./home/facts.js";
import { fill, html } from "./look/html.js";
import { btn } from "./look/kit.js";
import { change } from "./mine/common.js";
import { close } from "./self/parts.js";

const SETUPS = "setups";
const TOOLS = { ls: "See which files there are", glob: "Find files by their name", grep: "Search in files", "fs.read": "Read files", "fs.write": "Write files", "fs.edit": "Change files", bash: "Run commands", tool_search: "Find a tool by what it does",
  job_start: "Start a long command", job_list: "See its long commands", job_output: "Read what a long command says", job_kill: "Stop a long command" };
const ASKING = { default: "Before it changes something", untrusted: "Before every step", plan: "Never: it only reads and plans" };
const LEVELS = { off: "No thinking", low: "A little", medium: "Medium", high: "Hard", xhigh: "Very hard", max: "As hard as it can" };
const EMPTY = { name: "", about: "", words: "", provider: "", model: null, tools: "none", toolNames: null, asking: "default", maxSteps: null, settings: {} };

/** Everybody who chats can read the list. Without an account there is none. */
export async function readPresets(me) {
  if (me?.thisComputer || me?.userId === "local-demo") return {};
  try { return { presets: await apiNativeRequest(`/api/v1/${SETUPS}`) }; }
  catch (error) { if (error.status === 401) throw error; return { presets: null }; }
}

const row = ({ name, about, ...ai }, me) => html`<li class="row"><span class="row-main"><strong>${name}</strong>
    <span>${about !== name && `${about} `}<span class="tiny">${modelOf(known(ai))}${ai.tools === "workspace" && ", with the folder"}</span></span></span>
  <span class="actions">${btn(html`Start a chat<span class="sr"> with ${name}</span>`, { to: `./chat?chat=new&setup=${encodeURIComponent(name)}` })}
    ${owner(me) && html`${btn(html`Change<span class="sr"> ${name}</span>`, { act: "presets-change", val: name, quiet: true })}
      ${btn(html`Remove<span class="sr"> ${name}</span>`, { act: "presets-remove", val: name, quiet: true })}`}
    <span class="pro">${btn(html`Copy the command<span class="sr"> for ${name}</span>`, { act: "amc-copy", val: `amc chat --preset ${JSON.stringify(name)}`, icon: "copy", quiet: true })}</span></span></li>`;

export function presets({ me, presets: data, loading, invalid }) {
  if (loading || invalid || data === undefined || !me || !owner(me) && !data?.setups?.length) return html``;
  return html`<section class="a-page a-list a-presets"><div class="title-row"><div><h2>Set-ups for chats</h2>
      <p class="sub">An AI with your words, its tools and its limits, under one name.</p></div>
    ${owner(me) && data && !data.damaged && html`<div class="actions">${btn("New set-up", { act: "presets-new", icon: "plus" })}</div>`}</div>
    ${data ? data.damaged && html`<p><strong>No chat starts with a set-up here.</strong> ${data.damaged}</p>` : html`<p>AMC could not read the set-ups. Open this page again.</p>`}
    ${data?.setups.length > 0 && html`<ul>${data.setups.map(one => row(one, me))}</ul>`}
    ${owner(me) && data?.terminal.length > 0 && html`<p class="pro">Only for the terminal: ${data.terminal.join(", ")}</p>`}</section>`;
}

const field = (id, label, help, control) => html`<label for="${id}">${label}</label>${help && html`<small id="${id}-help">${help}</small>`}${control}`;
const pick = (name, value, on, words, more) => html`<label class="a-pick"><input type="checkbox" name="${name}" value="${value}"${on && html` checked`}><span>${words}${more && html`<small>${more}</small>`}</span></label>`;
const select = (id, name, chosen, choices) => html`<select id="${id}" name="${name}">${choices.map(([value, words]) => html`<option value="${value}"${value === chosen && html` selected`}>${words}</option>`)}</select>`;
const number = (id, name, value, max, more) => html`<input id="${id}" name="${name}" type="number" min="1" max="${max}" step="1" value="${value ?? ""}"${more}>`;

let form = null; // what the open form can offer: { before, can, ais }
let looked = null; // what the person looks at now, exactly as it is sent again to sign

/** Simple asks for four things. What Pro asks for stands there with what most people want. */
function draw({ before, can, ais }, one) {
  const { settings: { "chat.helpers": helps, "chat.helpers.may": mayDo = "read", "chat.helpers.at-once": atOnce = 3, "chat.helpers.minutes": minutes = 5, "chat.effort": effort = "" } } = one;
  const names = [...new Set([...can.scope.tools.map(({ name }) => name), ...(one.toolNames ?? [])])], at = ais.findIndex(ai => same(ai, one));
  return html`<form class="a-form" data-act="presets-look" autocomplete="off">
    <h2 tabindex="-1">${before ? before.name : "New set-up"}</h2>
    ${field("preset-name", "Name", "", html`<input id="preset-name" name="name" value="${one.name}" required maxlength="48" placeholder="Careful reader">`)}
    ${field("preset-words", "What the AI should know and do", "It reads this before every chat. Leave out keys and passwords.", html`<textarea id="preset-words" name="words" rows="6" maxlength="8000" aria-describedby="preset-words-help">${one.words}</textarea>`)}
    ${field("preset-ai", "AI", "", select("preset-ai", "ai", String(Math.max(at, 0)), ais.map((ai, index) => [String(index), `${modelOf(ai)}${madeUp(ai) || companyOf(ai) === modelOf(ai) ? "" : ` · ${companyOf(ai)}`}`])))}
    ${pick("folder", "yes", one.tools === "workspace", "It may use the folder of this workspace", can.scope.ready ? "" : "The folder is not ready to be used right now.")}
    <div class="pro">
      ${field("preset-about", "When to use it", "One line. People see it when they choose.", html`<input id="preset-about" name="about" value="${one.about === one.name ? "" : one.about}" maxlength="240" aria-describedby="preset-about-help">`)}
      ${field("preset-asking", "With the folder, it asks you", "", select("preset-asking", "asking", one.asking ?? "default", Object.entries(ASKING)))}
      ${names.length > 0 && html`<fieldset><legend>Tools with the folder</legend><small>All of them, or only the ones you choose. With only some of them it cannot have helpers.</small>
        ${names.map(name => pick("tools", name, one.toolNames?.includes(name) ?? true, TOOLS[name] ?? name))}</fieldset>`}
      ${field("preset-steps", "Most steps for one answer", "1 to 256. Empty: as the person who chats has it.", number("preset-steps", "steps", one.maxSteps, 256, html` aria-describedby="preset-steps-help"`))}
      ${field("preset-effort", "How hard it thinks", "", select("preset-effort", "effort", effort, [["", "As the person who chats has it"], ...Object.entries(LEVELS)]))}
      <fieldset><legend>Helpers</legend>${pick("helpers", "yes", helps === true, "It may send out helpers", "They need the folder, and all of its tools.")}
        ${field("preset-may", "Helpers may", "", select("preset-may", "may", mayDo, [["read", "Only read"], ["chat", "Do what the chat may do, and ask the same way"]]))}
        ${field("preset-once", "At the same time", "", number("preset-once", "atOnce", atOnce, 8, html` required`))}
        ${field("preset-minutes", "Minutes for each one", "", number("preset-minutes", "minutes", minutes, 59, html` required`))}</fieldset></div>
    <p id="preset-problem" role="alert"></p>
    <div class="actions"><button type="submit" class="btn go">Look at it</button>${close("Not now")}</div></form>`;
}

const count = text => text === "" || text === null ? null : Number(text);
function typed(control) {
  const data = new FormData(control), { provider, model } = form.ais[Number(data.get("ai"))], folder = data.has("folder");
  const tools = data.getAll("tools"), all = control.querySelectorAll("[name=tools]").length;
  return { name: data.get("name").trim(), about: data.get("about").trim(), words: data.get("words").trim(), provider, model: madeUp({ provider }) ? null : model, folder,
    // Simple shows none of these. Without the folder they mean nothing, so they do not stand in the way of taking it out.
    tools: !folder || tools.length === all ? null : tools, asking: folder ? data.get("asking") : "default",
    steps: count(data.get("steps")), effort: data.get("effort") || null,
    helpers: folder && data.has("helpers") ? { atOnce: Number(data.get("atOnce")), minutes: Number(data.get("minutes")), may: data.get("may") } : null, replaces: form.before?.name ?? null };
}

const yes = ({ words, folder, tools, asking, steps, effort, helpers, ...ai }) => html`<ul>
  <li>${madeUp(ai) ? "No AI runs. AMC makes up the answers." : `${modelOf(known(ai))} answers.`}${effort && ` How hard it thinks: ${LEVELS[effort].toLowerCase()}.`}</li>
  <li>${folder ? `It may use the folder${tools ? ` with ${tools.length} of its tools` : ""}. ${asking === "plan" ? "It only reads and plans." : `It asks you ${ASKING[asking].toLowerCase()}.`}` : "It gets no folder and no web."}</li>
  ${steps && html`<li>Up to ${steps} ${steps === 1 ? "step" : "steps"} for one answer.</li>`}
  ${helpers && html`<li>Up to ${helpers.atOnce} ${helpers.atOnce === 1 ? "helper" : "helpers"} at the same time. ${helpers.may === "read" ? "They only read." : "They may do what the chat may do, and ask the same way."}</li>`}
  ${words && html`<li>The AI reads your words before every chat.</li>`}</ul>`;

const review = ({ name, text, fingerprint }, setup, before) => html`<form class="a-form" data-act="presets-sign">
  <h2 tabindex="-1">Save ${name}?</h2>${yes(setup)}
  <p>Everybody who chats here can start a chat with it. A chat can be stricter than its set-up, not looser.</p>
  <p>It stands in the file <code>.amc/agents.yaml</code>, your words too. Whoever can read this folder can read them.</p>
  ${before && html`<p>Chats that began with the old one stay readable, and cannot go on.</p>`}
  <details><summary>The entry that you sign</summary><pre>${text}</pre><p class="tiny">Fingerprint of the list ${fingerprint}</p></details>
  <p id="preset-problem" role="alert"></p>
  <div class="actions"><button type="submit" class="btn go">Sign and save</button>${btn("Back to the form", { act: "presets-back" })}${close("Not now")}</div></form>`;

/** The words stay in the box, so the person can mend them. */
const say = (control, error) => { if (error.status === 401) throw error; fill(control.querySelector("#preset-problem"), html`${error.message}`); };

/** The AIs that this browser knows, the one of the set-up, and the usual one of each company with a key. */
async function choose(can, before) {
  const ais = usable(can).filter(ai => ai.model || madeUp(ai)), old = before && known(before);
  if (old && !ais.some(ai => same(ai, old))) ais.push(old);
  // A program on this computer is asked only when nothing else is there: it may be closed, and then the form waits for it.
  const none = ais.length === 0;
  const others = can.providers.filter(({ id, refused, credential }) => !refused && (credential?.configured || none && Object.hasOwn(PROGRAMS, id)) && !ais.some(ai => ai.provider === id));
  const found = await Promise.all(others.map(async ({ id: provider }) => {
    try { const { models, suggested } = await modelsOf(provider), one = models.find(({ id }) => id === suggested) ?? models[0]; return one && { provider, model: one.id, name: one.name }; }
    catch (error) { if (error?.status === 401) throw error; return null; } // its list is away now, and the others still stand here
  }));
  for (const { id, models, refused } of can.providers) if (!refused && models?.length && !ais.some(ai => ai.provider === id)) ais.push({ provider: id, model: models[0].id, name: models[0].name });
  return [...ais, ...found.filter(Boolean)];
}

async function open(api, before) {
  const can = await options(), ais = await choose(can, before);
  if (ais.length === 0) return api.ask("Connect an AI first", "A set-up needs an AI that can answer. Connect one, or start the program on this computer that holds yours.", btn("Connect an AI", { to: "./connect?what=ai", go: true }));
  form = { before, can, ais };
  return api.show(draw(form, before ?? { ...EMPTY, ...ais[0] , name: "", tools: can.scope.ready && offerOf(can, ais[0])?.tools !== false ? "workspace" : "none" }), { label: before?.name ?? "New set-up", look: "ask" });
}
const at = (api, name) => api.state.presets.setups.find(one => one.name === name);
/** The list changed meanwhile: the person sees it as it is now. */
const again = async (api, error) => { api.draw(await readPresets(api.me)); return api.toast(error.message, { stay: true }); };

export const presetActs = {
  "presets-new": (_, __, api) => open(api, null),
  "presets-change": (name, _, api) => open(api, at(api, name)),
  async "presets-look"(_, control, api) {
    const setup = typed(control), { seen } = api.state.presets;
    let look;
    try { look = await change(api, SETUPS, { seen, setup }); } catch (error) { return say(control, error); }
    looked = { seen, setup, approve: look.fingerprint };
    return api.show(review(look, setup, form.before), { label: `Save ${setup.name}?`, look: "ask" });
  },
  "presets-back"(_, __, api) {
    const { name, about, words, provider, model, folder, tools, asking, steps, effort, helpers } = looked.setup;
    api.show(draw(form, { name, about, words, provider, model, tools: folder ? "workspace" : "none", toolNames: tools, asking, maxSteps: steps, settings: { ...(effort && { "chat.effort": effort }),
      ...(helpers && { "chat.helpers": true, "chat.helpers.may": helpers.may, "chat.helpers.at-once": helpers.atOnce, "chat.helpers.minutes": helpers.minutes }) } }), { label: name, look: "ask" });
  },
  async "presets-sign"(_, control, api) {
    let data;
    try { data = await change(api, SETUPS, looked); } catch (error) { return say(control, error); }
    api.shut();
    api.draw({ presets: data });
    return api.toast(`Saved ${looked.setup.name}. ${nameOf(known(looked.setup))} answers in a chat with it.`);
  },
  "presets-remove": (name, _, api) => api.ask(`Remove ${name}?`, "Chats that began with it stay readable, and cannot go on.", html`${btn("Remove it", { act: "presets-gone", val: name })}${close("Not now")}`),
  async "presets-gone"(name, _, api) {
    let data;
    try { data = await change(api, `${SETUPS}/remove`, { seen: api.state.presets.seen, name }); } catch (error) { if (error.status !== 409) throw error; api.shut(); return again(api, error); }
    api.shut();
    api.draw({ presets: data });
    return api.toast(`Removed ${name}.`);
  }
};
