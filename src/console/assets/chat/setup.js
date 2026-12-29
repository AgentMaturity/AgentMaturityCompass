import { chosen } from "../choices.js";
import { greetingName } from "../home/facts.js";
import { read, readGreeting } from "../home/read.js";
import { fill, html } from "../look/html.js";
import { ALONE_TEXT_BYTES, composeNativeTaskInput, nativeTaskMediaCapabilities } from "../nativeTaskSubmission.js";
import { providerLabel, RUN_SUGGESTIONS } from "../nativeTasksView.js";
import { refused, whyRefused } from "../look/parts/aiRules.js";
import { earlierFolder, reviewWorking } from "../self/parts.js";
import { modelOf, noFolderHere, offerOf, whyOlder } from "./ais.js";
import { field, keepDraft, write } from "./bar.js";
import { withWhole } from "./forThisChat.js";
import { keepChoices, staying } from "./kept.js";
import { agent, agentName, chatLocation } from "./taskAddress.js";
import { fitTo } from "./tune.js";
import { ofSetup, pickedTools, planned, toolGroups, toolPicker } from "./toolPick.js";
import { over } from "./turns.js";
import { noWays, talkFirst } from "./ways.js";
import { changesLink } from "./workView.js";

/** Work that AMC leads, or the chat of an agent that somebody made. */
export const led = task => Boolean(task.queue || task.trial || task.pendingLeaseRetirement || task.pendingExampleStart || task.agentId && task.agentId !== "default");
export const withWork = task => Boolean(task && !task.helperId && !task.terminal && (task.tools === "workspace" || led(task)));

/** A chat that only searches with the service of the workspace. For AMC it is work with one tool, and it opens no file. */
const searches = task => task?.tools === "workspace" && task.toolNames?.length === 1 && task.toolNames[0] === "web_search";
export const onWeb = task => task?.tools === "web" || searches(task);
/** The rules under which a new chat with this AI searches with that service, or null: the AI company searches itself, or nobody does. */
export const searchRules = (can, ai, web) => web && webAccess(can, ai).service ? can.scope.digest : null;

// Older Studio versions report the same missing rule through the terminal command.
export function workingRules({ can, agent: id }, accessShown = false) {
  if (can?.earlier) return html`${earlierFolder} ${!accessShown && can.earlier} ${reviewWorking(can.owner, id)}`;
  const message = can?.scope?.message;
  if (can?.scope?.ready || !message?.includes("amc firewall enable")) return "";
  return html`AMC has no working rules here yet, so an AI cannot use files in this folder.
    ${reviewWorking(can.owner, id)} ${can.owner && html`<a href="./house-rules">House rules</a>`}
    <span class="pro">${message}</span>`;
}

/** On a new chat keep any other notice, but show the folder warning only once. */
export function chatNotice(state) {
  const { can, notice, chat, sent, ai } = state;
  if (notice && notice === can?.scope?.message) return workingRules(state) || notice;
  if (chat || sent || ai?.helperId || !can?.earlier) return notice;
  return html`${notice && html`${notice} `}${workingRules(state)}`;
}

const allowed = (can, task, check) => can.validation?.ready && can.scope.ready
  && can.scope.tools.some(t => t.name === check.requiredTool) && (!task?.toolNames || task.toolNames.includes(check.requiredTool));

/** `view`: the chat, or the choices for a new one, so that the text names the number that counts there.
 *  @param {{ task?: { tools: string, settings?: Record<string, unknown> }, tune?: Record<string, unknown> }} [view] */
