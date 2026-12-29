// The console's shared page shell (LIVE-UX-02, LIVE-UX-03, LIVE-UX-06). api.js imports this module first, and every
// console page script imports api.js, so every page with a <nav> gets the one canonical menu (its own extra links under
// "More pages"), the phone menu toggle and its active link marked, #status is announced to screen readers, and the
// Unified Clarity placeholder stays hidden until app.js writes real content into it. The pages' static markup stays as
// the no-JavaScript fallback.

import { desktopPreview, windowsPreview } from "./a4Html.js";
import { dial, startSheet, startWords, waitsBehind } from "./look/parts/start.js";
import { icon } from "./iconSet.js";
import { experimentalPages } from "./pageTiers.js";
import { supportPage } from "./workspaceControls.js";

const normalizeHref = (href) => String(href || "").replace(/^\.\//, "").replace(/\.html$/, "");
const esc = (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

/**
 * The console's menu, in plain words, drawn as the rail: Home, Chat, Build an agent, My agent, Approvals,
 * Records, then Industry Packs and Live runs, then "More" (every other page, grouped under short headings), and the
 * person at the bottom. On a phone the five with `tab` are the tab bar. Every href names a page in src/console/pages
 * (tests/console/shell.test.ts); after a change here run npm run gen:console-menu. The A4 link ("Build an agent") is
 * shown: A4 Forge is a preview that is on by default, and a4.js hides it where Studio reports the preview off
 * (AMC_A4_PREVIEW=0).
 */
export const CANONICAL_NAV = [
  { href: "./home", label: "Home", icon: "home", tab: true },
  { href: "./chat", label: "Chat", icon: "chat", tab: true },
  { href: "./a4", label: "Build an agent", id: "a4NavLink", icon: "build", tab: true, short: "Build" },
  { href: "./agent", label: "My agent", icon: "agent", tab: true, short: "Agent" },
  { href: "./approvals", label: "Approvals", icon: "approvals", tab: true, short: "Review", name: "Review approvals" },
  { href: "./evidence", label: "Records", icon: "records" },
  { href: "./industrypacks", label: "Industry Packs", icon: "packs", divide: true },
  { href: "./runtime", label: "Live runs", icon: "live" },
  { href: "./login", label: "Sign in", icon: "sign-in", person: true },
  // Each "More" link carries one plain line on what its page is for (shown under the label), under a short heading.
  ...[["Rules and limits", "lock", [["./firewall", "Firewall", "Checks risky actions and can stop them."],
    ["./governor", "Governor", "What your agent may do on its own, by action type."],
    ["./toolhub", "Tools (ToolHub)", "The tools your agent is allowed to use."],
    ["./leases", "Passes", "Short-lived permission slips for tools."],
    ["./budgets", "Budgets", "Limits on spend and activity."],
    ["./equalizer", "Target levels", "Set the target level you want, per area."],
    ["./policypacks", "Policy packs", "Ready-made rule sets for guardrails."],
    ["./northstar", "Northstar prompts", "The signed instructions AMC adds to your agent's model calls."],
    ["./harness", "Harness record", "Every part that shapes how an agent behaves, and what changed."]]],
  ["Scores and reports", "score", [["./score.html", "Maturity score", "The commands that score your agent."],
    ["./compass", "Compass", "Your agent's levels by area, with its gaps."],
    ["./assurance", "Assurance", "Attack-style tests and how well your agent holds up."],
    ["./audit", "Audit", "Binders and evidence requests for an auditor."],
    ["./validation", "Validation packages", "Signed evidence packages for a review, to download."],
    ["./signatures", "Signatures", "Electronic signatures on approvals and records, checked."],
    ["./trust", "Keys for signing", "How this workspace signs and checks its settings."],
    ["./passport", "Passport", "A signed summary of your agent to hand to someone."],
    ["./standard", "Open Standard", "The record formats AMC publishes, and a format check."],
    ["./forecast", "Forecast", "Where the score is heading, and early warnings."],
    ["./value", "Value", "Value your agent delivers, tracked over time (self-reported)."]]],
  ["Watch and review", "live", [["./operator-inbox", "Operator inbox", "Things blocking your agents, in one inbox."],
    ["./drift", "Drift", "Alerts when behaviour changes over time."],
    ["./monitoring", "Monitoring", "Canary, shadow runs, traffic drift and the post-market report."],
    ["./evolve", "Agent evolution", "Measured persona changes and their verdicts."],
    ["./rewind", "File rewind", "What a rewind of a session would put back."],
    ["./memory", "Held memory", "Memory items waiting for a person's review."],
    ["./outcomes", "Outcomes", "Whether the agent delivers the value it should."],
    ["./experiments", "Experiments", "Compare a new version with the current one."],
    ["./benchmarks", "Benchmarks", "Compare scores with other runs."],
    ["./compliance", "Compliance", "Evidence lined up against frameworks (self-assessed)."],
    ["./transparency", "Transparency log", "Check AMC's public log of signed records."],
    ["./workorders", "Work orders", "Signed work orders for your agent."]]],
  ["Teams and many agents", "people", [["./org", "Organisation", "Scores rolled up across teams."],
    ["./compare", "Compare teams", "Two teams or groups side by side."],
    ["./systemic", "Shared risks", "Risks that touch many agents at once."],
    ["./commitments-org", "Team commitments", "Plan what each team commits to improve."],
    ["./fleet", "All agents", "Fleet status and how your agents work together."]]],
  ["Workspace", "person", [["./settings", "Workspace settings", "People, trust, connections and upkeep."],
    ["./profile", "Your profile", "Your account and how you sign in."],
    ["./about-you", "About you", "Choose what AIs may read about you."],
    ["./folder-instructions", "What this folder tells the AI", "Read and change the files that every AI here reads first."],
    ["./skills", "Skills", "Write and review instructions for chats."],
    ["./hooks", "Hooks", "Let your own program check what an AI does."],
    ["./bring", "Bring your things", "Choose what to copy from other assistants."],
    ["./old-chats", "Old chats", "Read chats that you had with other assistants."],
    ["./folders", "Folders", "Which folders AMC trusts on this computer."],
    ["./organisation", "Rules for an organisation", "Write a draft of the rules that nobody on a computer can loosen."],
    ["./house-rules", "House rules", "Daily limits and tools for agents."],
    ["./toolbox", "All tools", "Find any page by its name or what it does."],
    ["./users", "Users", "Who can sign in, and their roles."],
    ["./integrations", "Connections", "Connect AMC to the tools you already use."],
    ["./plugins", "Add-ons", "Parts that others wrote, for your AIs and for AMC."],
    ["./ops", "Maintenance", "Readiness, how long records are kept, clean-up and backups."]]]]
    .flatMap(([section, iconName, links]) => links.map(([href, label, desc]) => ({
      href, label, desc, section: experimentalPages.has(normalizeHref(href)) ? "Experimental" : section,
      icon: iconName, group: "features"
    })))
];

const pathOf = (href) => normalizeHref(String(href || "").split(/[?#]/)[0]);

/**
 * One name per page outside the canonical menu, in sentence case: a page's <title> starts with it (so the top bar shows
 * it, tests/console/shell.test.ts) and "More pages" uses it, whatever words the page's own static menu has.
 */
export const PAGE_NAMES = {
  "agent-rules": "Rules",
  "agent-runs": "What it did",
  "tune": "Tests",
  "stop-all": "Stop every agent",
  "incident": "Something went wrong",
  advisories: "Advisories",
  assuranceCert: "Assurance certificate",
  assuranceRun: "Assurance run",
  auditRequests: "Evidence requests",
  benchCompare: "Compare benchmarks",
  benchPortfolio: "Benchmark portfolio",
  benchRegistry: "Benchmark registries",
  connect: "Connect something",
  contextGraph: "Context graph",
  diagnosticView: "Diagnostic",
  evidenceDrilldown: "Evidence drilldown",
  example: "North Clinic, an example",
  forecastAgent: "Agent forecast",
  forecastNode: "Team forecast",
  mechanic: "Mechanic",
  portfolioForecast: "Portfolio forecast",
  simulator: "Simulator",
  upgradeWizard: "Upgrade plan",
  valueAgent: "Agent value",
  valueKpis: "Value KPIs"
};
const linkClass = ({ tab, divide, person }) => [tab && "nav-tab", divide && "nav-divide", person && "nav-person"].filter(Boolean).join(" ");
const navLink = (link) => {
  const { href, label, id, hidden, desc } = link;
  const classes = linkClass(link);
  return `<a href="${esc(href)}"${id ? ` id="${esc(id)}"` : ""}${classes ? ` class="${classes}"` : ""}${hidden ? " hidden" : ""}`
    + (link.name ? ` aria-label="${esc(link.name)}"` : "")
    + ` title="${esc(desc || label)}">${icon(link.icon || "file")}<span class="nav-label">${esc(label)}</span>`
    + (link.id === "a4NavLink" ? '<span class="nav-a4" aria-hidden="true">A4</span>' : "")
    + `${link.short ? `<span class="nav-short" aria-hidden="true">${esc(link.short)}</span>` : ""}`
    + `${desc ? `<small class="nav-desc">${esc(desc)}</small>` : ""}</a>`;
};

// The rail's foot: the colour theme (Auto follows the system) and the button that folds the rail to its icons.
const THEMES = [["auto", "Auto"], ["light", "Light"], ["dark", "Dark"]];
const railFootHtml = () => `<div class="rail-foot"><div class="theme-switch" role="group" aria-label="Colour theme">${THEMES.map(([value, label]) =>
  `<button type="button" class="theme-option" data-theme-choice="${value}" aria-pressed="${value === "auto"}" title="Theme: ${label}">`
  + `${icon(value === "auto" ? "auto" : value === "light" ? "sun" : "moon", { size: 18 })}<span class="nav-label">${label}</span></button>`).join("")}</div>`
  + `<button type="button" class="rail-collapse" aria-pressed="false" title="Fold the menu">${icon("sidebar", { size: 18 })}<span class="nav-label">Fold the menu</span></button></div>`;

/** In the folded rail a page's own links show their initials ("Context graph": CG), as each file icon looks the same. */
const initialsOf = (label) => String(label).split(/\s+/).filter((word) => /^[A-Za-z]/.test(word)).slice(0, 2).map((word) => word[0].toUpperCase()).join("") || "?";

/** The canonical menu, the page's own links it lacks under "More pages", "More" with every other page, and the rail's foot. */
export function canonicalNavHtml(extra = []) {
  const seen = new Set(CANONICAL_NAV.map((link) => pathOf(link.href)));
  const own = extra.filter((link) => !seen.has(pathOf(link.href)) && seen.add(pathOf(link.href)))
    .map((link) => ({ ...link, label: PAGE_NAMES[pathOf(link.href)] || link.label }));
  const features = CANONICAL_NAV.filter((link) => link.group === "features");
  const sections = [...new Set(features.map((link) => link.section).filter(section => section !== "Experimental")), "Experimental"];
  const more = `<details class="nav-features nav-more"><summary>${icon("more")}<span class="nav-label">More</span></summary>`
    + `<div class="more-panel"><input type="search" class="more-filter" placeholder="Find a page" aria-label="Find a page" />${sections.map((section) =>
      `<div class="more-group"><p class="nav-section">${esc(section)}</p>${features.filter((link) => link.section === section).map(navLink).join("")}</div>`).join("")}</div></details>`;
  const pages = own.length ? `<details class="nav-features nav-pages" open><summary>${icon("file")}<span class="nav-label">More pages</span></summary>`
    + `${own.map((link) => navLink({ ...link, icon: "file" }).replace("<span class=\"nav-label\">", `<span class="nav-initials" aria-hidden="true">${esc(initialsOf(link.label))}</span><span class="nav-label">`)).join("")}</details>` : "";
  // The person comes last in the document too, so the keyboard reaches it where it is drawn: at the foot of the rail.
  // The page's own links come before "More", so on a phone they are near the top of the sheet, not under every page.
  const top = CANONICAL_NAV.filter((link) => !link.group && !link.person).map(navLink).join("");
  return top + pages + more + railFootHtml() + CANONICAL_NAV.filter((link) => link.person).map(navLink).join("");
}

/** Replaces the static menu (every child but the <h1> and the phone toggle) with the canonical one, once per page. */
export function renderCanonicalNav(nav) {
  if (!nav || nav.dataset.canonical === "1") return;
  const extra = [...nav.querySelectorAll("a")].map((anchor) => ({ href: anchor.getAttribute("href") || "", label: anchor.textContent.trim() }));
  for (const child of [...nav.children]) {
    if (child.tagName !== "H1" && !child.classList.contains("mobile-nav-toggle")) child.remove();
  }
  nav.insertAdjacentHTML("beforeend", canonicalNavHtml(extra));
  nav.dataset.canonical = "1";
}

function currentPage(doc) {
  return doc.body?.dataset?.page || String(doc.location?.pathname || "").split("/").filter(Boolean).pop() || "home";
}

/**
 * The phone menu toggle (styles.css hides nav links at 900 px and below until nav.mobile-nav-open) and the current page's
 * link. Idempotent: app.js calls it again on each render, so a second call adds no toggle and keeps an open menu open.
 */
export function decorateNav(nav, page) {
  if (!nav) return;
  let toggle = nav.querySelector(".mobile-nav-toggle");
  if (!toggle) {
    nav.id = nav.id || "amc-main-navigation";
    toggle = nav.ownerDocument.createElement("button");
    toggle.type = "button";
    toggle.className = "mobile-nav-toggle";
    toggle.setAttribute("aria-controls", nav.id);
    toggle.title = "Every page";
    toggle.innerHTML = `${icon("more")}<span class="nav-label">More</span>`;
    toggle.addEventListener("click", () => {
      const open = nav.classList.toggle("mobile-nav-open");
      toggle.setAttribute("aria-expanded", String(open));
      toggle.innerHTML = `${icon(open ? "close" : "more")}<span class="nav-label">${open ? "Close" : "More"}</span>`;
      // On a phone "More" is a sheet with every page: the grouped list opens with it.
      const more = nav.querySelector(".nav-more");
      if (more && open) more.setAttribute("open", "");
    });
    nav.insertBefore(toggle, nav.querySelector("a"));
  }
  toggle.setAttribute("aria-expanded", String(nav.classList.contains("mobile-nav-open")));
  // A project page belongs to "Build an agent" in the menu.
  const section = page === "a4Project" && !nav.querySelector('a[href="./a4Project"]') ? "a4" : page;
  for (const anchor of nav.querySelectorAll("a")) {
    const current = normalizeHref(anchor.getAttribute("href")) === section;
    anchor.classList.toggle("active", current);
    if (current) anchor.setAttribute("aria-current", "page");
    else anchor.removeAttribute("aria-current");
  }
}

/**
 * The menu's session link (the person, at the foot of the rail) follows the session: "Sign in" while nobody is signed
 * in, "Sign out" with who is signed in while someone is. api.js calls this whenever it learns who is signed in. The
 * demo's built-in viewer keeps "Sign in".
 */
export function renderNavSession(doc, me, onSignOut) {
  const link = doc?.querySelector?.('nav a[href="./login"]');
  if (!link) return;
  const signedIn = Boolean(me) && me.userId !== "local-demo";
  const name = me?.username || me?.userId || "";
  // The rail is the one place that says who is signed in (the pages' "Signed in as" status line is hidden, styles.css).
  const roles = Array.isArray(me?.roles) ? me.roles : [];
  const viewOnly = roles.length > 0 && roles.every((role) => role === "VIEWER") ? " (view only)" : "";
  link.innerHTML = signedIn
    ? `<span class="nav-avatar" aria-hidden="true">${esc(name.slice(0, 1).toUpperCase() || "?")}</span><span class="nav-label">Sign out</span><small class="nav-desc">Signed in as ${esc(name)}${viewOnly}</small>`
    : `${icon("sign-in")}<span class="nav-label">Sign in</span>`;
  link.title = signedIn ? `Signed in as ${name}. Sign out of AMC.` : "Sign in";
  link.onclick = signedIn ? (event) => { event.preventDefault(); onSignOut?.(); } : null;
}

/** The Approvals link's count of open requests (api.js works it out); 0 or less removes it. */
export function setNavBadge(doc, href, count) {
  const link = doc?.querySelector?.(`nav a[href="${href}"]`);
  if (!link) return;
  link.querySelector(".nav-badge")?.remove();
  if (!Number.isSafeInteger(count) || count <= 0) return;
  const shown = count >= 50 ? "50+" : String(count); // a menu has room for two digits
  link.insertAdjacentHTML("beforeend", `<span class="nav-badge"><span aria-hidden="true">${shown}</span><span class="visually-hidden">, ${shown} open</span></span>`);
}

/** The label of the console's one first action: a demo task in the demo workspace, a real task elsewhere. */
export const primaryActionLabel = (demoMode) => demoMode ? "Try a demo task" : "Run a task";

/** Where that action goes: Native Tasks for the agent, with a sample prompt filled in (?sample=1). */
export const primaryActionHref = (agent = "default") => `./chat?agent=${encodeURIComponent(agent)}&sample=1`;

/**
 * The page top bar, one slim row: the page's name, the workspace status as a dot and two words (it opens the full status
 * in #ucBanner), and "How AMC works". The rail carries the rest, Sign out included. In the demo workspace, which has no
 * build card, it keeps the one first action ("Try a demo task") and says it is a demo session.
 */
export function topbarHtml({ workspace = "local", demoMode = false, agent = "default", title = "" } = {}) {
  return `
    <h2 class="topbar-title">${esc(title || "AMC")}</h2>
    <div class="topbar-actions">
      ${demoMode ? '<span class="pill">local demo session</span>' : ""}
      <span class="topbar-workspace muted">${workspace === "local" ? "Local workspace" : `${esc(workspace)} workspace`}</span>
      <button type="button" id="topbarStatus" class="status-pill" aria-controls="ucBanner" aria-expanded="false" hidden><span class="status-dot" aria-hidden="true"></span><span class="status-words">Status</span></button>
      ${demoMode ? `<a class="button" id="topbarPrimaryAction" href="${esc(primaryActionHref(agent))}">${primaryActionLabel(true)}</a>` : ""}
      <a class="topbar-help" id="guideOpenLink" href="./home?guide=1" title="How AMC works">${icon("help")}<span class="visually-hidden">How AMC works</span></a>
    </div>
  `;
}

/** The page's own name, from its title ("Approvals · AMC" reads "Approvals"). */
const pageTitle = (doc) => String(doc?.title || "").split(" · ")[0].trim();

/**
 * Draws the top bar at the start of <main> on every page with a menu (C-15), or redraws the one already there. api.js
 * calls it whenever it learns who is signed in, so pages with their own script get it too; app.js passes its agent.
 */
export function renderTopbar(doc, me, onSignOut, agent) {
  const main = doc?.querySelector?.("main");
  if (!main || !doc.querySelector("nav")) return;
  let bar = main.querySelector(".topbar");
  if (!bar) {
    bar = doc.createElement("section");
    bar.className = "topbar";
    main.insertBefore(bar, main.firstChild);
  }
  const finder = bar.querySelector("#a4FindButton");
  const prefix = String(doc.location?.pathname || "").match(/^\/w\/([^/]+)\//)?.[1];
  const workspace = prefix ? decodeURIComponent(prefix) : "local";
  bar.innerHTML = topbarHtml({ workspace, demoMode: workspace === "demo", agent: agent || bar.dataset.agent || "default", title: pageTitle(doc) });
  if (agent) bar.dataset.agent = agent;
  if (finder) {
    const actions = bar.querySelector(".topbar-actions");
    actions?.insertBefore(finder, actions.firstChild ?? null);
  }
  bar.querySelector("#topbarStatus")?.addEventListener("click", () => toggleStatus(doc));
  syncStatus(doc);
}

/**
 * The status dot follows #ucBanner, which app.js fills: no dot while it is empty; "Needs attention" in red when it holds
 * a problem, a kill switch or a freeze, and "Status unknown" when it holds no plain status line (AMC could not read its
 * status), and then the banner itself stays in sight; otherwise the banner's first words ("Local workspace") with the
 * full status one click away.
 */
function syncStatus(doc) {
  const banner = doc.getElementById?.("ucBanner");
  const pill = doc.getElementById?.("topbarStatus");
  if (!banner || !pill) return;
  const problem = Boolean(banner.querySelector(".danger, .status-bad"));
  const plain = banner.querySelector(".uc-line");
  // Only the healthy plain line folds away; anything else (a problem, or a status AMC could not read) stays in sight.
  const alert = !banner.hidden && (problem || !plain);
  const line = String(plain?.textContent ?? "").split(" · ")[0].trim();
  pill.hidden = banner.hidden;
  // The workspace's name shows while there is no status to show (the dot names it otherwise).
  const workspace = doc.querySelector?.(".topbar-workspace");
  if (workspace) workspace.hidden = !pill.hidden;
  pill.dataset.state = alert ? "stop" : "ok";
  pill.querySelector(".status-words").textContent = problem ? "Needs attention" : alert ? "Status unknown" : line.split(/\s+/).slice(0, 2).join(" ") || "Status";
  banner.classList.toggle("uc-pinned", alert);
  pill.setAttribute("aria-expanded", String(alert || banner.classList.contains("uc-open")));
  if (doc.body?.dataset) doc.body.dataset.statusPill = "1";
}

function toggleStatus(doc) {
  const banner = doc.getElementById("ucBanner");
  if (!banner || banner.classList.contains("uc-pinned")) return;
  const open = banner.classList.toggle("uc-open");
  // One press shows the whole status, its details (trust, integrity, claims) included.
  const details = banner.querySelector(".uc-details");
  if (details) details.open = open;
  syncStatus(doc);
}

/** Runs once per page load. A page without a <nav> (ops, score) still gets the status role. */
export function initShell(doc) {
  // A page of the new look draws its own bars and menus (look/frame.js).
  if (doc.body?.dataset?.look === "new") return;
  const status = doc.getElementById("status");
  if (status && !status.hasAttribute("role")) status.setAttribute("role", "status");
  // app.js unhides the banner when it writes content (refreshUnifiedBanner); pages that never load it keep it hidden.
  const banner = doc.getElementById("ucBanner");
  if (banner) banner.hidden = true;
  // The scripts started, so the static "Still blank?" note (styles.css shows it after a delay) is no longer needed.
  for (const note of doc.querySelectorAll(".boot-note")) note.remove();
  const nav = doc.querySelector("nav");
  renderCanonicalNav(nav);
  decorateNav(nav, currentPage(doc));
  if (currentPage(doc) === "trace" && nav) {
    for (const link of nav.querySelectorAll("a")) {
      const path = link.getAttribute("href");
      if (path?.startsWith("./") && !path.startsWith("./console/")) link.setAttribute("href", "./console/" + path.slice(2));
    }
  }
  addSkipLink(doc);
  closeOnEscape(doc);
  fillIcons(doc);
  bindRail(doc);
  supportPage(doc);
}

/** Static markup asks for an icon with <span class="js-icon" data-icon="name">; the shell draws it. */
function fillIcons(doc) {
  for (const holder of doc.querySelectorAll(".js-icon")) {
    if (!holder.children.length) holder.innerHTML = icon(holder.getAttribute("data-icon") || "info");
  }
}

/** Keeps a choice of this person in this browser. null forgets it. */
export const store = (key, value) => {
  try {
    if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
  } catch { /* no storage (private window, blocked): the choice holds for this page only */ }
};

/** Sets the colour theme on this page and keeps it for the next one. "auto" keeps nothing, so the system decides. */
export function chooseTheme(choice) {
  store("amc-theme", choice === "auto" ? null : choice);
  globalThis.amcUseTheme?.(choice);
}
/** What this person chose: "light", "dark" or "auto". */
/** @param {{ readonly theme?: string, readonly themeAuto?: string }} marks */
export const themeChoice = ({ theme, themeAuto }) => themeAuto === undefined ? theme ?? "auto" : "auto";

/** The theme switch, the fold button, More's page filter and closing More on a click outside it (browser only). */
function bindRail(doc) {
  const root = doc.documentElement;
  if (!root || doc.body?.dataset?.railBound === "1") return;
  doc.body.dataset.railBound = "1";
  const showTheme = () => {
    const current = themeChoice(root.dataset);
    for (const option of doc.querySelectorAll(".theme-option")) option.setAttribute("aria-pressed", String(option.getAttribute("data-theme-choice") === current));
  };
  for (const option of doc.querySelectorAll(".theme-option")) {
    option.addEventListener("click", () => {
      chooseTheme(option.getAttribute("data-theme-choice"));
      showTheme();
    });
  }
  showTheme();
  const fold = doc.querySelector(".rail-collapse");
  const showFold = () => fold?.setAttribute("aria-pressed", String(root.dataset.rail === "collapsed"));
  fold?.addEventListener("click", () => {
    if (root.dataset.rail === "collapsed") delete root.dataset.rail; else root.dataset.rail = "collapsed";
    store("amc-rail", root.dataset.rail === "collapsed" ? "collapsed" : null);
    showFold();
  });
  showFold();
  const more = doc.querySelector(".nav-more");
  more?.querySelector(".more-filter")?.addEventListener("input", (event) => {
    const words = String(event.target.value || "").trim().toLowerCase();
    for (const group of more.querySelectorAll(".more-group")) {
      let shown = 0;
      for (const link of group.querySelectorAll("a")) {
        const hit = !words || link.textContent.toLowerCase().includes(words);
        link.classList.toggle("filtered-out", !hit);
        shown += hit ? 1 : 0;
      }
      group.hidden = shown === 0;
    }
  });
  doc.addEventListener("click", (event) => {
    if (more?.open && !more.contains(event.target) && !doc.querySelector("nav.mobile-nav-open")) more.open = false;
  });
  const banner = doc.getElementById("ucBanner");
  if (banner && typeof MutationObserver === "function") {
    new MutationObserver(() => syncStatus(doc)).observe(banner, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
  }
  // Every page script writes "Signed in as <name>" to #status; the rail already says it, so that one line is not shown
  // twice (styles.css hides .status-session). Errors and "Done at" lines in #status still show.
  const status = doc.getElementById("status");
  if (status && typeof MutationObserver === "function") {
    const mark = () => status.classList.toggle("status-session", isSessionLine(status.textContent));
    new MutationObserver(mark).observe(status, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    mark();
  }
}

/** The status line that only says who is signed in (app.js, operator.js and the bench pages write it). */
export const isSessionLine = (text) => /^Signed in as [^\n]*$/.test(String(text ?? "").trim());

/**
 * Escape closes what is open around the focus (brief item 8): the innermost open disclosure, then the phone menu, and
 * puts the focus back on what opened it. <dialog> closes on Escape by itself.
 */
function closeOnEscape(doc) {
  if (!doc.addEventListener || doc.body?.dataset?.escapeBound === "1") return;
  doc.body.dataset.escapeBound = "1";
  doc.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    const active = doc.activeElement;
    // Inside the phone sheet, Escape closes the sheet itself (its "More" list has no visible summary to fold).
    const sheet = active?.closest?.("nav.mobile-nav-open");
    const details = sheet ? null : active?.closest?.("details[open]");
    if (details) {
      details.open = false;
      details.querySelector("summary")?.focus();
      return;
    }
    const nav = doc.querySelector("nav.mobile-nav-open");
    if (nav) {
      const toggle = nav.querySelector(".mobile-nav-toggle");
      // The toggle's own click closes the sheet and puts its "More" label back.
      if (toggle) toggle.click(); else nav.classList.remove("mobile-nav-open");
      toggle?.focus();
    }
  });
}

/** M10/L7: the first Tab stop skips the menu to the page's main content (styles.css shows it only while focused). */
function addSkipLink(doc) {
  const main = doc.querySelector("main");
  if (!main || doc.querySelector("a.skip-link")) return;
  if (!main.getAttribute("id")) main.setAttribute("id", "main-content");
  main.setAttribute("tabindex", "-1");
  const link = doc.createElement("a");
  link.setAttribute("class", "skip-link");
  link.setAttribute("href", `#${main.getAttribute("id")}`);
  link.textContent = "Skip to main content";
  doc.body.insertBefore(link, doc.body.children[0] ?? null);
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => initShell(document));
  else initShell(document);
}

/**
 * A request that got no answer at all. One lost request does not mean AMC stopped: the health read decides. When
 * /healthz answers, the notice says only that one request failed; when it does not, "AMC is not running".
 */
export async function reportNoAnswer(doc = typeof document === "undefined" ? null : document, fetcher = globalThis.fetch, slow = false) {
  let running = false;
  try { running = Boolean((await fetcher("/healthz", { cache: "no-store" }))?.ok); } catch { running = false; }
  if (!running || !slow) showShellNotice(running ? "requestFailed" : "offline", doc);
  return running;
}

/**
 * One shared notice at the top of every page for the two states a page cannot fix itself (C-06, C-11): AMC stopped
 * answering, or the sign-in ended. "offline" checks /healthz every 5 s and says when AMC answers again; Retry reloads.
 * "signedOut" links to sign-in and returns here afterwards; the body's data-session="none" hides actions that need a
 * session (styles.css). Idempotent per kind.
 */
export function showShellNotice(kind, doc = typeof document === "undefined" ? null : document) {
  const main = doc?.querySelector("main");
  if (!main) return;
  let notice = doc.getElementById("shellNotice");
  if (notice?.dataset.kind === kind || (notice?.dataset.kind === "linkDone" && kind === "signedOut")) return;
  if (!notice) {
    notice = doc.createElement("section");
    notice.id = "shellNotice";
    notice.setAttribute("role", "alert");
    main.insertBefore(notice, main.firstChild);
  }
  notice.dataset.kind = kind;
  notice.className = "card banner shell-notice";
  const words = startWords(kind, desktopPreview() && !windowsPreview());
  if (kind === "linkDone" || kind === "limited") {
    notice.innerHTML = `<p><strong>${words.title}</strong> ${words.line}</p>
      <p><a class="button" href="./login">Sign in</a></p>`;
    return;
  }
  if (kind === "signedOut") {
    doc.body.dataset.session = "none";
    const next = `${(doc.location?.pathname || "").split("/").pop() || "home"}${doc.location?.search || ""}`;
    const { title, line } = waitsBehind(next) ?? { title: "Sign in to go on.", line: "Then you come back to this page." };
    notice.innerHTML = `<p><strong>You are signed out.</strong> ${title} ${line}</p>
      <p><a class="button" href="./login?next=${encodeURIComponent(next)}">Sign in</a></p>`;
    return;
  }
  if (kind === "requestFailed") {
    notice.className = "card shell-notice";
    notice.innerHTML = `<p><strong>One request got no answer.</strong> AMC is running, so try again. If it keeps happening, reload the page.</p>
      <p class="row wrap"><button type="button" class="shell-retry">Reload the page</button><button type="button" class="secondary shell-close">Close</button></p>`;
    notice.querySelector(".shell-retry").addEventListener("click", () => doc.defaultView?.location.reload());
    notice.querySelector(".shell-close").addEventListener("click", () => notice.remove());
    return;
  }
  const first = doc.body?.dataset.look === "new" && main.querySelector(".trouble, .w-unavailable");
  if (first) {
    startSheet(doc);
    notice.className = "w-start";
  }
  notice.innerHTML = `${first ? '<div class="w-sun" data-lamp="1.5">' + dial(0, 340) + '</div>' : ""}
    <p><strong>${words.title}</strong> ${words.line}</p>
    <p class="row wrap"><button type="button" class="shell-retry${first ? " btn go" : ""}">Retry</button><span class="muted shell-state">Checking every few seconds…</span></p>`;
  notice.querySelector(".shell-retry").addEventListener("click", () => doc.defaultView?.location.reload());
  const timer = setInterval(async () => {
    try {
      if (!notice.isConnected || notice.dataset.kind !== "offline") return clearInterval(timer);
      const reply = await fetch("/healthz", { cache: "no-store" });
      if (!reply.ok) return;
      clearInterval(timer);
      notice.querySelector(".shell-state").textContent = "AMC is running again. Press Retry to reload this page.";
    } catch { /* still down */ }
  }, 5000);
}
