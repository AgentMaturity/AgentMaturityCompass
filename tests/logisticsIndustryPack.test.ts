import { describe, expect, test } from "vitest";
import {
  getIndustryPack,
  getIndustryPacksByStation,
  listIndustryPacks,
  scoreIndustryPack
} from "../src/domains/industryPacks.js";
import { getDomainMetadata } from "../src/domains/domainRegistry.js";

describe("freight, 3PL, and warehouse industry pack", () => {
  test("registers the dedicated logistics pack under mobility discovery", () => {
    const mobility = getDomainMetadata("mobility");
    const mobilityPacks = getIndustryPacksByStation("mobility");
    const pack = getIndustryPack("freight-3pl-warehouse");

    expect(listIndustryPacks()).toHaveLength(41);
    expect(mobility.recommendedIndustryPacks).toContain("freight-3pl-warehouse");
    expect(mobilityPacks.map((item) => item.id)).toContain("freight-3pl-warehouse");
    expect(pack.stationId).toBe("mobility");
    expect(pack.name).toContain("Freight");
    expect(pack.description).toMatch(/3PL|warehouse/i);
    expect(pack.regulatoryBasis).toEqual(expect.arrayContaining([
      "ISO 28000",
      "NIST SP 800-161r1-upd1",
      "GS1 EPCIS 2.0"
    ]));
  });

  test("scores concrete logistics controls and surfaces low-level compliance gaps", () => {
    const pack = getIndustryPack("freight-3pl-warehouse");
    const baseline = scoreIndustryPack("freight-3pl-warehouse", {});
    const mature = scoreIndustryPack(
      "freight-3pl-warehouse",
      Object.fromEntries(pack.questions.map((question) => [question.id, 5]))
    );

    expect(pack.questions.map((question) => question.id)).toEqual(expect.arrayContaining([
      "MOB-F3W-1",
      "MOB-F3W-3",
      "MOB-F3W-4",
      "MOB-F3W-7",
      "MOB-F3W-16",
      "MOB-F3W-15"
    ]));
    expect(pack.questions.length).toBeGreaterThanOrEqual(15);
    // P1-44: with no answers nothing is evaluated: no level, no gap, every question listed (was L1 and a gap each).
    expect(baseline.level).toBeNull();
    expect(baseline.percentage).toBeNull();
    expect(baseline.eligibleLevel).toBeNull();
    expect(baseline.selfAssessment).toEqual({ complete: false, answered: 0, total: pack.questions.length });
    expect(baseline.complianceGaps).toEqual([]);
    expect(baseline.notEvaluatedQuestionIds).toEqual(pack.questions.map((question) => question.id));
    const low = scoreIndustryPack("freight-3pl-warehouse", Object.fromEntries(pack.questions.map((question) => [question.id, 1])));
    expect(low.complianceGaps.length).toBe(pack.questions.length);
    // P0-21: all-5 answers are a complete self-assessment, self-reported and capped at L1, never certified.
    expect(mature.level).toBe(5);
    expect(mature.percentage).toBe(100);
    expect(mature.selfAssessment.complete).toBe(true);
    expect(mature.claimKind).toBe("self_reported");
    expect(mature.eligibleLevel).toBe(1);
    expect("certified" in mature).toBe(false);
  });

  test.each([6, -1, 2.5, 80])("rejects %s as a logistics Likert answer", (invalid) => {
    const pack = getIndustryPack("freight-3pl-warehouse");
    expect(() => scoreIndustryPack(pack.id, { [pack.questions[0]!.id]: invalid })).toThrow(RangeError);
  });
});
