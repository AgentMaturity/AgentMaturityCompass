import { stamp } from "../home/facts.js";
import { renderBadgeChip } from "./badgeChip.js";
import { workspacePath } from "../pageKit.js";

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function iso(ts) {
  return ts && Number.isFinite(Number(ts)) ? stamp(Number(ts)) : "-";
}

export function renderPassportCard(row) {
  return `
    <div class="card">
      <div class="row spaced"><strong>Made ${esc(iso(row?.generatedTs))}</strong>${renderBadgeChip({ status: row?.status })}</div>
      <div class="muted pro"><code>${esc(workspacePath(String(row?.file ?? "-")))}</code></div>
    </div>
  `;
}
