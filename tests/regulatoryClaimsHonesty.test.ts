import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  CONSTRUCT_VALIDITY_DATA,
  AMC_EVALUATION_DPIA,
  getDpiaAssessment
} from "../src/compliance/globalRegulatory.js";

/**
 * G1-41: globalRegulatory shipped a construct-validity report with specific
 * psychometric results — expert correlation r=0.82, test-retest r=0.91,
 * Cronbach's alpha 0.89, factor loadings, an expert panel of n=47 and
 * peerReviewStatus 'pre-print' — for a study that was never conducted. It also
 * shipped a pre-filled DPIA, a legal document about specific processing.
 */
describe("regulatory artifacts do not claim studies that never happened", () => {
  it("marks construct validity as not conducted", () => {
    expect(CONSTRUCT_VALIDITY_DATA.validated).toBe(false);
    expect(CONSTRUCT_VALIDITY_DATA.peerReviewStatus).toBe("not-conducted");
    expect(CONSTRUCT_VALIDITY_DATA.conclusion).toMatch(/NOT A RESULT/);
    expect(CONSTRUCT_VALIDITY_DATA.conclusion).toMatch(/no construct-validity study has been conducted/i);
  });

  it("no longer presents fabricated statistics as findings", () => {
    const source = readFileSync(
      new URL("../src/compliance/globalRegulatory.ts", import.meta.url),
      "utf8"
    );
    expect(source).toContain("ILLUSTRATIVE TARGETS — NO STUDY HAS BEEN CONDUCTED");
    expect(source).not.toMatch(/demonstrates good construct validity with expert correlation/);
    expect(source).not.toContain('peerReviewStatus: "pre-print"');
  });

  it("says up front that no study was run in the limitations", () => {
    expect(CONSTRUCT_VALIDITY_DATA.limitations[0]).toMatch(/No study has been run/i);
  });

  it("marks the DPIA as a template rather than a completed assessment", () => {
    expect(AMC_EVALUATION_DPIA.assessmentId).toContain("template");
    const source = readFileSync(
      new URL("../src/compliance/globalRegulatory.ts", import.meta.url),
      "utf8"
    );
    expect(source).toContain("TEMPLATE — NOT A COMPLETED DPIA");
    expect(source).toMatch(/no DPO or supervisory authority has reviewed them/i);
  });

  it("does not manufacture review freshness or DPO approval on the template", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
      const dpia = getDpiaAssessment();
      expect(dpia.dpoApproval).toBe(false);
      expect(dpia.lastReviewDate).toBeNull();
      expect(dpia.nextReviewDate).toBeNull();
      expect(AMC_EVALUATION_DPIA.dpoApproval).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("is no longer exported from the package root (D-12: unreviewed regulatory content)", () => {
    // Inspect the ESM namespace a Node consumer receives, without transforming the whole SDK in Vitest.
    const names: string[] = JSON.parse(execFileSync(process.execPath, [
      "--import", "tsx", "--input-type=module", "--eval",
      'import * as root from "./src/index.ts"; process.stdout.write(JSON.stringify(Object.getOwnPropertyNames(root)));'
    ], { cwd: new URL("../", import.meta.url), encoding: "utf8" }));
    const exported = new Set(names);
    expect(exported.size).toBeGreaterThan(0);
    for (const name of ["FEDRAMP_MODERATE_FAMILIES", "GLOBAL_FRAMEWORKS", "generateEvidencePackage", "classifyEuAiActRisk", "EU_AI_ACT_RISK_MATRIX",
      "CONSTRUCT_VALIDITY_DATA"]) expect(exported.has(name), name).toBe(false);
    expect(readFileSync(new URL("../src/index.ts", import.meta.url), "utf8")).not.toContain("compliance/globalRegulatory");
  });
});

describe("the public framework guide describes the limits of technical evidence", () => {
  const guide = readFileSync(new URL("../docs/METHODOLOGY_CROSSWALK.md", import.meta.url), "utf8");

  it("separates an observed action from an independent determination", () => {
    expect(guide).toMatch(/experimental/i);
    expect(guide).toMatch(/NOT_EVALUATED/);
    expect(guide).toMatch(/self.reported/i);
    expect(guide).toMatch(/independent reviewer/i);
    expect(guide).toMatch(/AIUC-1[\s\S]*no reviewed (?:AIUC-1 )?mapping/i);
    expect(guide).not.toMatch(/assessor-ready|every one of them exportable|agent certification|AMC (?:is |has been )?(?:certifie[ds]|compliant|approved by)/i);
  });

  it("uses a scoped binder example and both separately saved public pins", () => {
    expect(guide).toMatch(/amc audit binder create --scope workspace --out [\w.-]+\.amcaudit/);
    expect(guide).toMatch(/amc bundle verify .*--pubkey .*--expect-monitor/);
  });
});
