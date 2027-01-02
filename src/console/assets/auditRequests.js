import { pickTeam } from "./pickOne.js";
import { confirmPress, esc } from "./pageKit.js";
import { applyRoleGates, getCurrentUser } from "./api.js";
import { renderRequestCard } from "./components/requestCard.js";
import { adminTokenApproveNoteHtml } from "./approvalCallView.js";

function chooseControl(active) {
  const families = active?.signatures?.active?.valid === true ? active.map?.auditMap?.controlFamilies : null;
  if (!Array.isArray(families)) return '<p role="alert">AMC could not verify the control list. Ask the owner to check the signed audit map.</p>';
  const groups = families.map(family => `<optgroup label="${esc(family.title)}">${family.controls.map(row =>
    `<option value="${esc(row.controlId)}">${esc(row.title)}</option>`).join("")}</optgroup>`).join("");
  return `<label>What should AMC check?
    <select id="auditReqControl"><option value="">Choose a control</option>${groups}</select></label><p id="controlChoice" class="muted" role="status"></p>`;
}

function requestForm(active, agents) {
  const options = (agents?.agents || []).map(row => `<option value="${esc(row.id)}">${esc(row.id)}</option>`).join("");
  return `<p>Select a control to see its result for the last 30 days. Another account must review your request.</p>
    <label>Which records?
      <select id="auditReqScope">
        <option value="WORKSPACE">Whole workspace</option>
        <option value="AGENT">One agent</option>
        <option value="NODE">One team or group</option>
      </select></label>
    <div id="auditAgentChoice" hidden><label>Agent
      <select id="auditReqAgent"><option value="">Choose an agent</option>${options}</select></label></div>
    <div id="auditNodeChoice" hidden><label>Team or group ID<input id="auditReqNode" maxlength="128"></label>
      <p class="muted">You can request controls for a group. For event proofs, choose one agent or the workspace.</p></div>
    ${chooseControl(active)}
    <details><summary>More controls, proofs or file hashes</summary>
      <label>Additional items, separated by commas<input id="auditReqItems" autocomplete="off" placeholder="control:ACCESS_CONTROL.SSO_SCIM"></label>
      <p class="muted">Enter up to 40 items including the control above. Use <code>control:</code> with a control ID,
      <code>proof:</code> with the full proof ID or <code>artifact:</code> with its ID, @ and the 64-character SHA-256 hash.</p>
    </details>
    <div class="row wrap"><button id="auditReqCreate" data-roles="AUDITOR">Request selected evidence</button></div>`;
}

function requestActions(request, params, roles) {
  const { requestId, review } = request;
  if (!review || review.state === "CLOSED" || request.status === "HELD") return "";
  const id = esc(requestId);
  const owner = roles.includes("OWNER");
  const decision = params.adminToken ? adminTokenApproveNoteHtml()
    : review.canReview && (owner || (review.state === "PENDING" && roles.includes("AUDITOR")))
      ? `<button data-roles="${review.state === "PENDING" ? "OWNER,AUDITOR" : "OWNER"}" data-action="approve" data-id="${id}">Approve these items</button>` : "";
  const reject = owner || params.adminToken
    ? `<button data-action="reject" data-id="${id}" class="secondary" data-roles="OWNER">Reject request</button>` : "";
  const fulfill = review.state === "READY" && (owner || roles.includes("OPERATOR") || params.adminToken)
    ? `<button data-roles="OWNER,OPERATOR" data-action="fulfill" data-id="${id}">Save selected evidence</button>` : "";
  return `<div class="row wrap">${decision}${fulfill}${reject}</div>`;
}

function readSelection(root) {
  const value = id => root.querySelector("#" + id)?.value.trim() ?? "";
  const scopeType = value("auditReqScope");
  const scopeId = scopeType === "WORKSPACE" ? "workspace" : value(scopeType === "AGENT" ? "auditReqAgent" : "auditReqNode");
  if (!scopeId) throw new Error(scopeType === "AGENT" ? "Choose the agent first." : "Enter the group ID.");
  const control = value("auditReqControl"), extra = value("auditReqItems");
  const requestedItems = extra ? extra.split(",").map(item => item.trim()) : [];
  if (control) requestedItems.unshift("control:" + control);
  if (!requestedItems.length || requestedItems.includes("")) throw new Error("Select a control or fill in each additional item.");
  return { scopeType, scopeId, requestedItems };
}

