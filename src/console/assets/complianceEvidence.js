import { toolClaim, claimLegend } from "./components/claimBadge.js";
import { esc, recordDetails } from "./pageKit.js";

const periods = { "1d": "Last 24 hours", "7d": "Last 7 days", "14d": "Last 14 days", "30d": "Last 30 days", "90d": "Last 90 days" };
const pct = value => Number.isFinite(value) ? (value * 100).toFixed(1).replace(/\.0$/, "") + "%" : "No score yet";
const list = values => `<ul>${values.map(value => `<li>${esc(value)}</li>`).join("")}</ul>`;
const option = (id, label, selected) => `<option value="${esc(id)}"${id === selected ? " selected" : ""}>${esc(label)}</option>`;

export function evidenceSelection(catalog, url, agent) {
  const query = url.searchParams;
  const one = (key, fallback) => query.has(key) ? query.getAll(key).length === 1 ? query.get(key).trim() : "" : fallback;
  const framework = one("framework", "SOC2").toUpperCase();
  const station = one("station", "");
  const period = one("window", "14d");
  const family = catalog.frameworks.find(row => row.id === framework);
  const area = catalog.stations.find(row => row.id === station);
  const problem = !family ? "Choose a listed framework to see evidence." :
    (station && !area) || query.getAll("station").length > 1 ? "Choose a station or all stations." :
    !Object.hasOwn(periods, period) ? "Choose a time period." :
    query.getAll("agent").length > 1 ? "Choose one agent." : "";
  const html = `<section class="card checks-form">
    <h2>Evidence by framework</h2>
    <p>Choose a framework for <strong>${esc(agent)}</strong>. Filter by station to focus on your industry.</p>
    <form action="./compliance" method="get">
      <input type="hidden" name="agent" value="${esc(agent)}">
      <label>Framework<select name="framework" required>
        ${family ? "" : '<option value="" disabled selected>Choose a framework</option>'}
        ${catalog.frameworks.map(item => option(item.id, item.name, framework)).join("")}
      </select></label>
      <label>Station<select name="station">
        ${option("", "All stations", area ? station : "")}
        ${catalog.stations.map(item => option(item.id, item.name, station)).join("")}
      </select></label>
      <label>Period<select name="window">${Object.entries(periods).map(([id, label]) => option(id, label, period)).join("")}</select></label>
      <button class="btn go" type="submit">Show evidence</button>
    </form>
    <p role="status" class="muted" id="checkStatus">${esc(problem)}</p>
  </section>`;
  return { html, problem, family, station: area?.id, area: area?.name ?? "All stations", period, periodName: periods[period] };
}

function checkRow(item) {
  const label = item.descoped ? "Outside scope" : toolClaim({ ...item, statusDimensions: item.dimensions }) || "Needs evidence";

  const refs = item.evidenceRefs ?? [];
  const reasons = [...new Set([...(item.notEvaluatedReasons ?? []), ...(item.reasons ?? [])])];
  return `<details data-check class="check-row">
    <summary><span>${esc(item.category)}</span> <span class="check-result">${label}</span></summary>
    <p>${esc(item.description)}</p>
    ${item.descoped ? `<p>${esc(item.descoped)}</p>` : ""}
    ${reasons.length ? list(reasons) : ""}
    ${item.neededToSatisfy?.length ? `<strong>What to collect</strong>${list(item.neededToSatisfy)}` : ""}
    <p>Evidence linked to this check · ${refs.length}</p>
    ${refs.length ? list(refs.map(row => row.eventType + " · " + row.eventId + " · " + row.eventHash)) : ""}
    ${recordDetails(item, "Check details and evidence decisions")}
  </details>`;
}

function mappingStatus(verify, report) {
  if (verify.valid && report.configTrusted) return "AMC verified the workspace mapping signature. This checks who signed the mapping and whether it changed.";
  if (verify.reason === "compliance maps missing" && !report.configTrusted)
    return "This workspace has no signed mapping file. Review the built-in checks with your owner before relying on the results.";
  return "AMC could not verify the mapping signature for this report. Ask a workspace owner to review the configuration.";
}

function sources(tiers) {
  if (!tiers || !(tiers.observed + tiers.attested + tiers.selfReported > 0))
    return "No eligible events were available for this breakdown.";
  return `${pct(tiers.observed)} observed · ${pct(tiers.attested)} attested · ${pct(tiers.selfReported)} self-reported.`;


}

export function complianceEvidence(selection, verify, report, fleet, flags) {
  const { family, area, periodName } = selection;
  const { score, satisfied, missing, notEvaluated, evaluated } = report.coverage;
  const items = report.categories;
  const count = items.filter(item => !item.descoped).length;
  const status = report.familyReview?.status;
  const review = status === "experimental" || !status ? "Experimental" : esc(status);
  const absent = items.length === 0;
  const summary = absent ? "No mapped checks for this selection. Try all stations or another framework." :
    !count ? "The listed checks are outside the scope of this assessment." : !evaluated ?
    "AMC could not assess any checks. Open a check below to see what evidence it needs." :
    `AMC assessed ${evaluated} of ${count} checks. Coverage counts passes across all ${count}, including checks that still need evidence.`;
  return `<section id="complianceEvidence" class="card">
    <div class="check-heading"><div><p class="muted">${esc(area)} · ${esc(periodName)}</p>
      <h2>${esc(family.id)} · ${esc(report.agentId)}</h2><p class="muted">${esc(family.name)}</p></div>
      <div><span class="muted">Coverage</span><strong>${pct(score)}</strong></div></div>
    <p data-claim-for="report">${toolClaim(report)}</p>
    <p>${esc(summary)}</p>
    ${count ? `<div class="check-counts">
      <span><strong>${esc(satisfied)}</strong> Passed</span>
      <span><strong>${esc(missing)}</strong> Gaps found</span>
      <span><strong>${esc(notEvaluated)}</strong> Awaiting evidence</span>
    </div>` : ""}
    <p class="check-note"><strong>${review} mappings.</strong> AI drafted these checks. A qualified expert has yet to approve them. Ask your reviewer which rules apply. This report cannot certify compliance.</p>
    ${flags}
    <div class="check-source"><strong>Mapping signature</strong>
      <p data-claim-for="mapping">${toolClaim(verify)}</p>
      <p>${esc(mappingStatus(verify, report))}</p>
    </div>
    ${items.length ? `<h3>Checks</h3>${items.map(checkRow).join("")}` : ""}
    ${count ? `<h3>Evidence for this agent</h3>
    <p>These percentages cover all frameworks and stations for this agent during the selected period.</p>
    <p>${esc(sources(report.trustTierCoverage))}</p>
    <p>Self-reported includes records that AMC could not independently confirm. If the chain fails verification, AMC puts every eligible event in this group. This label does not identify the author.</p>
    <p class="muted">AMC uses this workspace’s monitor key to check ledger records. An outside reviewer needs a trusted copy of that key to verify the records independently.</p>
    ` : ""}
    ${recordDetails(report, "Full report and limits")}
    <h3>Across this workspace</h3>
    ${fleet ? `<p data-claim-for="fleet">${toolClaim(fleet)}</p><p>Same framework, station and period for each agent.</p>
        <ul>${fleet.agents.map(row => `<li data-claim-for="agent">${esc(row.agentId)} · ${pct(row.score)}<br>${toolClaim(row.claim)}</li>`).join("")}</ul>
        ${recordDetails(fleet, "All agent results")}` : "<p>Other agent results are unavailable. Try again later.</p>"}
    ${claimLegend()}
  </section>`;
}
