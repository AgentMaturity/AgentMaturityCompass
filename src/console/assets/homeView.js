// Home's own pieces (studio-ui lane): the greeting with its three ways in, "Waiting for you", and the first-steps route.
// app.js renders them; a4.js adds its approval tile to "Waiting for you". Words are short on purpose: everything longer
// stays one click away under "more info".
import { emptyState, esc, pictureCard, routeTrack } from "./pageKit.js";
import { icon } from "./iconSet.js";
import { primaryActionHref, primaryActionLabel } from "./shell.js";
import { packStartHref } from "./a4Html.js";

/** A4's industry picker, plus the existing general builder, task and score shortcuts.
 * @param {{agentId?: string, demoMode?: boolean, access?: string, activation?: {integrity?: {valid: boolean}, progress?: {completed: number}} | null}} [options]
 */
export function homeStartHtml({ agentId = "default", demoMode = false, activation = undefined, access = "owner" } = {}) {
  const first = !demoMode && activation?.integrity?.valid === true && activation.progress?.completed === 0;
  const operator = access === "operator";
  const examples = access !== "off" && (demoMode || operator || access === "owner");
  const build = !examples && access !== "viewer" ? "" : pictureCard({ id: "homeBuildTile",
    href: demoMode || !examples ? "./a4" : operator ? "./a4?new=1" : "./a4?try=1", pictureName: "build",
    title: demoMode ? "Practice with A4" : examples ? "Build an agent" : "View A4 projects",
    line: demoMode ? "Edit a fictional reply and check it." : examples ? "Choose an example or write your own job." : "Review the work and its records." });
  const run = pictureCard({ id: "homeRunTile", href: primaryActionHref(agentId), pictureName: "run",
    title: first ? "Try a sample task" : demoMode ? primaryActionLabel(true) : "Run a task",
    line: first ? "Local stand-in. No API key needed." : "Ask your agent to do something." });
  const hub = examples ? `<div class="a4-hub">
      <div class="a4-hub-start">
        <div class="a4-eyebrow">${icon("build", { size: 18 })} A4 Forge</div>
        <h2 id="homeGreeting">${demoMode ? "Try an industry task" : operator ? "Start an agent project" : "Build and test an agent"}</h2>
        <p>${demoMode ? "Edit a fictional reply and see which checks it passes. No sign-in or model needed." :
          operator ? "Choose an industry pack to set up a project. An owner can run the guided example." :
          "Choose a task, test your agent and tune its answers. Review evidence and approvals before deployment."}</p>
        <div id="homeIndustry" aria-busy="true"><a href="./a4">Browse A4 projects</a></div>
      </div>
      <div id="homePreview" aria-live="polite"></div>
    </div>` : '<h2 id="homeGreeting">Your workspace</h2>';
  return `${hub}
    <h3 class="section-title">What would you like to do?</h3>
    <div class="picture-grid">
      ${first ? run + build : build + run}
      ${pictureCard({ id: "homeCheckTile", href: `./agent?agent=${encodeURIComponent(agentId)}`, pictureName: "check", title: "Check my agent", line: "See its maturity score and gaps." })}
    </div>`;
}

export function homePackPreview(pack, demo, access = "owner") {
  const href = esc(packStartHref(pack.id, demo, access === "owner"));
  return `<div class="a4-example">
    <div class="a4-eyebrow">${icon(pack.stationId, { size: 18 })} Fictional example</div>
    <p class="a4-scenario">${esc(pack.task)}</p>
    <div class="a4-quote">${esc(pack.example)}</div>
    <a class="button" id="homePackStart" href="${href}">${demo ? "Try the example" : access === "operator" ? "Set up this pack" : "Review this task"} ${icon("send", { size: 18 })}</a>
  </div>`;
}

