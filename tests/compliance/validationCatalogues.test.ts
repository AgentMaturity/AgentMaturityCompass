import { describe, expect, test } from "vitest";
import { z } from "zod";
import { complianceMappingSchema } from "../../src/compliance/mappingSchema.js";
import { getValidationCatalogue, validationTypes } from "../../src/compliance/validationCatalogues.js";

const packageMappingSchema = complianceMappingSchema.extend({
  framework: z.enum(["IQ_OQ_PQ", "SR_11_7", "EU_AI_ACT"])
});

describe("validation evidence catalogues", () => {
  test("use the compliance mapping format with unique control ids and named requirements", () => {
    expect(validationTypes).toEqual(["iq-oq-pq", "sr-11-7", "annex-iv"]);
    const rows = validationTypes.flatMap((type) => getValidationCatalogue(type));
    expect(new Set(rows.map((row) => row.mapping.id)).size).toBe(rows.length);
    for (const row of rows) {
      expect(packageMappingSchema.parse(row.mapping)).toEqual(row.mapping);
      expect(row.wordingToCheck).toBe(true);
      expect(new Set(row.requirements.map((requirement) => requirement.label)).size).toBe(row.requirements.length);
    }
  });

  test("keeps installation, controls in use and workload evidence separate", () => {
    const rows = new Map(getValidationCatalogue("iq-oq-pq").map((row) => [row.mapping.id, row.requirements]));
    expect(rows.get("iq-installation")).toEqual([
      { label: "Installed AMC build identity", kinds: ["installed-version", "installed-release"] },
      { label: "Release verification tied to the bytes installed on this host", kinds: ["installed-release"] }
    ]);
    expect(rows.get("iq-configuration")?.flatMap((requirement) => requirement.kinds ?? [])).toEqual([
      "signed-config", "floor"
    ]);
    expect([...rows].filter(([id]) => id.startsWith("oq-")).flatMap(([, requirements]) =>
      requirements.flatMap((requirement) => requirement.kinds ?? []))).toEqual([
      "guard-denial", "approval", "run-signing", "tamper-test"
    ]);
    expect(rows.get("pq-workload")).toContainEqual({
      label: "Completed workload exercises across distinct measured runs", kinds: ["workload-history"], minDistinct: 2
    });
  });

  test("requires a separate independent review in the SR 11-7 layout", () => {
    const rows = getValidationCatalogue("sr-11-7");
    expect(rows.every(row => row.section.startsWith("SR 11-7 · ") && !row.section.includes("§"))).toBe(true);
    expect(getValidationCatalogue("iq-oq-pq").find(row => row.mapping.id === "oq-tamper")?.requirements[0]?.label)
      .toBe("Build-time self-check that an altered record is refused");
    expect(rows.map((row) => row.mapping.id)).toEqual([
      "sr-model-inventory", "sr-intended-use", "sr-development", "sr-independent-review", "sr-monitoring", "sr-change-history"
    ]);
    expect(rows.find((row) => row.mapping.id === "sr-independent-review")?.requirements).toEqual([
      { label: "Independent reviewer, scope, challenge methods, results, and open findings" }
    ]);
  });

  test("covers all nine Annex IV points and keeps provider duties as placeholders", () => {
    const rows = getValidationCatalogue("annex-iv");
    expect(rows.map((row) => row.section)).toEqual(Array.from({ length: 9 }, (_, i) => `Annex IV, point ${i + 1}`));
    for (const row of rows) {
      expect(row.requirements.filter((requirement) => requirement.provider)).toEqual([
        expect.objectContaining({ label: expect.any(String), provider: true })
      ]);
      expect(row.requirements.find((requirement) => requirement.provider)?.kinds).toBeUndefined();
    }
    expect(rows.slice(6, 8).every((row) => row.requirements.every((requirement) => requirement.provider))).toBe(true);
  });
});
