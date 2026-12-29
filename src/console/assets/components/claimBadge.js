// Claim labels for Studio result pages (P0-23). The words come from the server's claimLabel,
// so the console prints what MCP, the API and the CLI print. "Not evaluated" is a neutral state
// with its reason: never 0, never a failure.

// Mirrors renderClaimLegend in src/claims/eligibility/render.ts; tests/claims/claimLabels.test.ts keeps them equal.
const LEGEND = [
  ["Claim kinds", [
    ["Synthetic example (not evidence)", "example values from a labelled example mode; never evidence, never a level"],
    ["Self-reported", "stated by the agent or its operator, or not backed by observed evidence, including results "
      + "stored by AMC 1.x; numeric self-answers reach at most level 1 and never pass a regulated control"],
    ["Observed", "AMC observed the behaviour at runtime or in an executed test"],
    ["Independently reviewed", "approved by an independent reviewer whose key is pinned"]
  ]],
  ["Status dimensions", [
    ["Result", "pass, fail or not evaluated"],
    ["Evidence", "sufficient, incomplete, stale, contradictory or untrusted"],
    ["Enforcement", "none, advisory, observed or enforced at a named boundary"],
    ["Review", "pending, approved, rejected or expired"],
    ["Applicability", "applicable, not applicable with a rationale, or unresolved"]
  ]],
  ["Results", [
    ["Not evaluated", "AMC could not decide from trustworthy evidence; it is never a pass, a partial result or a default score"]
  ]]
];

export const CLAIM_PAGES = new Set(["home", "transparency", "compliance", "assurance", "passport", "industrypacks", "a4",
  "a4Project", "agent", "compass", "diagnosticView", "evidenceDrilldown", "drift",
  "assuranceRun", "assuranceCert", "benchmarks", "benchCompare", "benchPortfolio", "benchRegistry", "compare",
  "forecast", "forecastAgent", "forecastNode", "portfolioForecast", "org", "outcomes", "value", "valueAgent", "valueKpis",
  "auditBinder", "fleet", "systemic"]);

import { mark } from "../look/parts/strength.js";
import { plainCode } from "../plainError.js";

