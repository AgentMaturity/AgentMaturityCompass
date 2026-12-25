import { exact } from "./look/dates.js";
import { confirmPress, esc, recordRows } from "./pageKit.js";
import { renderEvidenceRefList } from "./components/evidenceRefList.js";
import { renderBinderVerifyPanel } from "./components/binderVerifyPanel.js";

function iso(ts) {
  return Number.isFinite(ts) ? exact(ts) : "Time unavailable";
}

function reportBody(binder) {
  if (binder.v !== 2) return recordRows(binder.sections);
  const { disclosure } = binder;
  const rows = binder.sections.controls.families.flatMap(family => family.controls.map(control =>
    `<li><code>${esc(control.controlId)}</code> · ${esc(control.status.replaceAll("_", " ").toLowerCase())}</li>`));
  return `<p>Request <code>${esc(disclosure.requestId)}</code></p>
    ${rows.length ? `<ul>${rows.join("")}</ul><p>Some checks use shared workspace settings. A pass here does not certify an agent or organization.</p>` : ""}
    ${disclosure.proofIds.length ? `<p>Requested event proofs</p>${renderEvidenceRefList(disclosure.proofIds)}` : ""}
    ${disclosure.artifacts.map(item => `<p>File SHA-256 <code>${esc(item.sha256)}</code></p>`).join("")}
    <p>The signer reports this selection. Check the original approval record before sharing. A proof shows that an event was recorded. It does not verify who approved the release.</p>
    <details><summary>Signed selection</summary>${recordRows(disclosure)}</details>`;
}

export async function exportWorkspaceBinder(params, button) {
  if (!confirmPress(button, "save the full workspace report")) return;
  button.disabled = true;
  try {
    const exported = await params.apiPost("/audit/binder/export", { scopeType: "WORKSPACE", scopeId: "workspace" });
    if (!exported?.binder?.binderId) throw new Error("Check the exported files before trying again.");
    window.location.assign("./auditBinder?binderId=" + encodeURIComponent(exported.binder.binderId));
  } finally { button.disabled = false; }
}

export async function renderAuditBinderPage(params) {
  const listed = await params.apiGet("/audit/binders");
  const exports = Array.isArray(listed?.exports) ? listed.exports : [];
  const id = new URL(window.location.href).searchParams.get("binderId");
  const selected = id ? exports.find(row => row.binderId === id) : exports[0];
  const verify = selected ? await params.apiGet("/audit/binders/" + encodeURIComponent(selected.binderId) + "/verify")
    .catch(error => { if (error.status === 422) return error.data; throw error; }) : null;
  const binder = selected ? verify?.binder : id ? null : listed?.cache?.workspace;
  const integrity = verify?.report?.integrity?.status;
  const show = binder && (!selected || (binder.binderId === selected.binderId && integrity === "pass"));
  const heading = id && !selected ? "AMC couldn’t find that export. Choose a file below."
    : selected && !show ? "AMC could not verify this file. Its results are hidden."
    : selected ? "Saved on the Studio computer"
    : binder ? "Signed working copy. Save a report to check a separate file." : listed?.cache?.status === "HELD" ? "No saved report to show."
    : "No report yet. Save a workspace report or fulfill an approved request.";
  params.root.innerHTML = [
    params.card("Audit binder", `<p>${heading}</p>
      ${listed?.cache?.status === "HELD" ? "<p role='alert'>AMC could not verify the working copy. Its results are hidden. Ask an owner to check the original files.</p>" : ""}
      ${selected ? `<details><summary>File location</summary><p><code>${esc(selected.file)}</code></p></details>` : ""}
      <div class="row wrap">
        <button id="auditBinderRefresh">Refresh</button>
        ${id ? '<a href="./auditBinder">All reports</a>' :
          '<button id="auditBinderExport" data-roles="OWNER" class="secondary">Save full workspace report</button>'}
        <a href="./auditRequests">Evidence requests</a>
        <a href="./audit">Audit overview</a>
      </div>`),
    renderBinderVerifyPanel(verify),
    show ? params.card(binder.v === 2 ? "Selected evidence" : "Workspace report", reportBody(binder)) : "",
    params.card("Saved files", exports.length ? exports.map(row =>
      `<p><a href="./auditBinder?binderId=${encodeURIComponent(row.binderId)}">${esc(iso(row.generatedTs))}</a> ·
        ${esc(row.scopeType)} · ${esc(row.scopeId)} <code>${esc(row.binderId)}</code></p>`).join("") : "<p>No saved files.</p>")
  ].join("");
  params.onAction(document.getElementById("auditBinderRefresh"), "click", () => renderAuditBinderPage(params));
  params.onAction(document.getElementById("auditBinderExport"), "click", event => exportWorkspaceBinder(params, event.currentTarget));
}
