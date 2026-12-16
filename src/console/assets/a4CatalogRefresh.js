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

function publisherLink(url) {
  return /^https:\/\/[^\s]+$/i.test(url)
    ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${esc(url)}</a>`
    : esc(url);
}

function source(label, row) {
  const link = publisherLink(row.url);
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

const referenceLabels = { officialHostsNote: "publisher policy", reviewWindowDays: "review period in days", note: "note", keyDates: "dates", agentObligations: "duties", openQuestions: "open questions", sources: "sources",
  citation: "citation", lastReviewed: "review date", instrument: "title", bindingForce: "legal force", verified: "verification",
  taskStatus: "review status", affectedPacks: "packs", provenance: "source notes", codeSurfaces: "features", digestRows: "records",
  catalogueIds: "catalog IDs", ref: "reference", retrievedAt: "retrieved", fetched: "retrieved successfully", id: "ID" };

function referenceValue(value) {
  if (value == null) return "None recorded";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.length
    ? `<ul>${value.map(item => `<li>${referenceValue(item)}</li>`).join("")}</ul>` : "None recorded";
  if (typeof value === "object") return Object.entries(value).map(([key, item]) => {
    const label = referenceLabels[key] ?? key;
    if (key === "url") return publisherLink(item);
    return `<span><strong>${esc(label.charAt(0).toUpperCase() + label.slice(1))}</strong> ${referenceValue(item)}</span>`;
  }).join("<br>");
  return esc(value);
}

function comparisonFields(fields) {
  return fields.map(({ field, previous, updated }) => `<div class="catalog-comparison">
    <div><h4>Previous ${esc(referenceLabels[field] ?? field)}</h4>${referenceValue(previous)}</div>
    <div><h4>Updated ${esc(referenceLabels[field] ?? field)}</h4>${referenceValue(updated)}</div></div>`).join("");
}

function registerReview(change) {
  if (!change || change.original === change.updated) return "";
  return `<h3>${change.changes.length} changes to the regulatory register</h3>
    <p>These entries cover all fields. Check which ones apply here. Previous text shows what AMC recorded at the time.
    Confirm the current rules with the publisher before you act.</p>
    ${change.changes.map(row => `<details class="catalog-rule-change">
      <summary>${row.added ? "Added · " : ""}${esc(row.title)} · ${esc(row.id)}</summary>
      <p>${esc(row.stations.join(" · "))}</p>
      ${comparisonFields(row.fields)}
    </details>`).join("")}
    ${change.policyChanges?.length ? `<details class="catalog-register-policy"><summary>Changes to the register policy</summary>
      ${comparisonFields(change.policyChanges)}</details>` : ""}
    ${change.addedHosts.length ? `<p>New publisher domains · ${esc(change.addedHosts.join(", "))}</p>` : ""}
    ${change.removedHosts.length ? `<p>Removed publisher domains · ${esc(change.removedHosts.join(", "))}</p>` : ""}
    <p>Previous register<br><code>${esc(change.original)}</code><br>Updated register<br><code>${esc(change.updated)}</code></p>`;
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
      ${view.sourceChanges.map(reference).join("")}` : "<p>The control citations are unchanged.</p>"}
    ${registerReview(view.registerChange)}
    <ul class="a4-rows">${hashes.map(([label, value]) => `<li>${label}<br><code>${esc(value)}</code></li>`).join("")}</ul></details>`;
}

function draw(view) {
  const applied = view.status === "APPLIED";
  const status = view.status === "STALE" ? "Review needed again" : view.status === "NEW" ? `Needs approval from at least ${view.required} other accounts` :
    `${view.received} of ${view.required} approvals recorded`;
  root.innerHTML = `<section class="card a4-card" id="catalogReview" aria-labelledby="catalogTitle">
    <p class="muted">${esc(view.projectName)} · Catalog ${esc(view.before)}${view.before === view.after ? " · Reference update" : ` → ${esc(view.after)}`}</p>
    <h2 id="catalogTitle" tabindex="-1">${applied ? "Update applied" : "Work is paused for a catalog review"}</h2>
    <p>AMC checked the original instructions against the updated catalog. The agent keeps the same permissions, tool limits and evidence requirements.</p>
    ${applied ? "" : `<p>${view.before === view.after ? "The catalog version stayed the same. The regulatory register changed." : "The catalog adds industry choices and updates references."} The review can update this workspace’s active plan.</p>`}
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
