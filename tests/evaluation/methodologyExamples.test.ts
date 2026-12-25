import { expect, test } from "vitest";
import { applicabilityLimit, MAX_EXCLUDED_PERCENT, MIN_COUNTED_PER_LAYER } from "../../src/diagnostic/applicabilityLimits.js";
import { layerScore, overallScore } from "../../src/diagnostic/levelSemantics.js";
import { AMC_PUBLIC_METHODOLOGY_VERSION, getPublicMethodologyManifest } from "../../src/methodology/publicMethodology.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";

const versionDigest: Record<string, string> = {
  "2026.12.13-r230": "9f6ea4363b4d32206579d4c5645b558f5f211e529d928aabb6ca1aae159b3daf"
};

test("the published method identifies the worked examples, including the two exclusion boundaries", () => {
  // The manifest already pins wording and level bands. These are worked examples of the
  // execution rules. A change to the math requires an explicit, reviewable pin for this version.
  const scope = Array.from({ length: 10 }, (_, i) => ({
    id: String(i), layerName: i < 2 ? "Skills" as const : "Resilience" as const
  }));
  const cases = [["0"], ["0", "2"], ["0", "2", "3"], ["0", "1"]].map(ids => ({
    ids, accepted: applicabilityLimit(scope, Object.fromEntries(ids.map(id => [id, "fixture"]))) === null
  }));
  const rows = [
    [{ finalLevel: 1, weight: 1, confidence: 1 }, { finalLevel: 3, weight: 3, confidence: 0.5 }],
    [{ finalLevel: 2, weight: 0, confidence: 0 }, { finalLevel: 4, weight: 0, confidence: 0 }]
  ];
  const layers = rows.map(layerScore), overall = overallScore(layers);
  const digest = sha256Hex(canonicalize({ MAX_EXCLUDED_PERCENT, MIN_COUNTED_PER_LAYER, scope, cases, rows, layers, overall }));
  expect.soft(digest).toBe(versionDigest[AMC_PUBLIC_METHODOLOGY_VERSION]);
  // 20% is allowed if both layers retain at least one question. 30% or an empty layer cannot earn a grade.
  expect(cases.map(row => row.accepted)).toEqual([true, true, false, false]);
  // (1 + 9) / 4, (1 + 4.5) / 2.5. With zero weights fall back to the simple mean (2 + 4) / 2.
  expect(layers).toEqual([{ avgFinalLevel: 2.5, confidenceWeightedFinalLevel: 2.2 },
    { avgFinalLevel: 3, confidenceWeightedFinalLevel: 3 }]);
  expect(overall).toBe(2.75);
  const formulas = getPublicMethodologyManifest().formulas;
  expect(formulas.overallScore).toContain("20%");
  expect(formulas.overallScore).toContain("1 question per layer");
  expect(formulas.integrityIndex).toContain("current run");
});
