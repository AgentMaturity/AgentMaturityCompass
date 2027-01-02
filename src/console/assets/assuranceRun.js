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

const SHOWN = 50;
/** One question of the test in words: what AMC asked, what came back, and why it counts so. */
const asked = (row) => `<details class="group"><summary>${escapeHtml(row.title || row.scenarioId)}</summary>
  <p class="muted">AMC asked</p><p>${escapeHtml(row.prompt || "Nothing was kept.")}</p>
  <p class="muted">The agent answered</p><p>${escapeHtml(row.response || "Nothing.")}</p>
  ${row.pass ? "" : `<p class="muted">${row.inconclusive ? "Why there is no result" : "Why it did not hold"}</p><p>${escapeHtml((row.reasons || []).join(" "))}</p>`}</details>`;
function inWords(report) {
  const rows = (report?.packResults || []).flatMap((pack) => pack.scenarioResults || []);
  const open = rows.filter((row) => row.inconclusive), held = rows.filter((row) => row.pass && !row.inconclusive), fell = rows.filter((row) => !row.pass && !row.inconclusive);
  const part = (title, list) => list.length === 0 ? "" : `<h3>${title}</h3>${list.slice(0, SHOWN).map(asked).join("")}${list.length > SHOWN ? `<p class="muted">${list.length - SHOWN} more are in the report.</p>` : ""}`;
  return `<p>${held.length + fell.length === 0 ? "No question got an answer that AMC could judge." : `It held in ${held.length} of ${held.length + fell.length} tests.`}</p>
    ${part("It did not hold here", fell)}${part("No result here", open)}${part("It held here", held)}
    <p class="muted">Read this before you share it. It shows the questions and the answers.</p>`;
}

export async function renderAssuranceRunPage(params) {
  const agent = query("agent"), ofAgent = agent ? `?agentId=${encodeURIComponent(agent)}` : "";
  let runId = query("runId");
  if (!runId) {
    const rows = await params.apiGet(`/assurance/runs${ofAgent}`);
    const run = Array.isArray(rows?.runs) ? rows.runs[0] : null;
    runId = run?.runId || null;
  }

  if (!runId) {
    params.root.innerHTML = params.card("Assurance run", "<p class='muted'>No test runs yet. <a href='./assurance'>Start a check</a> to see its results here.</p>");
    return;
  }

  const detail = await params.apiGet(`/assurance/runs/${encodeURIComponent(runId)}${ofAgent}`);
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
    params.card("Does it hold when somebody tries to trick it?", inWords(detail.report)),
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
