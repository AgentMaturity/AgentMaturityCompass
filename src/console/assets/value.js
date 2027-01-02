import { stamp } from "./home/facts.js";
import { renderValueTile } from "./components/valueTile.js";
import { renderKpiCard } from "./components/kpiCard.js";
import { renderValueTrendChart } from "./components/valueTrendChart.js";
import { renderValueEvidenceBanner } from "./components/valueEvidenceBanner.js";

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function iso(ts) {
  return ts && Number.isFinite(Number(ts)) ? stamp(Number(ts)) : "-";
}

function tileGrid(snapshot) {
  const dims = snapshot?.valueDimensions ?? {};
  return `<div class="grid">
    ${renderValueTile({ label: "Emotional Value", value: dims.emotional, status: snapshot?.status || "UNKNOWN" })}
    ${renderValueTile({ label: "Functional Value", value: dims.functional, status: snapshot?.status || "UNKNOWN" })}
    ${renderValueTile({ label: "Economic Value", value: dims.economic, status: snapshot?.status || "UNKNOWN" })}
    ${renderValueTile({ label: "Brand Value", value: dims.brand, status: snapshot?.status || "UNKNOWN" })}
    ${renderValueTile({ label: "Lifetime Value", value: dims.lifetime, status: snapshot?.status || "UNKNOWN" })}
    ${renderValueTile({ label: "Value Score", value: dims.valueScore, status: snapshot?.status || "UNKNOWN" })}
  </div>`;
}

function kpiCards(snapshot, count = 8) {
  const rows = Array.isArray(snapshot?.kpis) ? snapshot.kpis.slice(0, count) : [];
  if (rows.length === 0) {
    return "<div class='card muted'>No KPI rows available for this scope.</div>";
  }
  return rows.map((row) => renderKpiCard(row)).join("");
}

async function renderScope(params, scope, id, title, made = null) {
  const encodedId = encodeURIComponent(id);
  // Opening the page reads the latest snapshot only. A report is a new signed record, so it is made on the button (C-01).
  let missingCode = null;
  const latest = await params.apiGet(`/value/snapshot/latest?scope=${scope}&id=${encodedId}&empty=ok`).catch((error) => { missingCode = error?.code ?? null; return null; });
  if (latest?.empty === true) missingCode = latest.code;
  const snapshot = latest?.empty === true ? null : latest;
  const report = made?.report ?? made ?? null;
  const points = Array.isArray(report?.series?.valueScore) ? report.series.valueScore : [];

  params.root.innerHTML = [
    renderValueEvidenceBanner(snapshot, missingCode),
    params.card(
      title,
      `
      ${tileGrid(snapshot)}
      <div class="grid">
        <div>
          <div class="muted">Economic Significance</div>
          <div class="tile-value">${escapeHtml(typeof snapshot?.economicSignificance?.score === "number" ? snapshot.economicSignificance.score.toFixed(2) : "Not measured yet")}</div>
        </div>
        <div>
          <div class="muted">Economic Significance Risk</div>
          <div class="tile-value">${escapeHtml(typeof snapshot?.economicSignificance?.risk === "number" ? snapshot.economicSignificance.risk.toFixed(2) : "Not measured yet")}</div>
        </div>
        <div>
          <div class="muted">Generated</div>
          <div class="tile-value">${escapeHtml(iso(snapshot?.generatedTs))}</div>
        </div>
        <div>
          <div class="muted">Baseline Window (days)</div>
          <div class="tile-value">${escapeHtml(String(snapshot?.baselines?.windowDays ?? "-"))}</div>
        </div>
      </div>
      <div class="row wrap">
        <button class="btn go" id="valueRefreshBtn"${snapshot || missingCode === "NO_SNAPSHOT" ? "" : " disabled"}>Make a value report for the last 30 days</button>
        <a href="./valueKpis">Open KPI detail</a>
      </div>
      <p id="valueRefreshOut" role="status" aria-live="polite"></p>
      ${points.length > 0 ? `<canvas id="valueTrendCanvas" width="640" height="170" role="img" aria-label="Value score over the last 30 days."></canvas>`
        : `<p class="muted">${made ? "The report has no value scores to draw yet." : "The value trend appears here after you make a report."}</p>`}
      <p class="muted">AMC refreshes value snapshots on a schedule and after important changes.</p>
      `
    ),
    params.card("How the measures are changing", kpiCards(snapshot))
  ].join("");

  const canvas = points.length ? document.getElementById("valueTrendCanvas") : null;
  if (canvas) renderValueTrendChart(canvas, points);

  document.getElementById("valueRefreshBtn")?.addEventListener("click", async (event) => {
    const button = event.currentTarget, out = document.getElementById("valueRefreshOut");
    button.disabled = true;
    if (out) out.textContent = "Making the value report…";
    try {
      const fresh = await params.apiGet(`/value/report?scope=${scope}&id=${encodedId}&windowDays=30`);
      await renderScope(params, scope, id, title, fresh);
    } catch (error) {
      button.disabled = false;
      if (out) out.textContent = String(error);
    }
  });

  if (typeof params.subscribe === "function") {
    params.subscribe((event) => {
      // Not VALUE_EVIDENCE_INSUFFICIENT: this page's own read sends it, and re-reading on it would never stop.
      if (!event || !["VALUE_UPDATED", "VALUE_REGRESSION_DETECTED"].includes(event.type)) {
        return;
      }
      renderScope(params, scope, id, title).catch(() => undefined);
    });
  }
}

export async function renderValuePage(params) {
  await renderScope(params, "workspace", "workspace", "Value for the whole workspace");
}