function esc(value) {
  return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function segment(label, name) {
  const prefix = `${name}: `;
  return String(label ?? "").split(" · ").find((part) => part.startsWith(prefix))?.slice(prefix.length);
}

const resultTone = result => result === "pass" ? "pill ok" : result === "fail" ? "pill bad" : "pill";

/** The kind and result, with all five dimensions in the tooltip; the strip's one legend explains the words. */
export function claimBadge(claim) {
  if (!claim || typeof claim.claimKind !== "string") return "";
  const result = claim.statusDimensions?.result;
  const tone = resultTone(result);
  const kind = segment(claim.claimLabel, "Claim") ?? plainCode(claim.claimKind);
  const outcome = segment(claim.claimLabel, "Result") ?? (result === "pass" || result === "fail" ? result : "not evaluated");
  return `<span class="claim-badge ${tone}" data-claim-kind="${esc(claim.claimKind)}" title="${esc(claim.claimLabel)}">`
    + `${esc(kind)} · ${esc(outcome)}</span>`;
}

export function claimLegendHtml() {
  return LEGEND.map(([heading, entries]) => `<h3>${heading}</h3><ul>${entries
    .map(([term, text]) => `<li><strong>${esc(term)}</strong>: ${esc(text)}</li>`).join("")}</ul>`).join("\n");
}

const TOOL_LABELS = {
  synthetic_example: ["made", "Made-up data. This example cannot count as evidence."],
  self_reported: ["said", "AMC has no evidence of its own for this yet. An agent or a person may have said so."],
  observed: ["seen", "AMC recorded what happened."],
  independently_reviewed: ["checked", "An independent reviewer approved this result."]
};

// The short label never upgrades a self-report. Preserve the complete server label in the record.
// `said`: what this very result says, in place of the general sentence for a self-report. The mark stays the same.
export function toolClaim(claim, said) {
  if (typeof claim?.claimKind !== "string") return "";
  const kind = claim.claimKind;
  const result = claim.statusDimensions?.result;
  const [strength, words] = Object.hasOwn(TOOL_LABELS, kind) ? TOOL_LABELS[kind] : ["none", "Not checked yet."];
  const outcome = result === "pass" ? "Reported as passed. " : result === "fail" ? "Reported as failed. " : "";
  const pending = !outcome && ["seen", "checked"].includes(strength) ? " No verdict yet." : "";
  return `<span class="claim-note claim-badge ${resultTone(result)}" data-claim-kind="${esc(kind)}">`
    + `${mark(strength)}<span>${said && kind === "self_reported" ? esc(said) : outcome + words + pending}</span></span>`;
}

export function uncheckedAssessment(reason) {
  return `<details class="assessment-note"><summary>${mark("none")} Not checked yet: the score of this agent <span>Why</span></summary>
    <p>${esc(reason)} <a href="./trust">Check trust settings</a></p></details>`;
}

// AMC asked and kept these answers itself, so the general sentence for a self-report does not fit there.
const TESTS = "Tests do not raise the score. A text check cannot judge the whole answer.";

/** Collapsed, so the strip stays a few lines long. */
export function claimLegend() {
  return `<details id="claim-legend" class="claim-legend"><summary>How to read claim kinds</summary>${claimLegendHtml()}</details>`;
}

/**
 * Shows every claim the page's API calls returned above #app, so a result's label is in sight before the result (Home,
 * the project page and the daily pages move it beside their own results); `onClaims` is api.js's subscription. A page
 * that reloads its results calls the returned reset() first, so a claim the server has since lowered does not stay on the strip.
 */
export function installClaimStrip(page, onClaims) {
  const app = typeof document === "undefined" ? null : document.getElementById("app");
  if (!CLAIM_PAGES.has(page) || !app) return;
  const strip = document.createElement("section");
  strip.id = "claimStrip";
  const tool = document.body?.dataset?.look === "new" && app.parentElement?.matches(".page") && !["home", "agent", "a4", "a4Project"].includes(page);
  // A project says in its own words what is made up. The kinds of claim are for people who switched to Pro.
  strip.className = tool ? "claim-strip" : `card claim-strip${document.body?.dataset?.look === "new" ? " pro" : ""}`;
  app.before(strip);
  // The legend renders once, so a reader who opened it keeps it open while more claims arrive.
  const tag = document.body?.dataset?.look === "new" ? "h2" : "h3";
  if (tool) app.parentElement.insertAdjacentHTML("beforeend", claimLegend());
  strip.innerHTML = tool ? "<div></div>" : `<${tag}>Claims on this page</${tag}><p></p>${claimLegend()}`;
  const badgeLine = strip.querySelector(tool ? "div" : "p");
  const seen = new Map(), said = page.startsWith("assurance") ? TESTS : undefined;
  // A page with no labelled result has nothing to explain: the strip is not shown until one arrives (styles.css).
  const render = () => {
    const claims = [...seen.values()];
    badgeLine.innerHTML = tool ? [...new Set(claims.map((claim) => toolClaim(claim, said)))].join("") : claims.map(claimBadge).join(" ");
    if (tool) {
      const legend = document.getElementById("claim-legend");
      if (!legend) return; // The frame may have ended the session during a read.
      legend.hidden = !claims.length;
      let records = legend.querySelector("pre");
      if (!records) {
        records = document.createElement("pre");
        legend.append(records);
      }
      records.textContent = [...seen.keys()].join("\n");
    }
    strip.classList.toggle("claim-strip-empty", seen.size === 0);
  };
  render();
  function add(claims) {
    for (const claim of claims) seen.set(claim.claimLabel, claim);
    render();
  }
  // A page that reconciles multiple reads can publish the confirmed set explicitly.
  onClaims?.(add);
  return { reset() { seen.clear(); render(); }, replace(claims) { seen.clear(); add(claims); } };
}
