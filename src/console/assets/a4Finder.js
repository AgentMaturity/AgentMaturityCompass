import { desktopPreview, esc, packStartHref, windowsPreview } from "./a4Html.js";
import { projectActions } from "./a4ProjectTools.js";
import { connectPackKeys, matchIndustryPacks } from "./industrySearch.js";
import { icon } from "./iconSet.js";

const destinations = [
  ["All plans", "./a4", "build", "agents projects test score tune deploy"],
  ["A chat with files", "./native-tasks", "run", "tools run a task"],
  ["Approvals", "./approvals", "approvals", "review"],
  ["Evidence", "./evidence", "records", "records"],
  ["What is running now", "./runtime", "live", "live runs monitor"],
  ["Target levels", "./equalizer", "score", "maturity"],
  ["Tools", "./toolhub", "build", "permissions"],
  ["Budgets", "./budgets", "shield", "limits"],
  ["Industry Packs", "./industrypacks", "packs", "catalog"]
];
const result = (href, label, context, glyph) => `<a href="${esc(href)}">${icon(glyph, { size: 18 })}
  <span>${esc(label)}<small>${esc(context)}</small></span>${icon("chevron-right", { size: 16 })}</a>`;

export function findDestinations({ demo, builder, owner, projects, packs }, query) {
  const q = query.trim().toLowerCase();
  const visible = demo ? [] : projects.filter(p => /^a4p_[a-f0-9]{32}$/.test(p.projectId));
  const matches = term => visible.filter(p => [p.name, p.agentId, p.industryPack?.id, p.stage]
    .some(text => String(text ?? "").toLowerCase().includes(term)));
  const found = matches(q).map(p => result("./a4Project?project=" + p.projectId, p.name, "Project · " + p.agentId, "build"));
  // An action word is just a shortcut to a panel. Only the project can offer a write.
  const [verb] = q.split(/\s+/, 1);
  const action = !demo && projectActions.find(([key]) => key === verb && (builder || key === "score"));
  const panels = action ? matches(q.slice(verb.length).trim()).map(p =>
    result(`./a4Project?project=${p.projectId}&tool=${verb}`, `${action[1]} · ${p.name}`, "Open panel · " + p.agentId, action[2])) : [];
  // A named action must never send Enter to an unrelated fuzzy pack match.
  if (action && q !== verb) return panels.join("");
  const links = demo ? [["Try one task", "./a4", "build", "practice"]] : destinations;
  const pages = links.filter(([label, , , hint]) => (label + " " + hint).toLowerCase().includes(q))
    .map(([label, href, glyph]) => result(href, label, "Page", glyph));
  const tasks = !demo && !builder ? [] : matchIndustryPacks(packs, query).map(({ item }) =>
    result(packStartHref(item.id, demo, owner), item.name,
      (demo ? "Practice" : owner ? "Example" : "Project setup") + " · " + item.stationId, "packs"));
  return [...panels, ...found, ...pages, ...tasks].join("");
}

// Navigation only. Search text stays in the dialog. Never retain the previous session's project list.
export function mountFinder({ root, demo, owner, builder, loadProjects }) {
  const bar = document.querySelector(".topbar-actions, .m-find");
  if (!bar || document.getElementById("a4FindButton") || typeof HTMLDialogElement === "undefined") return;
  const button = document.createElement("button");
  button.id = "a4FindButton";
  button.type = "button";
  // Pages of the new look keep Cmd K for their own Find, which knows pages. This one knows agents and tasks.
  const own = bar.matches(".m-find"), name = own ? (demo ? "Find a task" : "Find an agent") : "Find in A4";
  button.className = own ? "btn quiet" : "secondary";
  button.setAttribute("aria-label", name);
  button.setAttribute("aria-haspopup", "dialog");
  if (!own) button.setAttribute("aria-keyshortcuts", "Meta+K Control+K");
  button.innerHTML = own ? `${icon("search", { size: 18 })}<span>${name}</span>` : `${icon("search", { size: 18 })}<span>Find</span><kbd>${desktopPreview() && !windowsPreview() ? "⌘ K" : "Ctrl K"}</kbd>`;
  bar.prepend(button);
  let dialog, restore;
  function close() {
    if (!dialog) return;
    dialog.close();
    dialog.remove();
    dialog = null;
    if (restore?.isConnected && !document.hidden) restore.focus({ preventScroll: true });
    restore = null;
  }
  async function open(trigger) {
    if (!button.isConnected || !root.isConnected || root.hidden || document.hidden || document.querySelector("dialog[open]")) return;
    const modal = document.createElement("dialog");
    dialog = modal;
    restore = trigger;
    modal.id = "a4Finder";
    modal.setAttribute("aria-labelledby", "a4FindTitle");
    modal.innerHTML = `<div class="a4-find-head"><h2 id="a4FindTitle">${name}</h2>
      <button type="button" aria-label="Close search" class="secondary">${icon("close")}</button></div>
      <label for="a4FindInput">${demo ? "Industry or task" : builder ? "Project, action, task or page" : "Project or page"}</label>
      ${demo ? "" : `<p id="a4FindHint" class="muted">Type ${builder ? "test, score, tune or deploy" : "score"} before a project name to open its panel.</p>`}
      <input autofocus type="search" id="a4FindInput" placeholder="${demo || builder ? "Try missing consent or digital payments" : "Try approvals"}"
        maxlength="240" autocomplete="off" spellcheck="false" aria-controls="a4FindOptions"${demo ? "" : ' aria-describedby="a4FindHint"'}>
      <p id="a4FindCount" class="muted" role="status">Loading…</p>
      <div id="a4FindOptions"></div>
      <small class="muted">Use ↑ and ↓ to move, Enter to open, Esc to close. Save changes before leaving a page.</small>`;
    modal.querySelector("button").onclick = close;
    modal.oncancel = event => { event.preventDefault(); close(); };
    const input = modal.querySelector("input"), list = modal.querySelector("#a4FindOptions");
    // Chromium clears a nonempty search before Escape reaches the dialog.
    input.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      close();
    });
    document.body.append(modal);
    modal.showModal();
    connectPackKeys(input, list);
    const [catalog, projects] = await Promise.all([
      demo || builder ? import("./a4Examples.js").then(m => m.examples, () => null) : [],
      demo ? [] : loadProjects().catch(() => null)
    ]);
    if (modal !== dialog || !root.isConnected || root.hidden) return;
    const show = () => {
      list.innerHTML = findDestinations({ demo, builder, owner, projects: projects ?? [], packs: catalog ?? [] }, input.value);
      const count = list.childElementCount;
      modal.querySelector("#a4FindCount").textContent = (count ? count + (count === 1 ? " match" : " matches") : "No matches. Try another word.")
        + (projects ? "" : " Project list unavailable.") + (catalog ? "" : " Examples unavailable.");
      list.scrollTop = 0;
    };
    show();
    input.addEventListener("input", show);
    input.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing && input.value.trim()) {
        event.preventDefault();
        list.firstElementChild?.click();
      }
    });
  }
  button.addEventListener("click", () => open(button));
  document.addEventListener("keydown", event => {
    if (!own && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k" &&
        !event.isComposing && !event.repeat && !event.defaultPrevented && root.isConnected && button.isConnected) {
      event.preventDefault();
      if (dialog) close();
      else void open(document.activeElement);
    }
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) close(); });
  // A session check can start without a visibility change, including in another window.
  root.addEventListener("a4-pause", close);
  root.addEventListener("a4-retire", () => { close(); button.remove(); });
  window.addEventListener("focus", close);
  window.addEventListener("pagehide", close);
}