export function webAccess(can, ai, { task, tune } = {}) {
  const web = offerOf(can, ai)?.web;
  const available = web?.available === true && !can.executionBlocked;
  const message = can.executionBlocked ? can.boundary || "AMC cannot start work here."
    : web?.message || (ai ? "This AI cannot search the web here." : "Choose an AI to see if it can search.");
  const most = web?.most ?? 3, id = "web.searches";
  const wanted = Number(tune?.[id] ?? (task?.tools === "web" ? task.settings?.[id] : chosen(id)) ?? 3), count = Math.min(wanted, most);
  const limit = `Up to ${count} ${count === 1 ? "search" : "searches"} for each answer.${wanted > most ? " The workspace allows no more." : ""}`;
  if (available && web.service) return { available, service: true, text: message };
  const closed = web?.closed > 0 && `An owner closed ${web.closed} ${web.closed === 1 ? "site" : "sites"} for every search.`;
  // The sentence of AMC ends with the place where an owner sets the search up (src/tools/webSearchService.ts).
  return { available, text: available ? [message, limit, closed, web.cost].filter(Boolean).join(" ") : message, ...(!available && message.includes("under Web search") && { place: "./integrations?view=ais#web-search" }) };
}

/** The web in a chat with this AI. null: wanted, and this AI cannot search. The next AI may be able to. */
export const webFor = (can, ai, wanted) => wanted && (webAccess(can, ai).available || null);
/** The same in a new chat, as the person usually wants it. */
export const usualWeb = (can, ai) => webFor(can, ai, chosen("ai.web") === true);

export function checkWeb(api, ai) {
  const { can, web, chat } = api.state, { available } = webAccess(can, ai);
  if (web === null && !chat && available) api.set({ web: true });
  if (!web || available) return;
  api.set({ web: chat ? false : usualWeb(can, ai) });
  api.toast("This AI cannot search here. Only this chat is selected.");
}

/** AMC was closed since the last answer, and this chat may use a folder. Nothing hinders it: the next question starts it again. */
export const RESTS = "This chat rests. When you send, AMC checks its record first.";

export function setupProblem(view) {
  const { can, ai, folder, web = onWeb(view.chat?.task), work = false, chat, settings, files, stale, changing, pending, readOnly, resuming = false } = view;
  if (!can) return "";
  if (readOnly) return "Only an operator or owner can send messages.";
  if (pending) return "Refresh status before sending.";
  const task = chat?.task, offer = offerOf(can, ai);
  if (offer?.refused === "rules") return whyRefused(offer);
  const pin = task?.validationSelection ?? settings?.validation;
  if (stale) return "Refresh the chat before sending.";
  if (changing || view.heldQuestion) return "One moment. AMC is getting this chat ready.";
  if (over(task)) return "This chat is read-only.";
  if (task?.copyGone) return `The copy ${task.folderCopy} is gone, so this chat cannot go on. Start a new chat.`;
  if (task?.recovery?.state === "interrupted" && !resuming) return task.recovery.message;
  // An answer that failed leaves the program of the chat open. The next message starts it anew, with every check of a chat that rests
  // (`wake` in src/studio/nativeTaskWake.ts).
  const open = task?.state === "idle" || task?.state === "failed" && Boolean(task.runtimeStopsAt);
  if (task && !resuming && (folder || work || withWork(task)) && !["starting", "running", "cancel-requested"].includes(task.state)
      && (!open || task.history?.status !== "authenticated"))
    return task.resumeBlockedReason || (task.canResume ? setupProblem({ ...view, resuming: true }) || RESTS : "Use More to check the record.");
  if (can.executionBlocked) return can.boundary || "AMC cannot start work here.";
  if (web) {
    const access = webAccess(can, ai);
    if (!access.available) return access.text + " Choose Only this chat, or start a new chat.";
  }
  if (folder || task?.tools === "workspace") {
    if (!can.scope.ready || can.demo || (task?.toolsDigest ?? folder) !== can.scope.digest)
      return web ? "The rules for the search changed. Start a new chat for the web." : planned(can) && !can.scope.tools.length ? `${can.scope.message} Start a new chat to go on.` : "The folder permissions changed. Review the settings in a new chat.";
    if (offer?.tools === false) return web ? "This AI cannot search here. Choose another one." : "Choose an AI that can use a folder.";
    if (ai && noFolderHere(ai)) return `This chat uses OpenAI's older way, and ${modelOf(ai)} cannot use a folder there. ${whyOlder(can, ai) ? "Choose another AI." : "Start a new chat."}`;
    if (pin && (!can.validation?.ready || can.validation.configSha256 !== pin.configSha256
      || !pin.checkIds.every(id => can.validation.checks.some(c => c.id === id && allowed(can, task, c)))))
      return "The checks changed. Review them in a new chat.";
  }
  if (!task && settings?.detached && (!can.detachedAvailable || files.length)) return "Background work takes text only.";
  if (offer?.credential?.configured === false && !offer.local) return offer.credential.problem ?? `Configure ${offer.credential.ref || "the key"} in Connections.`;
  return "";
}

