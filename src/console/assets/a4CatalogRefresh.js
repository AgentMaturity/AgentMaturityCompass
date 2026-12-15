// Local recovery when a signed A4 plan still pins an earlier source catalog.
// Always show the exact comparison before a click. No automatic retry of writes.
import { apiNativeRequest } from "./api.js";
import { esc } from "./a4Html.js";
import { API, errorText, guarded, me, notice, root } from "./a4Send.js";

const path = `${API}/catalog-refresh`;
const names = { request: "Request review", approve: "Approve update", deny: "Decline update", apply: "Apply reviewed update", check: "Check for decisions" };
const action = (id) => `<button type="button" data-catalog="${id}"${id === "check" || id === "deny" ? ' class="secondary"' : ""}>${names[id]}</button>`;

function guidance(view) {
  if (view.status === "STALE") return "An earlier vote no longer counts. Ask the owner to start a new review.";
  if (view.status === "APPLIED") return "Close and reopen Studio to resume normal work. No agent ran during this update.";
  if (view.canApply) return "You requested this update. Apply it to resume storage checks against the updated plan.";
  if (view.status === "QUORUM_MET") return "The review has enough votes. The owner who requested it can now apply the update if every reviewer is still eligible.";
  if (view.canVote) return "Review the changes below. Approve only if the sources and their scope are right for this task.";
  if (view.status === "PENDING") return view.requester
    ? "Ask separate reviewers to sign in and open Agent projects. You can check their decisions here."
    : "This review is waiting for another eligible person. You can check for decisions here.";
  const reason = { DENIED: "A reviewer declined this update. ", EXPIRED: "The review expired. ", CANCELLED: "The review was cancelled. " };
  return (reason[view.status] ?? "") + (view.canRequest ? "Request a review to start. You cannot approve your own request." :
    "A workspace owner can request a review. Sign in again once it is open.");
}

function source(label, row) {
  const link = /^https:\/\/[^\s]+$/i.test(row.url)
    ? `<a href="${esc(row.url)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${esc(row.url)}</a>`
    : esc(row.url);
  return `<p><strong>${label}</strong> · ${esc(row.edition)}<br>${link}<br>
    ${row.sha256 ? `Retrieved ${esc(row.retrievedAt)} · SHA-256<br><code>${esc(row.sha256)}</code>` : "No retrieved copy was verified."}</p>`;
}

function reference({ previous, updated, applicability, inScope }) {
  const scope = applicability === "outside_plan" ? "Outside this plan" : applicability === "unresolved" ? "Needs a scope check" :
    applicability === "applicable" && inScope ? "In this plan" : "Outside this task’s scope";
  return `<details class="catalog-source">
    <summary>${esc(updated.controlId)} · ${esc(updated.citationKey)} · ${scope}</summary>
    ${previous.sha256 && updated.sha256 === previous.sha256 ? "<p>The two retrieved copies match. The reference details changed.</p>" : ""}
    ${source("Previous source", previous)}${source("Updated source", updated)}</details>`;
}

function details(view) {
  const controls = view.changedControls.filter(row => row.applies !== "not_applicable");
  const hashes = [["Original plan", view.originalPlan], ["Updated plan", view.updatedPlan], ["Unchanged policy", view.policyDigest],
    ["Storage settings", view.storageRegistrySha256], ["Approval rules", view.approvalPolicySha256],
    ["Comparison", view.reviewDigest], ["Review request", view.requestDigest]].filter(([, value]) => value);
  return `<details><summary>Check what changed</summary>
    <p>${controls.length ? "These controls have updated references in this plan." : "No applicable control changed version."}</p>
    ${controls.length ? `<ul class="a4-rows">${controls.map(row => `<li><code>${esc(row.id)}</code> ${esc(row.title)}</li>`).join("")}</ul>` : ""}
    <p>All ${esc(view.requirementCount)} decisions match. The catalog is experimental. A source may have changed meaning even if AMC reached the same decision.</p>
    ${view.sourceChanges.length ? `<h3>${view.sourceChanges.length} source changes across the catalog</h3>
      <p>Expand a reference to compare editions. Links open the publisher’s site in a new tab.</p>
      ${view.sourceChanges.map(reference).join("")}` : "<p>The source references are unchanged.</p>"}
    <ul class="a4-rows">${hashes.map(([label, value]) => `<li>${label}<br><code>${esc(value)}</code></li>`).join("")}</ul></details>`;
}

function draw(view) {
  const applied = view.status === "APPLIED";
  const status = view.status === "STALE" ? "Review needed again" : view.status === "NEW" ? `Needs approval from at least ${view.required} other accounts` :
    `${view.received} of ${view.required} approvals recorded`;
  root.innerHTML = `<section class="card a4-card" id="catalogReview" aria-labelledby="catalogTitle">
    <p class="muted">${esc(view.projectName)} · Catalog ${esc(view.before)} → ${esc(view.after)}</p>
    <h2 id="catalogTitle" tabindex="-1">${applied ? "Update applied" : "Work is paused for a catalog review"}</h2>
    <p>AMC checked the original instructions against the updated catalog. The agent keeps the same permissions, tool limits and evidence requirements.</p>
    ${applied ? "" : `<p>The catalog adds industry choices${view.changedControls.length ? " and updates source references" : ""}. This review can update the references on this workspace’s active plan.</p>`}
    ${applied ? "" : `<p>Check each change for this workspace. AMC checks separate accounts. You need to confirm who controls them.
      If a source is wrong, decline the update. After applying, pause the agent and request a full plan review to correct it.</p>`}
    <p role="status"><strong>${esc(status)}</strong>${["PENDING", "QUORUM_MET"].includes(view.status) && view.expiresAt ?
      ` · Review by ${esc(new Date(view.expiresAt).toLocaleString())}` : ""}</p>
    <p>${esc(guidance(view))}</p>
    ${details(view)}
    <p role="alert" class="status-bad" hidden></p>
    <p class="row">${applied ? `<span>Restart Studio to continue.</span>` :
      (view.canRequest ? action("request") : "") + (view.canVote ? action("approve") + action("deny") : "") +
      (view.canApply ? action("apply") : "") + action("check")}</p>
  </section>`;
  const card = root.querySelector("#catalogReview");
  for (const button of card.querySelectorAll("button[data-catalog]")) {
    button.addEventListener("click", () => guarded(async () => {
      const action = button.dataset.catalog;
      try {
        const body = { action, reviewDigest: view.reviewDigest, ...(action === "request" ? {} :
          { approvalRequestId: view.approvalRequestId, requestDigest: view.requestDigest }) };
        draw(await apiNativeRequest(path, action === "check" ? {} : { method: "POST", body, nativeCsrfToken: me?.nativeCsrfToken }));
        root.querySelector("#catalogTitle")?.focus();
      } catch (error) {
        const alert = card.querySelector('[role="alert"]');
        alert.textContent = `${errorText(error)} Reload to check the latest status before trying again.`;
        alert.hidden = false;
        for (const item of card.querySelectorAll("button")) item.disabled = item.dataset.catalog !== "check";
      }
    }));
  }
}

export async function showCatalogReview() {
  const view = await apiNativeRequest(path);
  if (notice) notice.hidden = true;
  draw(view);
}
