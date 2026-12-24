import { apiNativeRequest } from "../api.js";
import { chatDraft } from "../chat/server.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { briefAddress, lead, planAddress } from "./briefView.js";
import { refusal, surelyRefused } from "./words.js";

export function takeChat() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (!params.has("chat")) return null;
  history.replaceState(history.state, "", location.pathname + location.search);
  return { taskId: params.get("chat"), agent: params.get("agent") || "default" };
}

export async function fromChat({ taskId, agent }) {
  const back = "./chat?" + new URLSearchParams({ chat: taskId, agent });
  try {
    const { revision, firstQuestion, answerSha256, folder, skills } = await chatDraft(taskId, agent);
    const notes = [folder && "Folder: " + folder.label,
      ...skills.map(skill => "Skill: " + skill.name + (skill.review ? " (check it again)" : ""))].filter(Boolean).join("\n");
    return { view: "chat", back, agent, source: { taskId, revision, answerSha256 }, job: firstQuestion, notes, name: "" };
  } catch (error) {
    if (error.status === 401) throw error;
    return { view: "chat", back, problem: "AMC could not read a finished answer. Open the chat again." };
  }
}

export function chatForm(s) {
  const locked = s.busy || s.uncertain;
  return html`<section class="m-chat" data-lamp>
    ${lead("From your chat", "Let an agent do this", "Review the job. Saving starts a plan. Nothing runs yet.")}
    ${s.problem && html`<p role="alert" data-result>${s.problem}</p>`}
    ${s.source && s.setup && html`<p>Ask an owner to check the approval rules before saving.
      <a href="./a4?new=1" target="_blank" rel="noopener">Check approval rules in a new tab</a></p>`}
    ${s.source && html`<form class="pane m-ask" data-act="save-chat">
      <label class="m-named">Its name<input id="m-name-in" name="name" required maxlength="80" value="${s.name}" ${(locked || s.projectId) && html`readonly`}></label>
      <label>What should it do?<textarea id="m-chat-job" class="m-text" name="job" required rows="5" ${locked && html`readonly`}>${s.job}</textarea></label>
      <label>Notes for the job<textarea id="m-chat-notes" class="m-text" name="notes" rows="3" ${locked && html`readonly`}>${s.notes}</textarea></label>
      <p>These notes give no access to folders or skills.</p>
      ${s.projectId && btn("Open the project", { to: planAddress(s.projectId), quiet: true })}
      ${!s.changed && html`<button class="btn go" type="submit" ${s.busy && html`disabled`}>${s.busy ? "Saving…" : s.problem ? "Try again" : "Save"}</button>`}
    </form>`}
    ${btn("Open the chat", { to: s.back, go: !s.source || s.changed })}</section>`;
}

const projects = "/api/v1/a4/projects";
const post = (api, path, body) => apiNativeRequest(projects + path, { method: "POST", body, nativeCsrfToken: api.me.nativeCsrfToken });

export async function saveChat(_, form, api) {
  const s = api.state;
  if (!s.source || s.busy || s.changed) return;
  const { name, job, notes } = form.elements;
  const edited = { name: name.value.trim(), job: job.value.trim(), notes: notes.value.trim() };
  if (!edited.name || !edited.job) return api.draw({ ...edited, problem: "Give the agent a name and a job." });
  let { projectId, seq, answer } = s;
  const create = s.create ?? { clientRequestId: crypto.randomUUID(), name: edited.name, expertise: "novice", fromChat: s.source };
  api.draw({ ...edited, busy: true, problem: "" });
  try {
    if (!projectId) ({ projectId, seq } = await post(api, "", create));
    const path = "/" + encodeURIComponent(projectId);
    if (!answer && s.projectId) seq = (await apiNativeRequest(projects + path)).headSeq;
    const value = edited.name + ": " + [edited.job, edited.notes].filter(Boolean).join("\n\n");
    answer ??= { clientRequestId: crypto.randomUUID(), expectedHeadSeq: seq, answers: [{ questionId: "agent", value }] };
    await post(api, path + "/stages/aspire/answers", answer);
    // The project carries only the chat id and fingerprint. Keep a custom agent's address in this tab.
    try { sessionStorage.setItem("amc.source." + s.source.taskId, s.agent); } catch { /* default agent still works */ }
    location.assign(briefAddress(projectId));
  } catch (error) {
    const changed = error.code === "CHAT_CHANGED";
    const uncertain = !changed && !surelyRefused(error, s.uncertain) && Boolean(answer || !projectId);
    api.draw({ busy: false, changed, projectId, seq, uncertain, create: uncertain ? create : null, answer: uncertain ? answer : null,
      problem: changed ? "This chat changed. Open it again." : refusal(error).filter(Boolean).join(" ") });
  }
}

export function originOf({ project, me }) {
  if (!project.fromChat) return "";
  const { taskId, answerSha256 } = project.fromChat;
  const mine = me?.userId && !me.thisComputer && !me.isAdmin && (!me.sessionAuthSource || me.sessionAuthSource === "LOCAL_USER")
    && project.createdByKey === "LOCAL_USER:" + me.userId;
  const params = new URLSearchParams({ chat: taskId });
  if (mine) {
    try {
      const agent = sessionStorage.getItem("amc.source." + taskId);
      if (agent) params.set("agent", agent);
    } catch { /* no tab storage */ }
  }
  return html`<p class="m-origin">${mine ? html`<a href="./chat?${params}">From a chat</a>` : "From a chat"}
    <span class="pro">Chat <code>${taskId}</code> · Answer fingerprint <code>${answerSha256}</code></span></p>`;
}