export const folderRule = "Normally the AI can read and list files without asking, but it asks before changes. "
  + "A small change needs one yes, and your yes counts. Deleting and moving files need two other people unless House rules allow one. Who has to say yes to a command stands in ";

/** What a set-up says in the place of the usual rule. */
const ASKING = { untrusted: "This set-up asks you before every step.", plan: "This set-up only reads and plans. It changes nothing." };

function permissions({ scope, limits, shell, earlier, stricter }, folder, task, tune, setup, settings, picker = "") {
  if (!folder) return html`<p>Only this chat. The AI cannot open files in the folder.</p>`;
  if (!scope.ready || task && task.toolsDigest !== scope.digest)
    return html`<p>Folder permissions changed. Start a new chat to review them.</p>`;
  const copy = task ? task.folderCopy : settings?.folderCopy;
  if (task?.copyGone) return ""; // its line in the box says so
  if (copy) return html`<p>The AI works in <strong>${copy}</strong>, a copy of the folder. ${earlier ? "The earlier rules apply there too." : stricter ? "The same stricter rules apply there." : "It reads and changes files there and asks you as usual."} It runs no commands, tool programs or helpers.</p>
    ${task && html`<p><a class="link" href="${changesLink(task)}">Take its changes over, or remove the copy</a></p>`}`;
  const actions = toolGroups(scope.tools, task ? task.toolNames : settings?.toolNames ?? setup?.toolNames).map(({ label }) => label);
  const chosen = { ...setup?.settings, ...task?.settings, ...tune };
  if (chosen["chat.helpers"]) actions.push(chosen["chat.helpers.may"] === "chat" ? "Send out helpers that may do the same, and ask you the same way" : "Send out helpers that read");
  const asking = ASKING[setup?.asking];
  const rule = asking ? asking + " Who has to say yes stands in " : earlier ? "The earlier rules limit these tools. " : stricter ? "Stricter rules limit these tools. " : folderRule;
  return html`<p>${rule}<a class="link" href="./ai-rules">What an AI may do</a>.</p>
    ${actions.length > 0 && html`<ul class="${picker && "simple-only"}">${actions.map((label) => html`<li>${label}</li>`)}</ul>`}
    ${scope.planned ? html`<p>The Setup of this agent names these tools. Its chats get no others.</p>` : !scope.tools.some(t => t.name === "bash") && html`<p>Commands are off in this folder. <a class="link" href="./ai-rules">Switch them on</a></p>`}
    ${shell?.unconfined && html`<p>Commands can also reach files outside this folder.</p>`}
    <p>${task && `Up to ${task.maxSteps} ${task.maxSteps === 1 ? "step" : "steps"} per answer.`}
    ${limits.turnTimeoutMs && `The AI has ${limits.turnTimeoutMs / 60000} minutes to work, excluding time waiting for permission.`}</p>`;
}

