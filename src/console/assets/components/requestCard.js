import { esc } from "../pageKit.js";

function itemHtml(item, titles) {
  if (item.kind === "CONTROL") return `${esc(titles?.get(item.controlId) || "Control result")} <code>${esc(item.controlId)}</code>`;
  if (item.kind === "PROOF") return `Event proof <code>${esc(item.id)}</code>`;
  return `File <code>${esc(item.id)}</code> SHA-256 <code>${esc(item.sha256)}</code>`;
}

export function renderRequestCard(request, actions, titles) {
  if (request.status === "HELD") return `<article class="card">
    <h2>Request on hold</h2>
    <p role="alert">AMC could not verify this request. Its contents are hidden. Ask an owner to check the original signed files.</p>
    <p>File ID <code>${esc(request.requestId)}</code></p>
  </article>`;
  const review = request.review;
  const count = Number.isInteger(review?.required) ? `<p>${esc(review.received)} of ${esc(review.required)} approvals recorded.</p>` : "";
  const step = {
    HELD: review?.approvalUsed
      ? "Approval used. Check the saved report and its receipt. If the file is missing, ask an auditor for a new request."
      : "This request is on hold. Check the signed approval and the workspace rules before continuing.",
    NEEDS_OWNER: "Waiting for the workspace owner.",
    PENDING: "Waiting for another eligible account.",
    READY: "Ready to save the approved items.",
    CLOSED: request.status === "FULFILLED" ? "Selected evidence saved." : "Request rejected."
  }[review?.state] ?? "AMC could not check this request.";
  const scope = request.scope.type === "WORKSPACE" ? "Whole workspace" :
    (request.scope.type === "AGENT" ? "Agent " : "Team or group ") + request.scope.id;
  return `<article class="card">
    <h2>${esc(scope)}</h2>
    <p>${esc(step)}</p>${count}
    <ul>${request.requestedItems.map(item => `<li>${itemHtml(item, titles)}</li>`).join("")}</ul>
    ${actions}
    <details><summary>Request record</summary>
      <p>Request ID <code>${esc(request.requestId)}</code></p>
      <p>Requester account digest <code>${esc(request.requesterUserIdHash)}</code></p>
      <p>Request digest <code>${esc(review?.requestSha256)}</code></p>
      ${request.pendingApprovalRequestId ? `<p>Approval ID <code>${esc(request.pendingApprovalRequestId)}</code></p>` : ""}
      ${(request.approvals || []).map(row => `<p>${esc(row.role)} account digest <code>${esc(row.userIdHash)}</code></p>
        <p>Decision reference <code>${esc(row.approvalEventHash)}</code></p>`).join("")}
      ${request.fulfillment ? `<p>File SHA-256 <code>${esc(request.fulfillment.binderSha256)}</code></p>` : ""}
    </details>
  </article>`;
}
