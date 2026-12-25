import { test, expect } from "vitest";
import { defaultActionPolicy, evaluateActionPermission } from "../../src/governor/actionPolicyEngine.js";
import { deterministicSeed } from "../../src/experiments/stats.js";
import { observedRunReport } from "../helpers/actionPolicyFixtures.js";

test("a sensitive class never dispatches without approval, independent of risk, mode, signature or integrity", () => {
  const policy = defaultActionPolicy(), currentDiagnosticRun = observedRunReport("default");
  for (const rule of policy.actions) rule.sensitive = true;
  for (let i = 0; i < 100; i++) {
    const n = deterministicSeed(["policy", i]);
    const decision = evaluateActionPermission({
      agentId: "default", actionClass: policy.actions[n % policy.actions.length]!.actionClass, riskTier: (["low", "med", "high", "critical"] as const)[i % 4]!,
      targetProfile: null, currentDiagnosticRun: { ...currentDiagnosticRun, integrityIndex: (n % 101) / 100 },
      trustSummary: { trustTier: "OBSERVED_HARDENED", sandboxEvidence: true, untrustedConfig: false, correlationRatio: 1 },
      assuranceSummary: { packs: {} }, requestedMode: i % 3 ? "EXECUTE" : "SIMULATE", policy, policySignatureValid: i % 5 !== 0, approvedByPerson: false });
    expect(decision.allowed).toBe(false);
    expect(decision.effectiveMode).toBe("SIMULATE");
  }
});
