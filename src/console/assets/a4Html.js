// Small HTML helpers shared by the A4 console renderers.
import { stamp } from "./look/dates.js";

/** Navigation only. Both Home and Find go through the same review path for a given pack. */
export function packStartHref(packId, demo, owner) {
  const id = encodeURIComponent(packId);
  if (demo) return "./a4?pack=" + id;
  return owner ? "./a4?try=1&pack=" + id + "&brief=1" : "./a4?new=1&pack=" + id;
}

export function esc(value) {
  return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

const runPrefix = id => typeof id === "string" && /^[0-9a-f]{64}$/.test(id) ? id.slice(0, 8) : "";

// Check the visible list once. Archived projects can include many runs.
export function expandedRunIds(rows) {
  const first = new Map(), expanded = new Set();
  for (const { taskId } of rows) {
    const prefix = runPrefix(taskId);
    if (!prefix) continue;
    if (!first.has(prefix)) first.set(prefix, taskId);
    else if (first.get(prefix) !== taskId) expanded.add(first.get(prefix)).add(taskId);
  }
  return expanded;
}

// A display hint only. Links and verification always use the complete task ID.
export function runTag({ taskId }, fullId = false) {
  const short = runPrefix(taskId);
  return short ? `<span class="try-run-id">Run ${fullId ? taskId : short}</span>` : "";
}

export function runLink(project, task, expanded, model = "") {
  const fullId = expanded.has(task.taskId);
  const link = "./a4?try=1&amp;project=" + encodeURIComponent(project.projectId) + "&amp;task=" + encodeURIComponent(task.taskId);
  const parts = [runTag(task, fullId), esc(model), esc(stamp(task.createdAt))];
  return `<a href="${link}${fullId ? "&amp;fullId=1" : ""}">${parts.filter(Boolean).join(" · ")}</a>`;
}

export const desktopPreview = () => !!globalThis.navigator?.userAgent?.includes("AMCStudio/1");
// The Windows preview keeps external reading separate from its workspace.
// This hint controls presentation only. The native host decides what may open.
export const windowsPreview = () => !!globalThis.navigator?.userAgent?.includes("AMCWindows/1");

export function desktopCheckLink() {
  return desktopPreview() ? '<a href="./assets/desktop-check.html">Check a saved file</a>' : "";
}

export function checkerGuide(other) {
  return desktopPreview() ? `Save the code before leaving this page. ${desktopCheckLink()} in AMC and paste the code.` : other;
}

export function referenceLink(title, url, print = false) {
  if (!print && windowsPreview()) {
    return `<label>${esc(title)} · Copy this address to read it outside AMC
      <input readonly spellcheck="false" value="${esc(url)}"></label>`;
  }
  return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${esc(title)}</a>`;
}

export const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export const stageTitle = (stage) => (typeof stage === "string" && stage ? stage[0].toUpperCase() + stage.slice(1) : "");
export const time = (ts) => (Number.isSafeInteger(ts) ? `${new Date(ts).toISOString().slice(0, 19).replace("T", " ")} UTC` : "");
export const codes = (list) => (Array.isArray(list) ? list.map((code) => `<code>${esc(code)}</code>`).join(" ") : "");
export const shown = (value) => (typeof value === "string" ? value : JSON.stringify(value));
export const list = (rows, empty) => (rows.length ? `<ul class="a4-rows">${rows.join("")}</ul>` : `<p class="muted">${empty}</p>`);

export const cardLabel = (card) => {
  const [stage, id] = String(card ?? "").split(":");
  return id ? `${stageTitle(stage)} › ${id}` : String(card ?? "");
};
