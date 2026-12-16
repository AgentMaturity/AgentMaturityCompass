import { esc, recordDetails } from "./pageKit.js";
import { visible } from "./hpKit.js";
import { HOST_MODE_SCORE_NOTE } from "./hostModeActions.js";

const id = value => typeof value === "string" && value.trim().length > 0;
const text = value => esc(visible(value));

/** A false trigger also covers a check that never ran. Only describe a clean comparison for an explicit pair. */
export function driftResult(agentId, result, pathname = "") {
  if (!result || result.agentId !== agentId || !Array.isArray(result.reasons) || !result.reasons.every(id)
    || typeof result.triggered !== "boolean") {
    return '<p class="status-bad">No comparison available. The result could not be matched to this agent. Refresh the page and check again.</p>';
  }
  const { previousRunId, currentRunId, triggered, ruleId, reasons, incidentId, comparison } = result;
  const legacy = comparison === undefined;
  const paused = result.activeFreeze === true
    ? '<p class="status-bad"><strong>An execution pause is active.</strong> Check the affected actions in Fleet. A new comparison cannot remove a pause.</p>'
    : result.activeFreeze === false ? "" : "<p>Check Fleet for existing execution pauses.</p>";
  const details = paused + recordDetails(result, "See the drift record");
  const reasonsList = reasons.length ? `<ul>${reasons.map(reason => `<li>${text(reason)}</li>`).join("")}</ul>` : "";
  if (triggered) {
    const uncertain = comparison !== "TRIGGERED" || result.confirmation !== "confirmed"
      || reasons.some(reason => reason.startsWith("unconfirmed") || reason.includes("INSUFFICIENT_EVIDENCE"));
    return `<h3 class="status-bad">A drift rule fired</h3>
      ${uncertain ? "<p>This alert is unconfirmed. Review the evidence before acting on it.</p>" : ""}
      <p>Review ${id(ruleId) ? `rule <strong>${text(ruleId)}</strong>` : "the rule"} and check for an active freeze before continuing.
      ${id(incidentId) ? `Incident <code>${text(incidentId)}</code>.` : ""}</p>${reasonsList}${details}`;
  }
  if (comparison === "HISTORY_REQUIRED" || (legacy && reasons.length === 1 && /^not enough (?:previous )?runs for drift comparison$/.test(reasons[0]))) {
    if (pathname.startsWith("/w/")) {
      return `<h3>Two full scores are needed</h3><p>${esc(HOST_MODE_SCORE_NOTE)} Collect new evidence before scoring again.</p>${details}`;
    }
    return `<h3>Two full scores are needed</h3><p>There is no comparison yet. Choose <strong>Run the full score</strong> on My agent.
      Collect new evidence before scoring again. Return here to compare the two runs.</p>
      <p><a href="./agent?agent=${esc(encodeURIComponent(agentId))}">Open My agent</a></p>${details}`;
  }
  if ((!legacy && comparison !== "COMPARED") || ruleId !== null || incidentId !== null || !id(previousRunId) || !id(currentRunId) || previousRunId === currentRunId || reasons.length) {
    if (comparison === "EVIDENCE_UNAVAILABLE" || (legacy && reasons.some(reason => reason.startsWith("INSUFFICIENT_EVIDENCE")))) {
      return `<h3>No comparison</h3><p>AMC could not verify enough evidence. Ask an owner to check the run history and signatures.</p>${reasonsList}${details}`;
    }
    if (comparison === "RULES_UNAVAILABLE" || (legacy && reasons.some(reason => reason.startsWith("alerts config invalid")))) {
      return `<h3>No comparison</h3><p>Ask an owner to check the alert rules and their signature before trying again.</p>${details}`;
    }
    return `<h3>No comparison you can rely on yet</h3><p>Review the evidence and any excluded records before using this result.</p>${reasonsList}${details}`;
  }
  return `<h3>No drift rule fired</h3><p>This comparison covers the configured rules. Changes outside these rules can go undetected.</p>
    <p>Latest score <code>${text(currentRunId)}</code> · previous score <code>${text(previousRunId)}</code></p>${details}`;
}
