// Home's own pieces (studio-ui lane): the greeting with its three ways in, "Waiting for you", and the first-steps route.
// app.js renders them; a4.js adds its approval tile to "Waiting for you". Words are short on purpose: everything longer
// stays one click away under "more info".
import { emptyState, esc, pictureCard, routeTrack } from "./pageKit.js";
import { icon } from "./iconSet.js";
import { primaryActionHref, primaryActionLabel } from "./shell.js";

/** The greeting and the three ways in.
 * @param {{agentId?: string, demoMode?: boolean, activation?: {integrity?: {valid: boolean}, progress?: {completed: number}} | null}} [options]
 */
export function homeStartHtml({ agentId = "default", demoMode = false, activation = undefined } = {}) {
  const first = !demoMode && activation?.integrity?.valid === true && activation.progress?.completed === 0;
  const build = pictureCard({ id: "homeBuildTile", href: demoMode ? "./a4" : "./a4?try=1", pictureName: "build", title: "Build an agent", line: "Choose an example, set limits and try it." });
  const run = pictureCard({ id: "homeRunTile", href: primaryActionHref(agentId), pictureName: "run",
    title: first ? "Try a sample task" : demoMode ? primaryActionLabel(true) : "Run a task",
    line: first ? "Local stand-in. No API key needed. Review the prompt before you run it." : "Ask your agent to do something." });
  return `<h2 id="homeGreeting">What would you like to do?</h2>
    <p>${first ? "Start with a sample task to see what AMC records." : "Build an agent, give it a task, or see how it is doing."}</p>
    <div class="picture-grid">
      ${first ? run + build : build + run}
      ${pictureCard({ id: "homeCheckTile", href: `./agent?agent=${encodeURIComponent(agentId)}`, pictureName: "check", title: "Check my agent", line: "Its score and what to fix." })}
    </div>`;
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
