// The project of a chat: a mark of the person, so that the list can be grouped by it and `amc usage --by project` can say
// what a project cost. The signed record of the chat does not know it.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, cmd, line } from "../look/kit.js";
import { keep } from "./marks.js";

const LAST_NAMES = 6;
export const projectOf = ({ taskId }, sorted) => sorted?.marks[taskId]?.project ?? "";
/** The names that the person used, the one of the newest chat first. */
const projects = ({ chats, sorted }) => [...new Set(chats.map((task) => projectOf(task, sorted)).filter(Boolean))];

export const projectLine = ({ sorted }, task) => sorted && line("book", "Project", { act: "project", val: task.taskId, text: projectOf(task, sorted) ? html`<span data-named>${projectOf(task, sorted)}</span>` : "To find and count chats that belong together" });

function box(id, _, api) {
  const { sorted } = api.state, now = projectOf({ taskId: id }, sorted), last = projects(api.state).filter((name) => name !== now).slice(0, LAST_NAMES);
  api.show(html`<h2 tabindex="-1">The project of this chat</h2><form class="c-name" data-act="project-keep" data-val="${id}">
    <label for="c-project">Name of the project</label><input id="c-project" data-named autofocus maxlength="80" autocomplete="off" value="${now}">
    ${last.length > 0 && html`<div class="pills" role="group" aria-label="Your last projects">${last.map((name) =>
    html`<button type="button" class="pill" data-named data-act="project-take" data-val="${name}">${name}</button>`)}</div>`}
    <div class="actions">${btn("Keep this project", { act: "project-keep", val: id, go: true })}${now && btn("Take the project off", { act: "project-off", val: id, quiet: true })}</div></form>
    <p class="small">The name is your own mark. The signed record does not hold it.</p>
    ${cmd("amc usage --by project --since 30d", "What your projects cost")}
    <button type="button" class="icon-btn pop-x" data-act="amc-shut" aria-label="Close">${ico("close")}</button>`, { label: "The project of this chat", look: "ask" });
}

async function give(api, id, name) {
  api.shut();
  if (await keep(api, { [id]: { project: name || null } })) api.toast(name ? html`This chat belongs to “<span data-named>${name}</span>” now.` : "This chat has no project now.");
}

export const projectActs = {
  project: box,
  "project-take"(name) { const field = document.getElementById("c-project"); field.value = name; field.focus(); },
  "project-keep": (id, _, api) => give(api, id, document.getElementById("c-project").value.trim()),
  "project-off": (id, _, api) => give(api, id, "")
};