/** @param {{ tune?: Record<string, unknown>, [more: string]: any }} view `tune`: what the person chose for this chat, undefined while nothing was. */
export function folderOptions({ can, task, setup = null, settings = {}, tune, ai, files, web = false, folder = !web }) {
  const { scope, validation: checks, limits } = can, pin = task?.validationSelection ?? settings.validation;
  const chosen = task ? task.toolNames : settings.toolNames ?? setup?.toolNames, tools = scope.tools.filter(t => !chosen || chosen.includes(t.name));
  const copy = task ? task.folderCopy : settings.folderCopy, picker = folder && !copy && (!task || task.toolsDigest === scope.digest) && toolPicker(ofSetup(can, setup), task, settings);
  return html`<form data-act="settings" data-config="${checks?.configSha256}" class="c-work c-settings">
    ${web ? html`<p>${webAccess(can, ai, { task, tune }).text}</p>` : permissions(can, folder, task, tune ?? {}, setup, settings, picker)}
    <div class="pro">${picker}
    ${folder && !copy && html`<fieldset><legend>Check the work with</legend><p>${checks?.message || "AMC offers no checks here."}</p>
    ${checks?.checks.map(c => html`<label><input id="check-${c.id}" name="check" type="checkbox" value="${c.id}"
      ${(task || !allowed(can, task, c)) && html` disabled`}${pin?.checkIds.includes(c.id) && html` checked`}>
      ${c.title} · Needs ${c.requiredTool === "fs.read" ? "file access" : "permission to run commands"}</label>`)}
    ${pin && html`<p class="pro">${pin.checkIds.join(", ")} · ${pin.configSha256}</p>`}
    ${pin && pin.configSha256 !== checks?.configSha256 && html`<p>The checks changed. Start a new chat to use them.</p>`}</fieldset>`}
    ${!task && !web && !copy && can.detachedAvailable && html`<label><input type="checkbox" name="detached" id="nativeTaskDetached"
      ${settings.detached && html` checked`}${files.length > 0 && html` disabled`}> Keep working after I leave</label>
      <p>Use made-up text only. Leave AMC running. It saves the request, waits for permission and closes when done.
      A rule that your own yes is enough does not count there.
      After a break it may ask the AI for a summary. Each request can cost money.</p>`}</div>
    ${!task && !copy && (folder || !web && can.detachedAvailable) && html`<div class="pro"><p class="c-wrong" role="alert"></p><button class="btn" type="submit">Use these settings</button></div>`}
    <div class="pro">${folder && html`<p>${scope.message} ${can.shell?.reason}</p>`}
    <details><summary>Permissions and limits</summary><p>${can.boundary}</p>
      ${web ? "The web." : !folder ? "Only this chat." : task && task.toolsDigest !== scope.digest ? "Permissions changed. Start a new chat to use the new permissions."
        : tools.map(t => html`<p>${t.name} · ${t.actionClass}</p><pre>${JSON.stringify(t, null, 2)}</pre>`)}
      <pre>${JSON.stringify(limits, null, 2)}</pre></details></div></form>`;
}

export function taskSetup({ can, ai, tune = undefined, agent: id, agents = /** @type {{ agentId: string, agentName?: string }[]} */ ([]), folder = false, web = false, setup = null, settings = {} }) {
  const offer = offerOf(can, ai);
  return html`<details id="nativeTaskSettingsMore" class="c-work"><summary>Task settings</summary>
    ${agents.length > 1 && html`<form class="simple-only" data-act="agent"><label>Agent<select name="agent" id="c-agent" required>
      ${!agents.some(a => a.agentId === id) && html`<option value="" selected disabled>Choose an agent</option>`}
      ${agents.map(a => html`<option value="${a.agentId}"${a.agentId === id && html` selected`}>${a.agentName || a.agentId}</option>`)}
    </select></label><button class="btn" type="submit">Start a chat with this agent</button></form>`}
    ${web ? html`<p>${webAccess(can, ai, { tune }).text}</p>` : permissions(can, folder, null, {}, setup, settings)}
    <button type="button" class="btn" data-act="folder-settings">Choose folder access and limits</button>
    <div class="pro"><form data-act="agent"><label>Agent<input id="nativeTaskAgent" name="agent" value="${id}" required maxlength="128"
      pattern="[a-z0-9][a-z0-9_\\-]*"></label><button class="btn">Check setup</button></form>
    <label>AI<select id="nativeTaskProvider" name="provider"><option value="">Choose an AI</option>
      ${can.providers.map(p => html`<option value="${p.id}"${p.refused && html` disabled`}${offer?.id === p.id && html` selected`}>${p.addressChange ?? html`${providerLabel(p.id)}${p.refused && " · " + refused}`}</option>`)}
    </select></label><label>Model name<input id="nativeTaskModel" name="model" value="${ai?.model}" maxlength="200"
      ${(!offer || offer.model === "fixed") && html` disabled`}></label>
    <p id="nativeTaskCredential">${offer?.credential?.configured === false && (offer.credential.problem ?? `Configure ${offer.credential.ref} in Connections.`)}</p>
    <p>${can.scope.message} ${can.shell?.reason}</p></div></details>`;
}

