import { exportWorkspaceBinder } from "./auditBinder.js";
import { recordRows, esc } from "./pageKit.js";
import { renderControlFamilyCard } from "./components/controlFamilyCard.js";
import { renderControlStatusChip } from "./components/controlStatusChip.js";

function reportTime(ts) {
  return Number.isFinite(ts) ? new Date(ts).toLocaleString() : "an unknown date";
}

function familySummary(families) {
  const rows = Array.isArray(families) ? families : [];
  return rows.reduce(
    (acc, family) => {
      acc.pass += Number(family?.statusSummary?.pass ?? 0);
      acc.fail += Number(family?.statusSummary?.fail ?? 0);
      acc.insufficient += Number(family?.statusSummary?.insufficient ?? 0);
      return acc;
    },
    { pass: 0, fail: 0, insufficient: 0 }
  );
}

export async function renderAuditPage(params) {
  const status = await params.apiGet("/status").catch(() => null);
  const policy = await params.apiGet("/audit/policy").catch((error) => ({
    error: error?.message || String(error),
    signature: { valid: false }
  }));
  const activeMap = await params.apiGet("/audit/map/active").catch((error) => ({
    error: error?.message || String(error)
  }));
  const binders = await params.apiGet("/audit/binders").catch(() => ({ cache: { status: "UNAVAILABLE" } }));
  const issue = binders?.cache?.status === "HELD" ? "AMC could not verify the working copy. Ask an owner to check the original files."
    : binders?.cache?.status === "UNAVAILABLE" ? "AMC could not load the report. Check your access and try again." : "";
  const latest = binders?.cache?.workspace || null;
  const families = latest?.sections?.controls?.families || [];
  const summary = familySummary(families);
  const trust = latest?.trust || null;
  const assurance = latest?.sections?.assurance || null;
  const recurrence = latest?.sections?.recurrence || null;

  const warnings = [];
  const auditReadiness = status?.audit || null;
  if (policy?.signature?.valid !== true) warnings.push("AMC could not verify the audit rules.");
  if (activeMap?.signatures?.active?.valid !== true) warnings.push("AMC could not verify the control list.");
  if (auditReadiness?.readyGateOk === false) warnings.push("Some evidence checks are incomplete. Review the details before sharing a report.");
  if (issue) warnings.push(issue);

  const tiles = [
    { label: "Passed", value: summary.pass },
    { label: "Failed", value: summary.fail },
    { label: "Need more evidence", value: summary.insufficient }
  ];
  params.root.innerHTML = [
    params.card("Share selected evidence", `
      <p>Choose individual checks for review. Keep the rest of the workspace private.</p>
      <div class="row wrap">
        <a class="button" href="./auditRequests">Evidence requests</a>
        <a href="./auditBinder">Check a saved report</a>
      </div>`),
    ...warnings.map(warning => `<p role="alert" class="card status-warn">${esc(warning)}</p>`),
    params.card("Workspace report", `
      ${latest ? `<p>Working copy from ${esc(reportTime(latest.generatedTs))}. The signature matches the workspace key.</p>
      <div class="grid">
        ${tiles.map(tile => `<div><div class="muted">${esc(tile.label)}</div><div class="tile-value">${tile.value}</div></div>`).join("")}
      </div>` : issue ? "" : "<p>No report yet. An owner or operator can refresh the working copy.</p>"}
      <p>Saving a full report includes checks beyond any one request. It stays on the Studio computer.</p>
      <div class="row wrap">
        <button id="auditRefreshCache" data-roles="OWNER,OPERATOR">Refresh working copy</button>
        <button id="auditExportNow" data-roles="OWNER" class="secondary">Save full workspace report</button>
      </div>
      <details class="record"><summary>Rules and verification</summary>
      ${latest ? `<p>Trust rating ${renderControlStatusChip(trust?.trustLabel || "INSUFFICIENT_EVIDENCE")}</p>
        <p>Last assurance check ${renderControlStatusChip(assurance?.lastCert?.status || "INSUFFICIENT_EVIDENCE")}</p>` : ""}
      ${recordRows({
        ...(latest ? { binderId: latest.binderId, integrityIndex: trust?.integrityIndex, correlationRatio: trust?.correlationRatio,
          observedShare: trust?.evidenceCoverage?.observedShare, schedule: recurrence } : {}),
        policySignature: policy?.signature || null,
        activeMapSignature: activeMap?.signatures?.active || null,
        readiness: auditReadiness || null
      })}
      </details>`),
    families.length ? params.card("Checks by topic", families.map(renderControlFamilyCard).join("")) : ""
  ].join("");

  params.onAction(document.getElementById("auditRefreshCache"), "click", async () => {
    await params.apiPost("/audit/scheduler/run-now", {
      scopeType: "WORKSPACE",
      scopeId: "workspace"
    });
    await renderAuditPage(params);
  });

  params.onAction(document.getElementById("auditExportNow"), "click", event => exportWorkspaceBinder(params, event.currentTarget));
}
