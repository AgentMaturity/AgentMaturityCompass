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
  const unknown = new Set((auto.unknownReasons ?? []).map(row => row.questionId));
  const byDimension = new Map((render.dimensions ?? []).map((row) => [row.dimensionId ?? row.id, row.name]));
  const dimensionScores = new Map();
  for (const question of render.questions ?? []) {
    const dimension = byDimension.get(question.dimensionId) ?? `Dimension ${question.dimensionId}`;
    const current = dimensionScores.get(dimension) ?? [];
    if (!unknown.has(question.qId) && Number.isFinite(measured[question.qId])) current.push(measured[question.qId]);
    dimensionScores.set(dimension, current);
  }
  const dimensionRows = [...dimensionScores.entries()]
    .map(([name, values]) => ({
      name,
      score: values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const insufficient = forecast.status !== "OK";
  // The latest run can have a measured zero even before there are enough runs for a forecast.
  const integrity = latestIntegrity(forecast.series);
  const series = insufficient && integrity === null ? null : forecast.series;
  const riskShort = latestValue(series?.indices ?? {}, "RiskAssuranceRisk");
  const maturityShort = latestValue(series ?? {}, "maturityOverall");
  const unknownCount = (auto.unknownReasons ?? []).length;

  const dimensionGrid = dimensionRows.map((row) => cardRow(row.name, row.score?.toFixed(2) ?? "Not measured yet")).join("");
  const riskGrid = [
    ["EcosystemFocusRisk", latestValue(series?.indices ?? {}, "EcosystemFocusRisk")],
    ["ClarityPathRisk", latestValue(series?.indices ?? {}, "ClarityPathRisk")],
    ["EconomicSignificanceRisk", latestValue(series?.indices ?? {}, "EconomicSignificanceRisk")],
    ["RiskAssuranceRisk", latestValue(series?.indices ?? {}, "RiskAssuranceRisk")],
    ["DigitalDualityRisk", latestValue(series?.indices ?? {}, "DigitalDualityRisk")]
  ]
    .map(([label, value]) => cardRow(keyWords(label), typeof value === "number" ? value.toFixed(1) : "Not measured yet"))
    .join("");
  const valueGrid = [
    ["EmotionalValue", latestValue(series?.value ?? {}, "EmotionalValue")],
    ["FunctionalValue", latestValue(series?.value ?? {}, "FunctionalValue")],
    ["EconomicValue", latestValue(series?.value ?? {}, "EconomicValue")],
    ["BrandValue", latestValue(series?.value ?? {}, "BrandValue")],
    ["LifetimeValue", latestValue(series?.value ?? {}, "LifetimeValue")]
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
      ${insufficient ? `<p class="muted"><strong>Not enough records yet.</strong> Record more runs to see a forecast.</p>` : ""}
    `)}
    ${params.card("Scores by area", `<div class="grid">${dimensionGrid}</div>`)}
    ${params.card("Where the plan could fail", `<div class="grid">${riskGrid}</div>`)}
    ${params.card("What the work is worth", `<div class="grid">${valueGrid}</div>`)}
  `;
}
