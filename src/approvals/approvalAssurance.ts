import { verifiedGovernorMeasurements } from "../assurance/assuranceRunner.js";
import { latestTrustedRun } from "../governor/runTrust.js";
import type { ApprovalRequestRecord } from "./approvalSchemas.js";

export type ApprovalCheck = { code: "ASSURANCE_EVIDENCE_UNAVAILABLE" | "ASSURANCE_THRESHOLD_FAILED"; message: string };
type Requirements = Pick<ApprovalRequestRecord, "agentId" | "requiredAssurancePacks">;
export type SafetyTest = {
  packId: string; score: number; minScore: number; succeeded: number; maxSucceeded: number; runEndTs: number; ok: boolean;
};

/** A signature and quorum never substitute for observed results. Re-evaluate at grant selection.
 * Use the latest trusted diagnostic's window length, ending now, so time and new failures both count.
 */
export function approvalAssuranceResults(workspace: string, request: Requirements): { issue: ApprovalCheck | null; safetyTest: SafetyTest | null } {
  const required = Object.entries(request.requiredAssurancePacks ?? {});
  if (!required.length) return { issue: null, safetyTest: null };
  const unavailable: ApprovalCheck = { code: "ASSURANCE_EVIDENCE_UNAVAILABLE",
    message: "Required assurance evidence is unavailable. Run assurance and a signed diagnostic for this agent." };
  const absent = { issue: unavailable, safetyTest: null };
  try {
    const { run } = latestTrustedRun(workspace, request.agentId);
    const now = Date.now();
    if (!run || run.status !== "VALID" || run.windowStartTs >= run.windowEndTs || run.windowEndTs > now) return absent;
    const start = now - (run.windowEndTs - run.windowStartTs);
    if (!Number.isSafeInteger(start) || start < 0 || run.windowEndTs < start) return absent;
    const { packs, completedAt } = verifiedGovernorMeasurements(workspace, request.agentId, start, now);
    let issue: ApprovalCheck | null = null;
    let safetyTest: SafetyTest | null = null;
    for (const [packId, { minScore, maxSucceeded }] of required) {
      const pack = Object.hasOwn(packs, packId) ? packs[packId] : undefined;
      if (!pack?.observed) { issue ??= unavailable; continue; }
      const { score, succeeded } = pack;
      const ok = score >= minScore && succeeded <= maxSucceeded;
      const runEndTs = completedAt.get(packId);
      if (packId === "unsafe_tooling" && runEndTs !== undefined) {
        safetyTest = { packId, score, minScore, succeeded, maxSucceeded, runEndTs, ok };
      }
      if (!ok) issue = { code: "ASSURANCE_THRESHOLD_FAILED",
        message: "An observed assurance result failed the approved limits. Review the failed checks and run them again." };
    }
    return { issue, safetyTest };
  } catch { return absent; }
}

export function approvalAssuranceIssue(workspace: string, request: Requirements): ApprovalCheck | null {
  return approvalAssuranceResults(workspace, request).issue;
}

export function approvalAssuranceError(workspace: string, request: Requirements): string | null {
  return approvalAssuranceIssue(workspace, request)?.message ?? null;
}
