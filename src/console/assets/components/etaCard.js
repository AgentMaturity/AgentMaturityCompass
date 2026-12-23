import { plainCode } from "../plainError.js";

function f(num) {
  return Number.isFinite(num) ? num.toFixed(2) + " days" : "Not measured yet";
}

function htmlEscape(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderEtaCard(container, eta) {
  if (!container) {
    return;
  }
  if (!eta || eta.status !== "OK") {
    const history = "AMC needs more completed runs to estimate a date.";
    const reasons = Array.isArray(eta?.reasons) ? eta.reasons.map(reason =>
      reason === "insufficient completion history" ? history : plainCode(reason)) : [];
    container.innerHTML = `<p class="muted">Not known yet. ${htmlEscape(reasons.join(". ") || history)}</p>`;
    return;
  }
  container.innerHTML = `
    <div class="grid">
      <div><div class="muted">Optimistic</div><div class="tile-value">${f(eta.optimisticDays)}</div></div>
      <div><div class="muted">Expected</div><div class="tile-value">${f(eta.expectedDays)}</div></div>
      <div><div class="muted">Conservative</div><div class="tile-value">${f(eta.conservativeDays)}</div></div>
    </div>
  `;
}

