import { stamp } from "./home/facts.js";
import { recordRows } from "./pageKit.js";
import { renderFindingCard } from "./components/findingCard.js";
import { renderScoreGauge } from "./components/scoreGauge.js";

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function query(name) {
  const url = new URL(window.location.href);
  return url.searchParams.get(name);
}

function iso(ts) {
  return ts && Number.isFinite(Number(ts)) ? stamp(Number(ts)) : "-";
}

export async function renderAssuranceRunPage(params) {
  let runId = query("runId");
  if (!runId) {
    const rows = await params.apiGet("/assurance/runs");
    const run = Array.isArray(rows?.runs) ? rows.runs[0] : null;
    runId = run?.runId || null;
  }

  if (!runId) {
    params.root.innerHTML = params.card("Assurance run", "<p class='muted'>No test runs yet. <a href='./assurance'>Start a check</a> to see its results here.</p>");
    return;
  }

  const detail = await params.apiGet(`/assurance/runs/${encodeURIComponent(runId)}`);
  const run = detail?.run || null;
  if (run?.runId !== runId || detail.report?.assuranceRunId !== runId || run.scope?.type !== "AGENT" ||
      !run.scope?.id || detail.report?.agentId !== run.scope.id) {
    params.root.innerHTML = params.card("Assurance run", "<p role='alert'>AMC could not verify this report for the selected agent. Check the saved evidence.</p>");
    return;
  }
  const measured = ["PASS", "FAIL"].includes(run.score?.status) && Number.isFinite(run.score?.riskAssuranceScore);
  const result = measured ? (run.score.status === "PASS" ? "Passed" : "Did not pass") : "Not evaluated";

  const findings = Array.isArray(detail?.findings?.findings) ? detail.findings.findings : [];
  const refs = Array.isArray(detail?.traceRefs?.refs) ? detail.traceRefs.refs : [];

  params.root.innerHTML = [
    params.card(
      "Run Summary",
      `
      ${renderScoreGauge({ label: "Risk Assurance Score", score: measured ? run.score.riskAssuranceScore : null, status: run.score?.status || "UNKNOWN" })}
      <div class="grid">
        <div><div class="muted">Run ID</div><div class="tile-value"><code>${escapeHtml(run?.runId || runId)}</code></div></div>
        <div><div class="muted">Generated</div><div class="tile-value">${escapeHtml(iso(run?.generatedTs))}</div></div>
        <div><div class="muted">Scope</div><div class="tile-value">${escapeHtml(`${run?.scope?.type || "?"}:${run?.scope?.id || "?"}`)}</div></div>
        <div><div class="muted">Result</div><div class="tile-value">${result}</div></div>
      </div>
      <div class="muted">Test sets ${(run?.selectedPacks || []).map((row) => `<code>${escapeHtml(row)}</code>`).join(" ") || "None selected"}</div>
      <div class="muted">Checks on the evidence · Integrity ${escapeHtml(String(run?.evidenceGates?.integrityIndex ?? "-"))} · Correlation ${escapeHtml(String(run?.evidenceGates?.correlationRatio ?? "-"))} · Observed ${escapeHtml(String(run?.evidenceGates?.observedShare ?? "-"))}</div>
      `
    ),
    params.card(
      measured ? `Findings (${findings.length})` : "Findings",
      measured && findings.length > 0 ? findings.map((row) => renderFindingCard(row)).join("")
        : `<div class="muted">${measured ? "No findings." : "AMC needs verified results before it can report findings."}</div>`
    ),
    params.card(
      `Trace Refs (${refs.length})`,
      `${recordRows(refs.slice(0, 50))}`
    )
  ].join("");
}
