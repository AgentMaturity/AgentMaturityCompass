import { stamp } from "../home/facts.js";
function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderWaiverBanner(waiver) {
  if (!waiver) {
    return "";
  }
  const expiresTs = Number(waiver.expiresTs || 0);
  const expiresIso = expiresTs > 0 ? stamp(expiresTs) : "unknown";
  return `
    <div class="card status-warn">
      <strong>An exception is in effect</strong>
      <div class="muted">Exception ID <code>${escapeHtml(waiver.waiverId || "unknown")}</code></div>
      <div class="muted">Ends ${escapeHtml(expiresIso)}</div>
      <div class="muted">Reason ${escapeHtml(waiver.reason || "not given")}</div>
    </div>
  `;
}
