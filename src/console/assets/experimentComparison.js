import { esc, recordDetails } from "./pageKit.js";

const missing = "Unavailable";
const format = new Intl.NumberFormat("en", { maximumFractionDigits: 6 });
const number = (value) => (Number.isFinite(value) ? format.format(value) : missing);

function coverage(counts) {
  if (!counts || ![counts.pairedCases, counts.cases, counts.excludedCases].every(Number.isSafeInteger)) return missing;
  return `${counts.pairedCases} of ${counts.cases} paired · ${counts.excludedCases} excluded`;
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
    <td>${measurable ? costRatio(report.baselineCostPerSuccess, report.candidateCostPerSuccess) : missing}</td>`;
}

function sideStatus(status, success) {
  if (status === "passed" || status === "failed" || status === "unavailable") return status;
  if (status !== undefined || typeof success !== "boolean") return missing;
  return success ? "passed (legacy)" : "failed (legacy)";
}

function executionTable(execution) {
  if (!execution || !Array.isArray(execution.executions)) return "";
  const attempts = execution.executions;
  const costs = (row) => row.roleCosts?.total?.cost;
  const rows = attempts
    .map(
      (row) => `<tr><th scope="row">${esc(row.caseId)}</th><td>${esc(row.side)}</td>
    <td>${esc(row.trialId)}</td><td>${esc(row.outcome)}${row.reason ? " · " + esc(row.reason) : ""}</td>
    <td>${number(row.durationMs)}</td><td>${number(row.resources?.observedTokens)}</td>
    <td>${number(row.resources?.reportedCostUsd)}</td><td>${number(costs(row)?.estimatedSubtotalUsd)}</td>
    <td>${esc(row.resources?.receiptState ?? missing)}</td></tr>`
    )
    .join("");
  return `<section><h5>Recorded executions</h5><p>${attempts.length} recorded · Split ${esc(
    execution.evaluatedSplit ?? missing
  )} ·
    Executor ${esc(execution.executor?.identity ?? missing)} · Judge ${esc(execution.judge?.identity ?? missing)}</p>
    <div class="scroll"><table><caption>Individual executions, including failures and unavailable results</caption><thead><tr>
    <th scope="col">Case</th><th scope="col">Arm</th><th scope="col">Trial ID</th><th scope="col">Outcome</th>
    <th scope="col">Duration (ms)</th><th scope="col">Observed token subtotal</th><th scope="col">Complete reported USD</th>
    <th scope="col">Estimated USD subtotal</th><th scope="col">Receipt</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

export function experimentComparisonHtml(report) {
  if (!report) return '<p role="status">Comparison unavailable.</p>';
  const cases = Array.isArray(report.cases) ? report.cases : [];
  const current = report.schemaVersion === 2;
  const hasPairs = !current || (Number.isSafeInteger(report.counts?.pairedCases) && report.counts.pairedCases > 0);
  const ci = report.confidenceInterval95;
  const interval =
    hasPairs && Array.isArray(ci) && ci.length === 2 && ci.every(Number.isFinite) && ci[0] <= ci[1]
      ? `[${number(ci[0])}, ${number(ci[1])}]`
      : missing;
  const rows = cases
    .map((row) => {
      const pairing =
        !current || typeof row.paired !== "boolean"
          ? "Unrecorded"
          : row.paired && Number.isFinite(row.baselineValuePoints) && Number.isFinite(row.candidateValuePoints)
          ? "Paired"
          : "Excluded";
      return `<tr><th scope="row">${esc(row.title || row.caseId)}${
        row.title ? `<small> ${esc(row.caseId)}</small>` : ""
      }</th>
      <td>${pairing}</td><td>${sideStatus(row.baselineStatus, row.baselineSuccess)}</td><td>${sideStatus(
        row.candidateStatus,
        row.candidateSuccess
      )}</td>
      <td>${number(row.baselineValuePoints)}</td><td>${number(row.candidateValuePoints)}</td>
      <td>${number(row.baselineCost)}</td><td>${number(row.candidateCost)}</td></tr>`;
    })
    .join("");
  return `<section><h4>Case comparison · ${esc(report.runId)}</h4>
    <p>Baseline <strong>${esc(report.baselineConfigId ?? missing)}</strong> · Candidate <strong>${esc(
    report.candidateConfigId ?? missing
  )}</strong></p>
    <p>${current ? "Case coverage" : "Legacy case coverage"}: ${coverage(report.counts)}. ${
    current ? "Paired" : "Legacy"
  } 95% interval for the value difference (points): ${interval}.</p>
    <p>Tokens per successful case · Baseline: ${
      hasPairs ? number(report.baselineCostPerSuccess) : missing
    } · Candidate: ${hasPairs ? number(report.candidateCostPerSuccess) : missing}.</p>
    ${
      rows
        ? `<div class="scroll"><table><caption>Results by case</caption><thead><tr><th scope="col">Case</th><th scope="col">Comparison</th><th scope="col">Baseline outcome</th><th scope="col">Candidate outcome</th><th scope="col">Baseline points</th><th scope="col">Candidate points</th><th scope="col">Baseline tokens</th><th scope="col">Candidate tokens</th></tr></thead><tbody>${rows}</tbody></table></div>`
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
  return `<section><h4>Policy gate · ${esc(result?.status ?? missing)}</h4>
    <p>Run ${esc(result?.report?.runId ?? missing)} · ${esc(result?.decision ?? missing)} · Policy ${esc(
    policyPath
  )}</p>
    ${reasons.length ? `<ul class="list">${reasons.map((reason) => `<li>${esc(reason)}</li>`).join("")}</ul>` : ""}
    ${recordDetails(result, "Show gate record")}</section>`;
}
