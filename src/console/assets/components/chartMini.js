import { renderLine } from "../charts.js";

export function renderChartMini(canvas, values) {
  const safe = Array.isArray(values) ? values : [];
  renderLine(canvas, safe.map((value) => Number(value || 0)));
}

