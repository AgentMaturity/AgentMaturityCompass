// The tool owns its controls, their values and handlers. Give new results the same
// materials as the first ones, without serialising or replacing any page content.
import { CANONICAL_NAV, PAGE_NAMES } from "../shell.js";
import { supportPage } from "../workspaceControls.js";
import { catalog } from "../toolbox/facts.js";
import { start } from "./frame.js";
import { html } from "./html.js";
import { back, lede } from "./parts/facts.js";

function dress(element) {
  const classes = element.classList;
  if (element.matches("button, a.button")) classes.add("btn");
  if (element.matches("details")) classes.add("group");
  if (element.matches("pre, .grid, article.card, .report")) classes.add("paper");
  if (element.matches(".card, .pack-card, .empty-state") && !classes.contains("paper")) classes.add("glass");
  if (element.matches("table") && element.parentElement) {
    let box = element.parentElement;
    if (!box.matches(".scroll, .table-wrap")) {
      box = document.createElement("div");
      element.before(box);
      box.append(element);
    }
    box.classList.add("table-wrap");
    box.classList.add("paper");
  }
}

function materials(root) {
  const selector = "button, a.button, details, .card, .pack-card, .grid, pre, table, .empty-state, .report";
  if (root.matches(selector)) dress(root);
  for (const node of root.querySelectorAll(selector)) dress(node);
}

export function startTool(run, subscribe) {
  const page = document.body.dataset.page;
  const entry = catalog.find(item => item.page === page);
  const title = PAGE_NAMES[page] ?? CANONICAL_NAV.find(link => link.href === `./${page}`)?.label ?? entry.name;
  const content = document.querySelector(".page");
  document.querySelector(".boot-note")?.remove();
  const intro = content.querySelector(".tool-intro");
  const heading = html`${back("./toolbox", "All tools")}${lede(title, entry.text, intro.textContent.trim())}`;
  intro.insertAdjacentHTML("beforebegin", String(heading));
  intro.remove();
  const app = document.getElementById("app");
  app.inert = true;
  const observer = new MutationObserver(changes => {
    for (const change of changes) {
      for (const node of change.addedNodes) if (node.nodeType === 1) materials(node);
    }
  });
  observer.observe(content, { childList: true, subtree: true });
  window.addEventListener("amc-session-ended", () => observer.disconnect(), { once: true });
  materials(content);
  return start({ page, title, place: "", keep: true, subscribe, async load({ me }) {
    supportPage(document); // Keep command copying and pagination on long reports.
    app.inert = false;
    await run(me);
  } });
}
