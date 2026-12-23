// The tool owns its controls, their values and handlers. Give new results the same
// materials as the first ones, without serialising or replacing any page content.
import { CANONICAL_NAV, PAGE_NAMES } from "../shell.js";
import { agentPicker } from "../hpKit.js";
import { supportPage } from "../workspaceControls.js";
import { catalog } from "../toolbox/facts.js";
import { start } from "./frame.js";
import { cmd } from "./kit.js";
import { html } from "./html.js";
import { back, lede } from "./parts/facts.js";

// Only pages whose data follows ?agent= and that have no chooser of their own.
const AGENT_PAGES = new Set(["budgets", "leases", "industrypacks", "compass", "diagnosticView", "contextGraph",
  "advisories", "passport", "compliance", "drift", "experiments", "governor", "outcomes", "plugins", "runtime",
  "workorders", "forecastAgent", "valueAgent", "valueKpis"]);

function dress(element) {
  const classes = element.classList;
  if (element.matches("button, a.button") && !classes.contains("icon-btn")) classes.add("btn");
  if (element.matches("details")) classes.add("group");
  if (element.matches("pre, article.card, .report")) classes.add("paper");
  if (element.matches(".card, .pack-card, .empty-state") && !classes.contains("paper")) classes.add("glass");
  if (element.matches(".grid")) {
    const facts = Array.from(element.querySelectorAll(".tile-value"));
    const empty = facts.length && facts.every(fact => /^[-–—]$/.test(fact.textContent.trim())) && !element.querySelector("button, input, a, select");
    classes.toggle("empty-state", Boolean(empty));
    if (empty) element.dataset.empty = "Run a check to see its results here.";
    else delete element.dataset.empty;
  }
  if (element.matches("table") && element.parentElement) {
    let box = element.parentElement;
    if (!box.matches(".scroll, .table-wrap")) {
      box = document.createElement("div");
      element.before(box);
      box.append(element);
    }
    box.classList.add("table-wrap");
    const cells = element.querySelectorAll("td");
    const empty = !cells.length || (cells.length === 1 &&
      (cells[0].hasAttribute("colspan") || !element.querySelector("th")) && !element.querySelector("button, input"));
    box.classList.toggle("empty-state", empty);
    box.classList.toggle("paper", !empty && (!element.matches(".record-rows") || Boolean(element.querySelector("thead"))));
    if (empty && !cells.length) box.dataset.empty = "Results will appear here after the first check.";
    else delete box.dataset.empty;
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
  const route = page === "score" ? "./score.html" : "./" + page;
  const title = page === "leases" ? "Passes" : PAGE_NAMES[page] ?? CANONICAL_NAV.find(link => link.href === route)?.label ?? entry.name;
  const content = document.querySelector(".page");
  document.querySelector(".boot-note")?.remove();
  const intro = content.querySelector(".tool-intro");
  const heading = html`${back("./toolbox", "All tools")}${lede(title, entry.text, (intro.querySelector("p") ?? intro).textContent.trim())}`;
  intro.insertAdjacentHTML("beforebegin", String(heading));
  intro.remove();
  const app = document.getElementById("app");
  app.inert = true;
  const observer = new MutationObserver(changes => {
    for (const change of changes) {
      const parent = change.target.closest("table, .grid");
      if (parent) dress(parent);
      for (const node of change.addedNodes) if (node.nodeType === 1) materials(node);
    }
  });
  observer.observe(content, { childList: true, subtree: true });
  window.addEventListener("amc-session-ended", () => observer.disconnect(), { once: true });
  materials(content);
  return start({ page, title, place: "", keep: true, subscribe, async load({ me }) {
    supportPage(document, cmd); // Keep command copying and pagination on long reports.
    if (AGENT_PAGES.has(page)) app.before(agentPicker(new URLSearchParams(window.location.search).get("agent") || "default"));
    app.inert = false;
    await run(me);
  } });
}
