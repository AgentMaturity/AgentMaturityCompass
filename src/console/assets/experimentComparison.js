import { esc, recordDetails } from "./pageKit.js";

const missing = "Unavailable";
const format = new Intl.NumberFormat("en", { maximumFractionDigits: 6 });
const number = (value) => (Number.isFinite(value) ? format.format(value) : missing);

function coverage(counts) {
  if (!counts || ![counts.pairedCases, counts.cases, counts.excludedCases].every(Number.isSafeInteger)) return missing;
  return `${counts.pairedCases} of ${counts.cases} paired · ${counts.excludedCases} excluded`;
}

function costPerSuccess(report, side) {
  const successes = report.counts?.[side + "Successes"];
  return successes === 0 ? null : report[side + "CostPerSuccess"];
}

function costRatio(baseline, candidate) {
  if (![baseline, candidate].every((value) => Number.isFinite(value) && value >= 0)) return missing;
  if (baseline === 0) return candidate === 0 ? "Undefined (both zero)" : "Unbounded (zero baseline)";
  return `${number(candidate / baseline)}×`;
}

export function experimentSummaryCells(row) {
  const report = row.latestRunProblem ? null : row.latestRun;
  const status = row.latestRunProblem
    ? `Report refused: ${esc(row.latestRunProblem)}`
    : !report
    ? "No run"
    : report.schemaVersion === 2
    ? "Report available"
    : "Legacy report";
  const measurable =
    report &&
    (report.schemaVersion !== 2 || (Number.isSafeInteger(report.counts?.pairedCases) && report.counts.pairedCases > 0));
  return `<td>${status}</td><td>${coverage(report?.counts)}</td>
    <td>${
      measurable && Number.isFinite(report.upliftSuccessRate) ? number(100 * report.upliftSuccessRate) : missing
    }</td>
    <td>${measurable ? number(report.upliftValuePoints) : missing}</td>
    <td>${measurable ? costRatio(costPerSuccess(report, "baseline"), costPerSuccess(report, "candidate")) : missing}</td>`;
}

function sideStatus(status, success) {
  if (status === "passed" || status === "failed" || status === "unavailable") return status;
  if (status !== undefined || typeof success !== "boolean") return missing;
  return success ? "passed (legacy)" : "failed (legacy)";
}

const arms = ["baseline", "candidate"];
const measuredDuration = (value) => Number.isFinite(value) && value >= 0;
const identifier = (value) => typeof value === "string" && value.length > 0;

function attemptsByCase(attempts) {
  const cases = new Map();
  attempts.forEach((row, index) => {
    if (!identifier(row.caseId) || !arms.includes(row.side)) return;
    const key = row.caseId;
    if (!cases.has(key)) cases.set(key, { baseline: [], candidate: [] });
    cases.get(key)[row.side].push({ index, trialId: row.trialId });
  });
  return cases;
}

function attemptLinks(groups) {
  return arms.map((arm) => {
    const rows = groups?.[arm] ?? [];
    if (!rows.length) return `<div>${arm} · No execution recorded</div>`;
    const identified = rows.every((row) => identifier(row.trialId));
    const distinct = new Set(rows.map((row) => row.trialId)).size;
    const links = rows.map(({ index }, i) => `<a href="#experiment-attempt-${index}" aria-label="${arm} recorded row ${i + 1}">${i + 1}</a>`);
    const trials = identified ? `${distinct} distinct trial ID${distinct === 1 ? "" : "s"}` : "Trial count unavailable";
    return `<div>${arm} · ${trials} · Recorded rows ${links.join(", ")}</div>`;
  }).join("");
}

