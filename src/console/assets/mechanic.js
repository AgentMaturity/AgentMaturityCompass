import { stamp } from "./home/facts.js";
import { startTool } from "./look/tool.js";
import { apiGet } from "./api.js";
import { renderGapTable } from "./components/gapTable.js";
import { renderHandholdingSteps } from "./components/handholdingSteps.js";
import { card, moreInfo, recordRows } from "./pageKit.js";
import { plainCodeHtml, plainErrorText } from "./plainError.js";

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderDimensionBars(rows) {
  const items = Array.isArray(rows) ? rows : [];
  return items
    .map((row) => {
      const measured = Math.max(0, Math.min(5, Number(row.measuredAverage || 0)));
      const target = Math.max(0, Math.min(5, Number(row.targetAverage || 0)));
      const measuredPct = `${(measured / 5) * 100}%`;
      const targetPct = `${(target / 5) * 100}%`;
      return `
      <div class="card">
        <strong>${esc(row.dimensionId)}</strong>
        <div class="bar-track" aria-hidden="true"><span class="bar-fill" style="width:${measuredPct}"></span></div>
        <small>Measured ${measured.toFixed(2)}</small>
        <div class="bar-track" aria-hidden="true"><span class="bar-fill" style="width:${targetPct}; background:var(--muted)"></span></div>
        <small>Target ${target.toFixed(2)} | Unknown ${Number(row.unknownCount || 0)}</small>
      </div>
    `;
    })
    .join("");
}

async function main() {
  const root = document.getElementById("app");

  const [gapEnvelope, scheduler, readiness] = await Promise.all([
    // 404: no score yet. A refusal (a record that does not pass its signature check) is shown in its own words.
    apiGet("/mechanic/gap?scope=workspace&empty=ok").then(gap => gap?.empty ? null : gap).catch((error) => (error?.status === 404 ? null : { refused: plainErrorText(error) })),
    apiGet("/forecast/scheduler/status").catch(() => null),
    apiGet("/readyz").catch(() => null)
  ]);
  const gap = gapEnvelope?.gap;
  if (gapEnvelope?.refused) {
    root.innerHTML = card("Mechanic", `<p role="alert">${esc(gapEnvelope.refused)}</p>`);
    return;
  }
  if (!gap) {
    root.innerHTML = card("Mechanic", "<p>No full score yet. Afterwards this page shows your level, your <a href='./equalizer'>goal</a> and the distance for each question. This command works out the score and signs it. Run it in the workspace folder: <code>amc run</code></p>");
    return;
  }

  root.innerHTML = `
    ${card(
      "Mechanic",
      `
      <p class="muted">Measured levels next to the levels you want.</p>
      ${moreInfo("How this page works", `<p>Continuous recurrence uses recurring evidence checkpoints. This dashboard compares measured maturity vs desired targets,
        then guides deterministic upgrades through instrumentation, governance, capabilities, and checkpointing.</p>`)}
      <div class="grid">
        <div><div class="muted">Readiness</div><div class="tile-value">${plainCodeHtml(gap.readiness)}</div></div>
        <div><div class="muted">Integrity</div><div class="tile-value">${Number.isFinite(gap.global?.integrityIndex) ? gap.global.integrityIndex.toFixed(3) : "Not measured yet"}</div></div>
        <div><div class="muted">Correlation</div><div class="tile-value">${typeof gap.global?.correlationRatio === "number" ? gap.global.correlationRatio.toFixed(3) : "Not measured yet"}</div></div>
        <div><div class="muted">Next forecast update</div><div class="tile-value">${scheduler?.scheduler?.nextRefreshTs ? stamp(scheduler.scheduler.nextRefreshTs) : "None planned"}</div></div>
      </div>
    `
    )}
    ${card("5 Dimensions: Measured vs Target", `<div class="grid">${renderDimensionBars(gap.perDimension)}</div>`)}
    ${card("Strategy-failure risks (read only)", recordRows(gap.global?.strategyFailureRisks || {}))}
    ${card("Value dimensions (read only)", recordRows(gap.global?.valueDimensions || {}))}
    ${card("Question Gaps", `<div id="gapTable"></div>`)}
    ${card("Upgrade Autopilot Steps", `<div id="handholdingSteps"></div>`)}
    ${card("Readiness checks", recordRows(readiness || {}))}
  `;
  renderGapTable(document.getElementById("gapTable"), gap);
  renderHandholdingSteps(document.getElementById("handholdingSteps"), [
    { title: "1) Instrumentation", body: "Route model/tool activity through bridge and receipts so unknown scores can become measurable." },
    { title: "2) Governance", body: "Apply signed policy, budget, tools, and approval controls before autonomy increases." },
    { title: "3) Capabilities", body: "Run assurance and transformation actions tied to explicit evidence checkpoints." },
    { title: "4) Checkpoint", body: "Refresh forecast and bench artifacts to measure real progress from observed evidence." }
  ]);
}

void startTool(main);