// Load public examples independently of account setup. An unavailable bundle
// leaves the normal A4 entry points usable, even on a slow first load.
export async function mountHomePacks(home, demo, current) {
  const holder = home.querySelector("#homeIndustry"), preview = home.querySelector("#homePreview");
  if (!holder || !preview) return;
  try {
    const [{ examples }, { firstExample, packOptions }] = await Promise.all([import("./a4Examples.js"), import("./a4Practice.js")]);
    if (!holder.isConnected) return;
    const selected = firstExample(examples, current);
    holder.innerHTML = `<label for="homePack">Industry pack</label>
      <select id="homePack" aria-controls="homePreview">${packOptions(examples, selected.id)}</select>
      ${demo ? '<span>Practice only · No records saved</span>' : '<a href="./a4">Agent projects ' + icon("send", { size: 16 }) + '</a>'}`;
    const select = holder.querySelector("select");
    const update = () => { preview.innerHTML = homePackPreview(firstExample(examples, select.value), demo, home.dataset.a4Access); };
    select.addEventListener("change", update);
    update();
  } catch {
    preview.textContent = "Examples could not load. Open A4 to continue.";
  } finally {
    holder.removeAttribute("aria-busy");
  }
}

/**
 * The approvals inbox's tile under "Waiting for you": how many requests wait, with the way to them. `count` is null when
 * this person cannot decide approvals or AMC could not tell, and then there is no tile.
 */
export function approvalsTileHtml(count) {
  if (count === null || count === undefined) return "";
  if (count === 0) return emptyState({ line: "No approval requests are open." });
  // The inbox reads stop at 50 requests (api.js), so a count that reached it is "50+", never a number that may be short.
  const shown = count >= 50 ? "50+" : String(count);
  return `<div class="wait-tile">${icon("approvals", { size: 24 })}<div class="wait-tile-words"><strong>${count === 1 ? "1 approval request is open" : `${esc(shown)} approval requests are open`}</strong>`
    + `<span>Someone must approve or decline before the work goes on.</span></div><a class="button secondary" href="./approvals">Open approvals</a></div>`;
}

/** Shows "Waiting for you" once it holds something, and drops its empty state when a tile arrived. */
export function syncWaiting(doc = document) {
  const section = doc.getElementById("homeWaiting");
  if (!section) return;
  const tiles = section.querySelectorAll(".wait-tile").length;
  if (tiles > 0) for (const empty of section.querySelectorAll(".empty-state")) empty.remove();
  section.hidden = tiles === 0 && section.querySelectorAll(".empty-state").length === 0;
}

/**
 * One action beside the first steps' current waypoint: "Connect an agent" while connecting is next (it opens the connect
 * command under "Other ways in"), otherwise "See the next step" (it opens "Show all steps", which names it). None once all
 * four are done.
 */
export function firstStepActionHtml(activation) {
  const rows = Array.isArray(activation?.milestones) && activation.milestones.length > 0 ? activation.milestones : [{ id: "connected_agent" }];
  const next = rows.find((row) => row?.status !== "COMPLETE");
  if (!next) return "";
  const connect = next.id === "connected_agent";
  return `<p class="route-action"><button type="button" id="homeNextStep" class="secondary" data-next="${connect ? "connect" : "steps"}">`
    + `${connect ? "Connect an agent" : "See the next step"}</button></p>`;
}

const MILESTONE_LABELS = { connected_agent: "Connect", observed_action: "First action", control_decision: "Control on", signed_proof: "Signed record" };

/** The four first steps (connect, a first action, control, a signed record) as a route, from the activation status. */
export function activationRouteHtml(activation) {
  const rows = Array.isArray(activation?.milestones) && activation.milestones.length > 0 ? activation.milestones
    : Object.keys(MILESTONE_LABELS).map((id) => ({ id, status: "WAITING" }));
  const next = rows.findIndex((row) => row?.status !== "COMPLETE");
  const native = rows.find(row => row.id === "observed_action" && row.status === "COMPLETE" && row.evidence?.source === "native_session");
  const labels = native ? { connected_agent: "Session", observed_action: "First turn",
    control_decision: "Decision", signed_proof: "Decision receipt" } : MILESTONE_LABELS;
  const note = native?.evidence?.standIn === true
    ? '<p class="muted">This task used a sample reply. Choose Build an agent to try your own model.</p>'
    : native ? '<p class="muted">AMC checked the record of your first turn. Review the answer for accuracy.</p>' : "";
  return routeTrack(rows.map((row, at) => ({
    label: labels[row.id] ?? row.label ?? "Step",
    hint: row.label || "",
    state: row.status === "COMPLETE" ? "done" : row.status === "BLOCKED" ? "stop" : at === next ? "now" : "todo"
  })), { label: "First steps" }) + note;
}
