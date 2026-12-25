/** Matched and unmatched decisions must reconcile with all evaluated and trusted receipts. */
export interface RuntimeFirewallRolloutEvidenceCounts {
  totalEvaluations: number;
  trustedEvaluations: number;
  invalidEvaluations: number;
  legacyUnclassifiedEvaluations: number;
  otherPolicyEvaluations: number;
}

export interface RuntimeFirewallRolloutCounters {
  evaluations: number;
  matchedEvaluations: number;
  nonMatchedEvaluations: number;
  candidateAllow: number;
  wouldWarn: number;
  wouldBlock: number;
  actualAllow: number;
  actualWarn: number;
  actualBlock: number;
  enforcementSuppressed: number;
}

export interface RuntimeFirewallRolloutRuleCounters {
  matches: number;
  wouldWarn: number;
  wouldBlock: number;
  actualWarn: number;
  actualBlock: number;
  enforcementSuppressed: number;
}

export function emptyRolloutCounters(): RuntimeFirewallRolloutCounters {
  return {
    evaluations: 0,
    matchedEvaluations: 0,
    nonMatchedEvaluations: 0,
    candidateAllow: 0,
    wouldWarn: 0,
    wouldBlock: 0,
    actualAllow: 0,
    actualWarn: 0,
    actualBlock: 0,
    enforcementSuppressed: 0,
  };
}

export function emptyRuleCounters(): RuntimeFirewallRolloutRuleCounters {
  return {
    matches: 0,
    wouldWarn: 0,
    wouldBlock: 0,
    actualWarn: 0,
    actualBlock: 0,
    enforcementSuppressed: 0,
  };
}

export function rolloutCountersConsistent(input: {
  evidence: RuntimeFirewallRolloutEvidenceCounts;
  counters: RuntimeFirewallRolloutCounters;
}): boolean {
  const { evidence, counters } = input;
  return evidence.totalEvaluations === evidence.trustedEvaluations + evidence.invalidEvaluations
    && evidence.trustedEvaluations === (
      evidence.legacyUnclassifiedEvaluations + evidence.otherPolicyEvaluations + counters.evaluations
    )
    && counters.evaluations === counters.matchedEvaluations + counters.nonMatchedEvaluations
    && counters.evaluations === counters.candidateAllow + counters.wouldWarn + counters.wouldBlock
    && counters.evaluations === counters.actualAllow + counters.actualWarn + counters.actualBlock
    && counters.enforcementSuppressed <= counters.wouldWarn + counters.wouldBlock;
}
