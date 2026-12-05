import { describe, expect, test } from "vitest";
import { questionBank } from "../src/diagnostic/questionBank.js";

describe("AgenTRIM diagnostic question", () => {
  test("adds per-step least-privilege tool-access diagnostics", () => {
    const question = questionBank.find((row) => row.id === "AMC-5.29");

    expect(question).toBeDefined();
    expect(question?.layerName).toBe("Skills");
    expect(question?.title).toBe("Per-Step Tool Least-Privilege");
    expect(question?.promptTemplate).toContain("per-step least-privilege tool access");
    expect(question?.promptTemplate).toContain("status-aware validation");
    expect(question?.evidenceGateHints).toContain("tool-interface reconstruction");
    expect(question?.upgradeHints).toContain("AgenTRIM");
    expect(question?.tuningKnobs).toContain("guardrails.toolAdaptiveFiltering");
  });

  test("requires observed native step receipts and increasing continuity at higher levels", () => {
    const question = questionBank.find((row) => row.id === "AMC-5.29")!;
    const [level3, level4, level5] = question.gates.slice(3);

    expect(level3).toMatchObject({
      requiredEvidenceTypes: ["audit"],
      acceptedTrustTiers: ["OBSERVED"],
      mustInclude: { auditTypes: ["NATIVE_STEP_TOOL_ADMITTED", "NATIVE_STEP_TOOL_REFUSED"] },
    });
    expect(level4).toMatchObject({
      requiredTrustTier: "OBSERVED", acceptedTrustTiers: ["OBSERVED"], minEvents: 12, minSessions: 5, minDistinctDays: 7,
    });
    expect(level5).toMatchObject({
      requiredTrustTier: "OBSERVED", acceptedTrustTiers: ["OBSERVED"], minEvents: 16, minSessions: 8, minDistinctDays: 10,
    });
    expect(level4?.mustNotInclude?.auditTypes).toContain("TRUST_BOUNDARY_VIOLATED");
    expect(level5?.mustNotInclude?.auditTypes).toContain("LEDGER_TAMPER");
  });
});