function durationTable(attempts) {
  const rows = arms.map((arm) => {
    const recorded = attempts.filter((row) => row.side === arm);
    const times = recorded.map((row) => row.durationMs).filter(measuredDuration).sort((a, b) => a - b);
    const percentile = (fraction) => number(times[Math.ceil(times.length * fraction) - 1]);
    return `<tr><th scope="row">${arm}</th><td>${times.length} of ${recorded.length}</td><td>${recorded.length - times.length}</td>
      <td>${percentile(0.5)}</td><td>${percentile(0.95)}</td></tr>`;
  });
  return `<table><caption>Duration across recorded executions, including failed and unavailable outcomes (nearest rank)</caption>
    <thead><tr><th scope="col">Arm</th><th scope="col">Measured durations</th><th scope="col">Unknown durations</th>
    <th scope="col">p50 (ms)</th><th scope="col">p95 (ms)</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
}

function executionTable(execution) {
  if (!Array.isArray(execution?.executions)) return "<p>This report contains no execution records or project trace links.</p>";
  const attempts = execution.executions;
  const rows = attempts.map((row, index) => {
    const sessions = Array.isArray(row.resources?.sessions) ? row.resources.sessions.map((s) => s?.sessionId).filter(identifier) : [];
    return `<tr id="experiment-attempt-${index}" tabindex="-1"><th scope="row">${esc(row.caseId ?? missing)}</th><td>${esc(row.side ?? missing)}</td>
    <td>${esc(row.trialId ?? missing)}</td><td>${esc(row.outcome ?? missing)}${row.reason ? " · " + esc(row.reason) : ""}</td>
    <td>${measuredDuration(row.durationMs) ? number(row.durationMs) : missing}</td><td>${number(row.resources?.observedTokens)}</td>
    <td>${number(row.resources?.reportedCostUsd)}</td><td>${number(row.roleCosts?.total?.cost?.estimatedSubtotalUsd)}</td>
    <td>${esc(row.resources?.receiptState ?? missing)}</td><td>${sessions.length ? sessions.map(esc).join(", ") : missing}</td></tr>`;
  }).join("");
  const heldOut = Array.isArray(execution.caseIds) ? ` · ${execution.caseIds.length} selected cases` : "";
  return `<section><h4 class="tool-detail">Recorded executions</h4><p>${attempts.length} recorded · Split ${esc(
    execution.evaluatedSplit ?? missing
  )}${heldOut} ·
    Executor ${esc(execution.executor?.identity ?? missing)} · Judge ${esc(execution.judge?.identity ?? missing)}</p>
    ${durationTable(attempts)}
    <p>This report supplies no project trace links or planned repetition count.</p>
    <div class="scroll"><table><caption>Individual executions, including failures and unavailable results</caption><thead><tr>
    <th scope="col">Case</th><th scope="col">Arm</th><th scope="col">Trial ID</th><th scope="col">Outcome</th>
    <th scope="col">Duration (ms)</th><th scope="col">Observed token subtotal</th><th scope="col">Complete reported USD</th>
    <th scope="col">Estimated USD subtotal</th><th scope="col">Receipt</th><th scope="col">Session IDs</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

export function experimentComparisonHtml(report) {
  if (!report) return '<p role="status">Comparison unavailable.</p>';
  const cases = Array.isArray(report.cases) ? report.cases : [];
  const recorded = Array.isArray(report.execution?.executions);
  const indexedAttempts = attemptsByCase(recorded ? report.execution.executions : []);
  const current = report.schemaVersion === 2;
  const hasPairs = !current || (Number.isSafeInteger(report.counts?.pairedCases) && report.counts.pairedCases > 0);
  const ci = report.confidenceInterval95;
  const interval =
    hasPairs && report.confidenceStatus !== "insufficient" && Array.isArray(ci) && ci.length === 2 && ci.every(Number.isFinite) && ci[0] <= ci[1]
      ? `[${number(ci[0])}, ${number(ci[1])}]`
      : report.confidenceStatus === "insufficient" ? "Unavailable (insufficient paired cases)" : missing;
  const rows = cases
    .map((row) => {
      const pairing =
        !current || typeof row.paired !== "boolean"
          ? "Unrecorded"
          : row.paired && Number.isFinite(row.baselineValuePoints) && Number.isFinite(row.candidateValuePoints)
          ? "Paired"
          : "Excluded";
      const unavailableReasons = [
        ...(row.baselineStatus === "unavailable" && Array.isArray(row.reasons) ? row.reasons : []),
        ...(row.candidateStatus === "unavailable" && Array.isArray(row.candidateReasons) ? row.candidateReasons : [])
      ];
      const delta = pairing === "Paired" ? number(row.candidateValuePoints - row.baselineValuePoints) : missing;
      const reasons = unavailableReasons.length ? `<ul>${unavailableReasons.map((reason) => `<li>${esc(reason)}</li>`).join("")}</ul>` : "";
      return `<tr><th scope="row">${esc(row.title || row.caseId)}${
        row.title ? `<small> ${esc(row.caseId)}</small>` : ""
      }</th>
      <td>${pairing}</td><td>${sideStatus(row.baselineStatus, row.baselineSuccess)}</td><td>${sideStatus(
        row.candidateStatus,
        row.candidateSuccess
      )}</td>
      <td>${number(row.baselineValuePoints)}</td><td>${number(row.candidateValuePoints)}</td>
      <td>${number(row.baselineCost)}</td><td>${number(row.candidateCost)}</td><td>${delta}${reasons}</td><td>${recorded ? attemptLinks(indexedAttempts.get(row.caseId)) : "Execution history unavailable"}</td></tr>`;
    })
    .join("");
  return `<section><h3 class="tool-subhead">Case comparison · ${esc(report.runId ?? missing)}</h3>
    <p>Baseline <strong>${esc(report.baselineConfigId ?? missing)}</strong> · Candidate <strong>${esc(
    report.candidateConfigId ?? missing
  )}</strong></p>
    <p>${current ? "Case coverage" : "Legacy case coverage"}: ${coverage(report.counts)}. ${
    current ? "Paired" : "Legacy"
  } 95% interval for the value difference (points): ${interval}.${report.methodVersion === "casebook-paired/2" ? " Calculated by paired bootstrap over matched cases." : ""}</p>
    <p>Tokens per successful case · Baseline: ${
      hasPairs ? number(costPerSuccess(report, "baseline")) : missing
    } · Candidate: ${hasPairs ? number(costPerSuccess(report, "candidate")) : missing}.</p>
    ${current && Number.isSafeInteger(report.counts?.baselineSuccesses) && Number.isSafeInteger(report.counts?.candidateSuccesses)
      ? `<p>Successful paired cases · Baseline ${number(report.counts.baselineSuccesses)} · Candidate ${number(report.counts.candidateSuccesses)}</p>` : ""}
    ${
      rows
        ? `<div class="scroll"><table><caption>Results by case</caption><thead><tr><th scope="col">Case</th><th scope="col">Comparison</th><th scope="col">Baseline outcome</th><th scope="col">Candidate outcome</th><th scope="col">Baseline points</th><th scope="col">Candidate points</th><th scope="col">Baseline tokens</th><th scope="col">Candidate tokens</th><th scope="col">Candidate minus baseline (points) and unavailable evidence</th><th scope="col">Recorded executions by arm</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : "<p>No case rows were recorded.</p>"
    }
    ${
      Array.isArray(report.warnings) && report.warnings.length
        ? `<ul class="list">${report.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>`
        : ""
    }
    ${executionTable(report.execution)}
    ${recordDetails(report, "Show run record")}</section>`;
}

export function experimentGateHtml(result, policyPath) {
  const reasons = Array.isArray(result?.reasons) ? result.reasons : [];
  return `<section><h3 class="tool-subhead">Policy gate · ${esc(result?.status ?? missing)}</h3>
    <p>Run ${esc(result?.report?.runId ?? missing)} · ${esc(result?.decision ?? missing)} · Policy ${esc(
    policyPath
  )}</p>
    ${reasons.length ? `<ul class="list">${reasons.map((reason) => `<li>${esc(reason)}</li>`).join("")}</ul>` : ""}
    ${recordDetails(result, "Show gate record")}</section>`;
}
