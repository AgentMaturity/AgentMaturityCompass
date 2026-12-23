import { stamp } from "./home/facts.js";
import { esc, keyWords, latestIntegrity } from "./pageKit.js";

function latestValue(series, key) {
  const row = series?.[key];
  const point = row?.points?.[row.points.length - 1];
  return typeof point?.value === "number" ? point.value : null;
}

function cardRow(label, value) {
  return `<div><div class="muted">${esc(label)}</div><div class="tile-value">${esc(value)}</div></div>`;
}

export async function renderCompassPage(params) {
  const agentId = params.currentAgent();
  const [auto, forecast, scheduler, render] = await Promise.all([
    params.apiGet(`/diagnostic/auto-answer?agentId=${encodeURIComponent(agentId)}&empty=ok`),
    params.apiGet(`/forecast/latest?scope=agent&targetId=${encodeURIComponent(agentId)}`),
    params.apiGet("/forecast/scheduler/status").catch(() => null),
    params.apiGet(`/diagnostic/render?agentId=${encodeURIComponent(agentId)}`)
  ]);
  if (auto?.empty === true) {
    params.root.innerHTML = '<section class="card"><h2>No score yet</h2><p><a href="./agent">Open My agent</a> to run a score and see which records support it.</p></section>';
    return;
  }
  const measured = auto.measuredScores ?? {};
  const byDimension = new Map((render.dimensions ?? []).map((row) => [row.dimensionId ?? row.id, row.name]));
  const dimensionScores = new Map();
  for (const question of render.questions ?? []) {
    const dimension = byDimension.get(question.dimensionId) ?? `Dimension ${question.dimensionId}`;
    const current = dimensionScores.get(dimension) ?? [];
    current.push(Number(measured[question.qId] ?? 0));
    dimensionScores.set(dimension, current);
  }
  const dimensionRows = [...dimensionScores.entries()]
    .map(([name, values]) => ({
      name,
      score: values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : 0
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const insufficient = forecast.status === "INSUFFICIENT_EVIDENCE";
  const riskShort = latestValue(forecast.series?.indices ?? {}, "RiskAssuranceRisk");
  const maturityShort = latestValue(forecast.series ?? {}, "maturityOverall");
  const integrity = latestIntegrity(forecast.series);
  const unknownCount = (auto.unknownReasons ?? []).length;

  const dimensionGrid = dimensionRows.map((row) => cardRow(row.name, row.score.toFixed(2))).join("");
  const riskGrid = [
    ["EcosystemFocusRisk", latestValue(forecast.series?.indices ?? {}, "EcosystemFocusRisk")],
    ["ClarityPathRisk", latestValue(forecast.series?.indices ?? {}, "ClarityPathRisk")],
    ["EconomicSignificanceRisk", latestValue(forecast.series?.indices ?? {}, "EconomicSignificanceRisk")],
    ["RiskAssuranceRisk", latestValue(forecast.series?.indices ?? {}, "RiskAssuranceRisk")],
    ["DigitalDualityRisk", latestValue(forecast.series?.indices ?? {}, "DigitalDualityRisk")]
  ]
    .map(([label, value]) => cardRow(keyWords(label), typeof value === "number" ? value.toFixed(1) : "Not measured yet"))
    .join("");
  const valueGrid = [
    ["EmotionalValue", latestValue(forecast.series?.value ?? {}, "EmotionalValue")],
    ["FunctionalValue", latestValue(forecast.series?.value ?? {}, "FunctionalValue")],
    ["EconomicValue", latestValue(forecast.series?.value ?? {}, "EconomicValue")],
    ["BrandValue", latestValue(forecast.series?.value ?? {}, "BrandValue")],
    ["LifetimeValue", latestValue(forecast.series?.value ?? {}, "LifetimeValue")]
  ]
    .map(([label, value]) => cardRow(keyWords(label), typeof value === "number" ? value.toFixed(1) : "Not measured yet"))
    .join("");

  params.root.innerHTML = `
    ${params.card("Latest score", `
      <div class="grid">
        ${cardRow("Agent", agentId)}
        ${cardRow("Maturity", typeof maturityShort === "number" ? maturityShort.toFixed(2) : "Not measured yet")}
        ${cardRow("Integrity", typeof integrity === "number" ? integrity.toFixed(3) : "Not measured yet")}
        ${cardRow("Risk of a change", typeof riskShort === "number" ? riskShort.toFixed(1) : "Not measured yet")}
        ${cardRow("Questions without enough evidence", unknownCount)}
        ${cardRow("Next update", scheduler?.nextRefreshTs ? stamp(scheduler.nextRefreshTs) : "Not measured yet")}
      </div>
      ${insufficient ? `<p class="muted"><strong>Not enough records yet.</strong> The forecast numbers are for information only.</p>` : ""}
    `)}
    ${params.card("Scores by area", `<div class="grid">${dimensionGrid}</div>`)}
    ${params.card("Where the plan could fail", `<div class="grid">${riskGrid}</div>`)}
    ${params.card("What the work is worth", `<div class="grid">${valueGrid}</div>`)}
  `;
}
