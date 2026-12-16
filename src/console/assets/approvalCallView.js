// What a person is approving (UX-04): the tool, the change as text (a diff, a command and its folder, a host), the
// working folder and the kind of action in plain words. Studio sends the call only when its recorded arguments hash to
// the digest the signed request binds; otherwise it sends the reason. Everything is escaped and shown as text.
import { esc, moreInfo } from "./pageKit.js";
import { plainCode } from "./plainError.js";

const RISK = { low: "low", medium: "medium", med: "medium", high: "high", critical: "critical" };
const SHOWN_LINES = 40;

function linesHtml(lines) {
  const all = lines.map((line) => esc(line)).join("\n");
  if (lines.length <= SHOWN_LINES) return `<pre class="scroll approval-call-lines">${all}</pre>`;
  return `<pre class="scroll approval-call-lines">${lines.slice(0, SHOWN_LINES).map((line) => esc(line)).join("\n")}</pre>
    <details><summary>Show all ${lines.length} lines</summary><pre class="scroll approval-call-lines">${all}</pre></details>`;
}

/**
 * The one rule for offering Approve (and Dry run only) on a tool-call request, wherever approval controls are drawn
 * (the inbox list and one request's page): only when Studio sent the call and marked it shown whole with nothing
 * secret-shaped in it (`approveHere`). An agent project's own request (`isProjectRequest`) keeps its project rules.
 * This withholds a console control only; who may approve is decided by the server, unchanged.
 */
export function offersApprove(row, isProjectRequest = false) {
  return isProjectRequest || row?.call?.approveHere === true;
}

/** Shown in place of the approve controls to an admin-token session: Studio refuses the token's approvals. */
export const ADMIN_TOKEN_APPROVE_NOTE = "Approving needs a signed-in user, because the admin token names no person. Sign out, then "
  + "sign in with your username and password. If this workspace has no account yet, create the owner account in a terminal "
  + "with amc user init --username <you>.";

export function adminTokenApproveNoteHtml() {
  return `<p class="muted" data-admin-token-approve-note>${esc(ADMIN_TOKEN_APPROVE_NOTE)}</p>`;
}

/**
 * Approve and Dry run only for one request row; for an admin-token session the sentence above instead, never a button
 * that can only fail. Null when the row offers no approval here, so the caller draws its own fallback.
 */
export function approveControlsHtml(row, { isProjectRequest = false, adminToken = false } = {}) {
  if (adminToken) return adminTokenApproveNoteHtml();
  if (!offersApprove(row, isProjectRequest)) return null;
  const id = esc(row.approvalRequestId);
  return `<button data-approve="${id}">Approve</button>
            ${isProjectRequest ? "" : `<button class="secondary" data-sim="${id}" title="Records a simulation-only decision. It does not start a preview or count toward approval to run.">Dry run only</button>`}`;
}

const fact = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;

/** The card shown above one request's decision buttons: facts as short rows, the call itself, the fine print folded. */
export function approvalCallHtml(row) {
  const call = row.call;
  const pending = row.status === "PENDING";
  const heading = pending ? "What you are approving" : "Requested call";
  const rule = esc(row.actionClass ? plainCode(row.actionClass) : "not stated");
  const risk = esc(RISK[row.riskTier] || row.riskTier || "not stated");
  const facts = (more = "") => `<dl class="approval-call-facts">${fact("Tool", esc(row.toolName || "not recorded"))}${fact("Approval rule", rule)}${fact("Approval risk", risk)}${more}</dl>`;
  if (!call) return `<section class="card approval-call"><h3>${heading}</h3>${facts()}<p class="muted">Your role sees the request, not the call details.</p></section>`;
  const covers = `<p class="muted">An approval covers the exact call the agent requested (arguments digest ${esc(String(call.digest || "").slice(0, 16))}…), not any rendering of it.</p>`;
  const guidance = pending ? " Decide it at the terminal where the agent is running, where you see the whole call, or refuse it here." : "";
  if (Array.isArray(call.withheld)) return `<section class="card approval-call"><h3>${heading}</h3>${facts()}<p class="status-bad">This call contains something that looks like a secret (${esc(call.withheld.join(", "))}), so AMC does not show it here.${guidance}</p>${moreInfo("What an approval covers", covers)}</section>`;
  if (call.unavailable) return `<section class="card approval-call"><h3>${heading}</h3>${facts()}<p class="status-bad">The call cannot be shown: ${esc(call.unavailable)}.</p></section>`;
  const folder = call.folder === "." ? "this workspace (the folder AMC runs in); paths below are inside it" : `<code class="approval-folder">${esc(call.folder)}</code>`;
  return `<section class="card approval-call"><h3>${heading}: ${esc(call.title)}</h3>${facts(fact("Working folder", folder))}
    ${call.adjusted ? `<p class="muted">${esc(call.adjusted)}</p>` : ""}
    ${linesHtml(Array.isArray(call.lines) ? call.lines : [])}
    ${call.complete ? moreInfo("What an approval covers", `${covers}<p class="muted">This is the whole call, checked against the signed request.</p>`)
      : `<p class="status-bad">Part of this call is not shown here (it is long, or has hidden or unreadable characters).${pending ? " It cannot be approved from this page." : ""}${guidance}</p>${moreInfo("What an approval covers", covers)}`}
  </section>`;
}