export async function renderAuditRequestsPage(params, saved = null) {
  const { root, apiGet, apiPost, onAction } = params;
  const roles = getCurrentUser()?.roles ?? [];
  const auditor = !params.adminToken && roles.includes("AUDITOR");
  const [listed, active, agents] = await Promise.all([apiGet("/audit/requests"),
    apiGet("/audit/map/active").catch(() => null),
    auditor ? apiGet("/agents").catch(() => null) : null]);
  const requests = listed?.requests;
  if (!Array.isArray(requests)) throw new Error("AMC could not load evidence requests.");
  const latest = saved ? params.card("Evidence saved", `<p role="status">Saved only the approved items.
    <a href="./auditBinder?binderId=${encodeURIComponent(saved.binder.binderId)}">Check the saved file</a></p>
    <details><summary>File on the Studio computer</summary><code>${esc(saved.outFile)}</code></details>`) : "";
  const isOpen = request => request.review?.state !== "CLOSED";
  const pending = requests.filter(isOpen);
  const titles = new Map();
  if (active?.signatures?.active?.valid) {
    for (const group of active.map.auditMap.controlFamilies) {
      for (const row of group.controls) titles.set(row.controlId, row.title);
    }
  }
  const card = request => renderRequestCard(request, requestActions(request, params, roles),
    request.controlMapSha256 && request.controlMapSha256 === active?.mapSha256 ? titles : null);
  const form = auditor ? params.card("Ask for evidence", requestForm(active, agents)) : "";
  root.innerHTML = `<div class="audit-selection">` + [
    latest,
    `<div class="row wrap"><button id="auditReqRefresh" class="secondary">Refresh requests</button>
      <a href="./audit">Audit overview</a></div>`,
    ...pending.map(card),
    form && pending.length ? `<details><summary>New evidence request</summary>${form}</details>` : form,
    !requests.length && !auditor ? params.card("No requests yet", "<p>Sign in as an auditor to start a request.</p>") : "",
    ...requests.filter(row => !isOpen(row)).map(card),
    `<details><summary>Who can approve and save?</summary>
      <p>Under the starting rules, an owner and another eligible account approve the exact items. The requester cannot approve.
      Owners and operators can then save a file on the Studio computer.</p></details>`
  ].join("") + "</div>";

  onAction(root.querySelector("#auditReqRefresh"), "click", () => renderAuditRequestsPage(params));
  root.querySelector("#auditReqControl")?.addEventListener("change", event => {
    const id = event.target.value;
    root.querySelector("#controlChoice").textContent = id ? titles.get(id) + " · " + id : "";
  });
  if (auditor) void pickTeam(root.querySelector("#auditReqNode"));
  root.querySelector("#auditReqScope")?.addEventListener("change", event => {
    root.querySelector("#auditAgentChoice").hidden = event.target.value !== "AGENT";
    root.querySelector("#auditNodeChoice").hidden = event.target.value !== "NODE";
  });
  onAction(root.querySelector("#auditReqCreate"), "click", async event => {
    const selection = readSelection(root), button = event.currentTarget;
    button.disabled = true;
    try {
      await apiPost("/audit/requests/create", { ...selection, expectedMapSha256: active?.mapSha256 });
      await renderAuditRequestsPage(params);
    } finally { button.disabled = false; }
  });
  for (const button of root.querySelectorAll("button[data-action][data-id]")) {
    onAction(button, "click", async () => {
      const { action, id } = button.dataset;
      const request = requests.find(row => row.requestId === id);
      if (!request) return;
      const path = "/audit/requests/" + encodeURIComponent(id);
      if (action !== "fulfill" && !confirmPress(button, action === "approve" ? "approve these items" : "reject this request")) return;
      button.disabled = true;
      try {
        let out;
        if (action === "approve") {
          const reason = "Reviewed the selected items in Studio";
          if (request.review.state === "NEEDS_OWNER") {
            await apiPost(path + "/approve", { reason, expectedEvidenceDigestSha256: request.review.requestSha256 });
          } else {
            if (!request.pendingApprovalRequestId || !request.review.approvalDigestSha256) throw new Error("Refresh before approving.");
            await apiPost("/approvals/requests/" + encodeURIComponent(request.pendingApprovalRequestId) + "/decide", {
              decision: "APPROVE_EXECUTE", reason, expectedRequestDigestSha256: request.review.approvalDigestSha256
            });
          }
        } else if (action === "reject") await apiPost(path + "/reject", {});
        else if (action === "fulfill") out = await apiPost(path + "/fulfill", {});
        window.dispatchEvent?.(new Event("amc-requests-changed")); // the number beside Approvals counts again (look/frame.js)
        await renderAuditRequestsPage(params, out?.export);
      } finally { button.disabled = false; }
    });
  }
  applyRoleGates(root);
}