const folderIdeas = [
  ["What is in this folder?", "List the files in this folder and tell me what they are for."],
  ["Summarise the newest notes", "Summarise the newest notes in this folder and name the files you used."],
  ["Find what is still open", "Find unfinished work in this folder and show me where you found it."]
];
export const suggestions = (folder = false) => (folder ? folderIdeas : RUN_SUGGESTIONS).map(([label, text]) =>
  html`<button type="button" class="pill" data-act="suggest" data-val="${text}">${label}</button>`);

export const inKB = bytes => bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${Math.ceil(bytes / 1024 / 1024 * 10) / 10} MB`;
/** The room for the words of one message. A question that goes on after a person leaves stands in one signed row, so it has less. */
export const roomFor = ({ can, chat, settings }) => settings?.detached && !chat?.task ? ALONE_TEXT_BYTES : can.limits.maxPromptBytes;

export function fileReview({ can, ai, typed, files, chat = /** @type {any} */ (undefined), settings = /** @type {any} */ (undefined) }) {
  if (!files.length) return "";
  let preview, count = 0;
  try {
    const { input, prompt } = composeNativeTaskInput(withWhole(typed.trim()), files, offerOf(can, ai)?.input, roomFor({ can, chat, settings }));
    const text = prompt ?? input.parts[0].text;
    const size = s => new TextEncoder().encode(s).length;
    preview = html`<p class="pro" id="nativeTaskDraftBytes">${size(text)} text bytes${input &&
      ` · ${size(JSON.stringify(input.parts))} bytes for all parts together`}</p><pre id="nativeTaskSubmittedText">${text}${
      input && html`<span class="pro">${"\n" + input.format + "\n" + input.parts.slice(1).map(p => p.mimeType).join("\n")}</span>`}</pre>`;
  } catch (error) {
    preview = html`<p role="alert">Check your files. Remove a file or choose an AI that accepts it.</p>
      <p class="pro" id="nativeTaskDraftBytes">${error.message}</p>`;
  }
  return html`<details class="c-work" id="nativeTaskSubmissionPreview"><summary>Review files and message</summary>
    <p>Up to 20 text files. Their text goes first with your words. Original pictures, PDFs or WAV audio follow in this order.
    The AI may get the original pictures, PDFs and audio. Their names stay here. They stand encrypted on this computer, in the folder of the workspace, until an owner takes old ones away. Leave out secrets. AMC has not checked whether the AI can read them.</p>
    ${files.map((f, i) => html`<p>${f.type && `Media ${++count} · `}${f.name} <span class="pro">· ${f.bytes} bytes ${f.mimeType}</span>
      ${f.type && count > 1 && html`<button type="button" data-act="earlier" data-val="${i}"
        data-native-move-attachment="${i}">Move earlier</button>`}</p>`)}
    ${preview}</details>`;
}

/** The first line of a new chat. An agent with a job of its own is asked by its name.
 *  @param {{ agent: string, agents?: { agentId: string, agentName?: string }[] }} state
 *  @param {string} [person] */
export function startTitle({ agent: id, agents }, person) {
  const name = agentName(id, agents);
  return name ? `What should ${name} do?` : `What do you need${person ? ", " + person : ""}?`;
}

/** The agents this person can see. Without them the page shows ids. The list is only for people with an account. */
export const readAgents = async me => me?.thisComputer ? undefined : read("inventory", { me }).then(({ inventory }) => inventory?.agents, () => undefined);

function greet(api) {
  const heading = document.getElementById("nativeTasksTitle");
  if (!heading || api.state.signedOut) return;
  if (api.state.greeting === undefined) {
    api.set({ greeting: greetingName(api.me) });
    void readGreeting(api.me).then(greeting => {
      if (api.state.signedOut) return;
      api.set({ greeting });
      greet(api);
    });
  }
  const name = api.state.greeting;
  heading.textContent = startTitle(api.state, name);
}

export function bindSetup(api) {
  greet(api);
  const select = document.getElementById("nativeTaskProvider"), model = document.getElementById("nativeTaskModel");
  if (!select) return;
  const ideas = document.querySelector(".c-ideas");
  if (ideas && api.state.folder) fill(ideas, html`${talkFirst(api.state)}${suggestions(true)}`);
  if (!api.state.agents && !api.state.readOnly && !api.state.can.demo) {
    api.set({ agents: [] });
    void readAgents(api.me).then(agents => {
      if (!api.state.signedOut && agents?.length > 1) api.draw({ agents });
    });
  }
  select.onchange = () => {
    const provider = select.value, choice = api.state.can.providers.find(p => p.id === provider);
    const ai = choice ? { provider, model: choice.model === "fixed" ? null : choice.models?.[0]?.id || null } : null;
    checkWeb(api, ai);
    const folder = choice?.tools === false ? null : api.state.folder;
    api.draw({ ai, folder, setup: null, settings: staying(api.state.settings, folder) });
    if (ai) void fitTo(api, ai).catch(() => undefined); // when AMC is away, sending it says so
    document.getElementById("nativeTaskSettingsMore").open = true;
    document.getElementById("nativeTaskModel")?.focus();
  };
  model.oninput = () => {
    api.set({ setup: null, ai: { ...api.state.ai, model: model.value.trim() } });
    keepChoices(api.state);
  };
}

export const setupActs = {
  settings(_, form, api) {
    if (api.state.chat || !api.state.folder && !api.state.work) return;
    const data = new FormData(form), checkIds = data.getAll("check");
    const settings = staying(api.state.settings);
    if (checkIds.length) settings.validation = { configSha256: form.dataset.config, checkIds };
    if (data.has("detached")) settings.detached = true;
    const { why: wrong, ...picked } = pickedTools(form, ofSetup(api.state.can, api.state.setup), { checkIds, detached: settings.detached });
    if (wrong) return void (form.querySelector(".c-wrong").textContent = wrong);
    Object.assign(settings, picked);
    api.shut();
    const why = api.state.way ? noWays({ settings }) : "";
    api.draw({ settings, ...(why && { way: undefined }) });
    if (why) api.toast(`${why} This chat works as usual.`, { stay: true });
    field().focus();
  },
  agent(_, form, api) {
    const id = form.elements.agent.value;
    // Changing agents starts a new chat with fresh options. A web choice never grants folder access, and a copy never turns into the folder itself.
    const folder = Boolean(api.state.folder) && !api.state.settings?.folderCopy;
    const q = id === agent() ? chatLocation("new", folder) : "?agent=" + encodeURIComponent(id) + "&chat=new" + (folder ? "&folder=1" : "");
    if (id === agent()) keepDraft("new", field().value);
    location.assign("./chat" + q);
  },
  suggest(text, _, api) {
    if (field().value.trim()) return field().focus();
    if (!api.state.ai && api.state.can.providers.some(p => p.id === "stub")) api.draw({ ai: { provider: "stub", model: null } });
    write(text);
    keepDraft(api.state.open, text);
    api.set({ typed: text });
    field().focus();
  },
  earlier(index, _, api) {
    const files = [...api.state.files], i = Number(index);
    const prev = files.slice(0, i).findLastIndex(f => f.type);
    if (prev < 0 || !files[i]?.type) return;
    [files[i], files[prev]] = [files[prev], files[i]];
    api.draw({ files });
  }
};

export const audio = state => nativeTaskMediaCapabilities(offerOf(state.can, state.ai)?.input)?.audioMimeTypes.length > 0;
