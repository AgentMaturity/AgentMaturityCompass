/**
 * The agent page's first-score state: a run that only lacks evidence reads "Not yet scored." with the reason,
 * not a 0.0 dial with a red warning. Any sign that the run is invalid or did not verify keeps the warning.
 */

/**
 * True when there is no report, or the report's readiness says no evidence was accepted and nothing says the run is
 * invalid: its seal holds, it was signed and verified (or failed only because no one pinned the monitor key), it
 * stayed inside the trust boundary, and no receipt or correlation check warned. Missing fields count against it.
 */
export function awaitingEvidence(report, sealFails) {
  if (!report) return true;
  if (sealFails || report.trustBoundaryViolated !== false) return false;
  const verified = (report.status === "VALID" && report.verificationPassed === true) || report.ledgerUnpinnedOnly === true;
  const readiness = report.evidenceReadiness;
  return verified
    && report.status !== "UNSIGNED"
    && readiness?.status === "INSUFFICIENT_EVIDENCE"
    && Array.isArray(readiness.reasonCodes) && readiness.reasonCodes.includes("NO_ACCEPTED_EVIDENCE")
    && report.invalidReceiptsCount === 0
    && Array.isArray(report.correlationWarnings) && report.correlationWarnings.length === 0;
}

/** One plain line: how many observed runs the agent's forecast has and how many its signed policy needs. */
export function notYetScoredReason(forecast) {
  const reasons = Array.isArray(forecast?.reasons) ? forecast.reasons : [];
  const gate = reasons.map((reason) => /^OBSERVED_RUNS_BELOW_MIN:(\d+)<(\d+)$/.exec(String(reason))).find(Boolean);
  return gate
    ? `No evidence accepted yet: AMC has ${gate[1]} of the ${gate[2]} observed runs it needs before it can forecast this agent.`
    : "No evidence accepted yet.";
}

/** Only Studio's assessment view checks the saved history and returns a displayable level. */
export function reportedLevel(row) {
  return row?.evidenceStatus === "READY" && ["observed", "independently_reviewed"].includes(row.claimKind)
    && row.statusDimensions?.result === "pass" && row.statusDimensions?.evidence === "sufficient"
    && Number.isFinite(row.level) && row.level >= 0 && row.level <= 5 ? row.level : null;
}

// A signed summary alone cannot confirm a level. The history can also change between the two reads.
export async function confirmedAssessment(apiGet, agentId, status) {
  const latest = status?.latestRun;
  if (status?.agentId !== agentId || !latest?.runId || !Number.isFinite(latest.ts) || latest.sealVerified !== true
    || latest.status !== "VALID") return null;
  const view = await apiGet(`/agents/${encodeURIComponent(agentId)}/status?view=assessment`).catch(() => null);
  const row = view?.latest;
  if (view?.state !== "reported" || view.agentId !== agentId || row?.runId !== latest.runId
    || row.ts !== latest.ts || row.evidenceStatus !== latest.evidenceStatus) return null;
  if (latest.claimEligible === true && reportedLevel(row) !== null) return row;
  // A verified record can describe insufficient evidence. Preserve the reason, without granting a claim.
  return latest.claimEligible === false && row.level === null && row.statusDimensions?.result === "not_evaluated"
    && ["LIMITED", "INSUFFICIENT_EVIDENCE"].includes(row.evidenceStatus) ? row : null;
}
