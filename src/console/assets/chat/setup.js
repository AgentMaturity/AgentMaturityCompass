import { html } from "../look/html.js";
import { composeNativeTaskInput, nativeTaskMediaCapabilities } from "../nativeTaskSubmission.js";
import { providerLabel, RUN_SUGGESTIONS } from "../nativeTasksView.js";
import { offerOf } from "./ais.js";
import { field, keepDraft, write } from "./bar.js";
import { agent, chatLocation } from "./taskAddress.js";

export const withWork = task => Boolean(task && !task.helperId && (task.tools === "workspace" || task.queue || task.trial
  || task.pendingLeaseRetirement || task.pendingExampleStart || task.agentId && task.agentId !== "default"));

const allowed = (can, task, check) => can.validation?.ready && can.scope.ready
  && can.scope.tools.some(t => t.name === check.requiredTool) && (!task?.toolNames || task.toolNames.includes(check.requiredTool));

export function setupProblem({ can, ai, folder, work = false, chat, settings, files, stale, changing, pending, readOnly, resuming = false }) {
  if (!can) return "";
  if (readOnly) return "Only an operator or owner can send messages.";
  if (pending) return "Refresh status before sending.";
  const task = chat?.task, offer = offerOf(can, ai);
  const pin = task?.validationSelection ?? settings?.validation;
  if (stale || changing) return "Refresh the chat before sending.";
  if (task?.trial || task?.queue || task?.archived || task?.continuedBy || task?.state === "closed") return "This chat is read-only.";
  if (task?.recovery?.state === "interrupted" && !resuming) return task.recovery.message;
  if (task && !resuming && (folder || work || withWork(task)) && !["starting", "running", "cancel-requested"].includes(task.state)
      && (task.state !== "idle" || task.history?.status !== "authenticated"))
    return task.resumeBlockedReason || "Use More to check the record or go on after a break.";
  if (can.executionBlocked) return can.boundary || "AMC cannot start work here.";
  if (folder || task?.tools === "workspace") {
    if (!can.scope.ready || can.demo || (task?.toolsDigest ?? folder) !== can.scope.digest)
      return "The folder permissions changed. Review the settings in a new chat.";
    if (offer?.tools === false) return "Choose an AI that can use a folder.";
    if (pin && (!can.validation?.ready || can.validation.configSha256 !== pin.configSha256
      || !pin.checkIds.every(id => can.validation.checks.some(c => c.id === id && allowed(can, task, c)))))
      return "The checks changed. Review them in a new chat.";
  }
  if (!task && settings?.detached && (!can.detachedAvailable || files.length)) return "Background work takes text only.";
  if (offer?.credential?.configured === false && !offer.local) return `Configure ${offer.credential.ref || "the key"} in Connections.`;
  return "";
}

export function folderOptions({ can, task, settings = {}, ai, files, folder = true }) {
  const { scope, validation: checks, limits } = can, pin = task?.validationSelection ?? settings.validation;
  const tools = scope.tools.filter(t => !task?.toolNames || task.toolNames.includes(t.name));
  const number = (key, label) => html`<label>${label}<input type="number" id="c-${key}" name="${key}"
    min="1" max="${limits[key]}" step="1" placeholder="AMC chooses" value="${settings[key] ?? ""}"></label>`;
  return html`<form data-act="settings" data-config="${checks?.configSha256}" class="c-work c-settings">
    ${folder && html`<fieldset><legend>Check the work with</legend><p>${checks?.message || "AMC offers no checks here."}</p>
    ${checks?.checks.map(c => html`<label><input id="check-${c.id}" name="check" type="checkbox" value="${c.id}"
      ${(task || !allowed(can, task, c)) && html` disabled`}${pin?.checkIds.includes(c.id) && html` checked`}>
      ${c.title} · Needs ${c.requiredTool === "fs.read" ? "file access" : "permission to run commands"}</label>`)}
    ${pin && html`<p class="pro">${pin.checkIds.join(", ")} · ${pin.configSha256}</p>`}
    ${pin && pin.configSha256 !== checks?.configSha256 && html`<p>The checks changed. Start a new chat to use them.</p>`}</fieldset>`}
    ${!task && can.detachedAvailable && html`<label><input type="checkbox" name="detached" id="nativeTaskDetached"
      ${settings.detached && html` checked`}${files.length > 0 && html` disabled`}> Keep working after I leave</label>
      <p>Use made-up text only. Leave AMC running. It saves the request, waits for permission and closes when done.
      After a break it may ask the AI for a summary. Each request can cost money.</p>`}
    ${!task && html`<div class="pro">${number("maxSteps", "Maximum steps")}
      ${ai?.provider !== "chatgpt" && number("maxTokens", "Maximum output tokens")}</div>
      <button class="btn" type="submit">Use these settings</button>`}
    ${folder && html`<p>${scope.message} ${can.shell?.reason}</p>`}
    <details><summary>Permissions and limits</summary><p>${can.boundary}</p>
      ${!folder ? "Only this chat." : task && task.toolsDigest !== scope.digest ? "Permissions changed. Start a new chat to use the new permissions."
        : tools.map(t => html`<p>${t.name} · ${t.actionClass}</p><pre>${JSON.stringify(t, null, 2)}</pre>`)}
      <pre>${JSON.stringify(limits, null, 2)}</pre></details></form>`;
}

