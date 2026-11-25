import { renderLine } from "../charts.js";

export function renderValueTrendChart(canvas, points) {
  const values = Array.isArray(points)
    ? points
        .map((row) => Number(row?.value))
        .filter((value) => Number.isFinite(value))
    : [];
  renderLine(canvas, values);
}
