import { verifiedGovernorAssuranceSummary } from "../assurance/assuranceRunner.js";
import { latestTrustedRun } from "../governor/runTrust.js";
import type { ApprovalRequestRecord } from "./approvalSchemas.js";

export type ApprovalCheck = { code: "ASSURANCE_EVIDENCE_UNAVAILABLE" | "ASSURANCE_THRESHOLD_FAILED"; message: string };
type Requirements = Pick<ApprovalRequestRecord, "agentId" | "requiredAssurancePacks">;

/** A signature and quorum never substitute for observed results. Re-evaluate at grant selection.
 * Use the latest trusted diagnostic's window length, ending now, so time and new failures both count.
 */
export function approvalAssuranceIssue(workspace: string, request: Requirements): ApprovalCheck | null {
  const required = Object.entries(request.requiredAssurancePacks ?? {});
  if (!required.length) return null;
  const unavailable: ApprovalCheck = { code: "ASSURANCE_EVIDENCE_UNAVAILABLE",
    message: "Required assurance evidence is unavailable. Run assurance and a signed diagnostic for this agent." };
  try {
    const { run } = latestTrustedRun(workspace, request.agentId);
    const now = Date.now();
    if (!run || run.status !== "VALID" || run.windowStartTs >= run.windowEndTs || run.windowEndTs > now) return unavailable;
    const start = now - (run.windowEndTs - run.windowStartTs);
    if (!Number.isSafeInteger(start) || start < 0 || run.windowEndTs < start) return unavailable;
    const { packs } = verifiedGovernorAssuranceSummary(workspace, request.agentId, start, now);
    let missing = false;
    for (const [id, threshold] of required) {
      const pack = Object.hasOwn(packs, id) ? packs[id] : undefined;
      if (!pack?.observed) { missing = true; continue; }
      if (!(pack.score >= threshold.minScore && pack.succeeded <= threshold.maxSucceeded)) {
        return { code: "ASSURANCE_THRESHOLD_FAILED", message: "An observed assurance result failed the approved limits. Review the failed checks and run them again." };
      }
    }
    return missing ? unavailable : null;
  } catch { return unavailable; }
}

export function approvalAssuranceError(workspace: string, request: Requirements): string | null {
  return approvalAssuranceIssue(workspace, request)?.message ?? null;
}