export function taskSetup({ can, ai, agent: id }) {
  const offer = offerOf(can, ai);
  return html`<details id="nativeTaskSettingsMore" class="c-work"><summary>Task settings</summary>
    <form data-act="agent"><label>Agent<input id="nativeTaskAgent" name="agent" value="${id}" required maxlength="128"
      pattern="[a-z0-9][a-z0-9_\\-]*"></label><button class="btn">Check setup</button></form>
    <label>AI<select id="nativeTaskProvider" name="provider"><option value="">Choose an AI</option>
      ${can.providers.map(p => html`<option value="${p.id}"${offer?.id === p.id && html` selected`}>${providerLabel(p.id)}</option>`)}
    </select></label><label>Model name<input id="nativeTaskModel" name="model" value="${ai?.model}" maxlength="200"
      ${(!offer || offer.model === "fixed") && html` disabled`}></label>
    <p id="nativeTaskCredential">${offer?.credential?.configured === false && `Configure ${offer.credential.ref} in Connections.`}</p>
    <p>${can.scope.message} ${can.shell?.reason}</p></details>`;
}

export const suggestions = () => RUN_SUGGESTIONS.map(([label, text]) =>
  html`<button type="button" class="pill" data-act="suggest" data-val="${text}">${label}</button>`);

export function fileReview({ can, ai, typed, files }) {
  if (!files.length) return "";
  let preview, count = 0;
  try {
    const { input, prompt } = composeNativeTaskInput(typed.trim(), files, offerOf(can, ai)?.input, can.limits.maxPromptBytes);
    const text = prompt ?? input.parts[0].text;
    const size = s => new TextEncoder().encode(s).length;
    preview = html`<p id="nativeTaskDraftBytes">${size(text)} text bytes${input &&
      ` · ${size(JSON.stringify(input.parts))} serialized part bytes`}</p><pre id="nativeTaskSubmittedText">${text}${
      input && "\n" + input.format + "\n" + input.parts.slice(1).map(p => p.mimeType).join("\n")}</pre>`;
  } catch (error) { preview = html`<p id="nativeTaskDraftBytes">Check the input contract. ${error.message}</p>`; }
  return html`<details class="c-work" id="nativeTaskSubmissionPreview"><summary>Review files and message</summary>
    <p>Up to four text files. Their text goes first with your words. Original pictures or WAV audio follow in this order.
    The AI may receive those bytes. Media names stay here. Leave out secrets. No conversion. The model has not been tested.</p>
    ${files.map((f, i) => html`<p>${f.type && `Media ${++count} · `}${f.name} · ${f.bytes} bytes ${f.mimeType}
      ${f.type && count > 1 && html`<button type="button" data-act="earlier" data-val="${i}"
        data-native-move-attachment="${i}">Move earlier</button>`}</p>`)}
    ${preview}</details>`;
}

export function bindSetup(api) {
  const select = document.getElementById("nativeTaskProvider"), model = document.getElementById("nativeTaskModel");
  if (!select) return;
  select.onchange = () => {
    const provider = select.value, choice = api.state.can.providers.find(p => p.id === provider);
    const ai = choice ? { provider, model: choice.model === "fixed" ? null : choice.models?.[0]?.id || null } : null;
    api.draw({ ai, settings: {}, ...(choice?.tools === false && { folder: null }) });
    document.getElementById("nativeTaskSettingsMore").open = true;
    document.getElementById("nativeTaskModel")?.focus();
  };
  model.oninput = () => api.set({ ai: { ...api.state.ai, model: model.value.trim() } });
}

export const setupActs = {
  settings(_, form, api) {
    if (api.state.chat || !api.state.folder && !api.state.work) return;
    const data = new FormData(form), checkIds = data.getAll("check");
    const settings = Object.fromEntries(["maxSteps", "maxTokens"].filter(k => data.get(k)).map(k => [k, Number(data.get(k))]));
    if (checkIds.length) settings.validation = { configSha256: form.dataset.config, checkIds };
    if (data.has("detached")) settings.detached = true;
    api.shut();
    api.draw({ settings });
    field().focus();
  },
  agent(_, form, api) {
    const id = form.elements.agent.value;
    const q = id === agent() ? chatLocation("new", true) : "?agent=" + encodeURIComponent(id) + "&chat=new&folder=1";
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
