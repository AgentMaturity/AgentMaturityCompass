/**
 * publicMethodology.ts and methodologyVersioning.ts paths the boundary tests do not reach: refusals of a saved
 * manifest that is not an object, does not match its hash, or names an unknown release; default generation times;
 * markdown for absent options, custom question sets and per-case layers; and a versioning receipt that fails closed.
 */
import { describe, expect, it } from "vitest";
import {
  getPublicMethodologyCaseStudyDataset, getPublicMethodologyManifest, getPublicMethodologyReproducibilityPacket,
  getPublicMethodologyVersioningAssuranceHash, inspectPublicMethodologyManifest, observabilityReviewRows,
  renderPublicMethodologyCaseStudyDatasetMarkdown, renderPublicMethodologyMarkdown, renderPublicMethodologyReproducibilityMarkdown
} from "../src/methodology/publicMethodology.js";
import { buildDiagnosticMethodologyVersioningReceipt } from "../src/diagnostic/methodologyVersioning.js";
import { canonicalize } from "../src/utils/json.js";
import { sha256Hex } from "../src/utils/hash.js";
import type { PublicMethodologyManifest } from "../src/methodology/publicMethodology.js";

/** A copy that claims another release, rehashed so only the release check can refuse it. */
function rehashedAs(version: string): PublicMethodologyManifest {
  const { hash: _hash, ...payload } = structuredClone(getPublicMethodologyManifest());
  const changed = { ...payload, version };
  return { ...changed, hash: sha256Hex(canonicalize(changed)) } as PublicMethodologyManifest;
}

describe("saved manifest refusals", () => {
  it("refuses input that is not a manifest object", () => {
    for (const input of [null, "manifest", [], 7]) {
      expect(() => inspectPublicMethodologyManifest(input)).toThrow("Expected a public methodology manifest.");
    }
  });

  it("refuses a self-consistent manifest of an unknown release in every reader", () => {
    const unknown = rehashedAs("1999.01.01-r001");
    const message = "Unrecognized public methodology reference: unknown methodology version";
    expect(() => inspectPublicMethodologyManifest(unknown)).toThrow(message);
    expect(() => observabilityReviewRows(unknown)).toThrow(message);
    expect(() => getPublicMethodologyVersioningAssuranceHash(unknown)).toThrow(message);
  });

  it("refuses a known historical release whose content is not the published one", () => {
    expect(() => inspectPublicMethodologyManifest(rehashedAs("2026.12.01-r228")))
      .toThrow("Unrecognized public methodology reference: methodology hash mismatch");
    const missingHash = { ...getPublicMethodologyManifest(), hash: 5 };
    expect(() => inspectPublicMethodologyManifest(missingHash)).toThrow("Public methodology content differs from its recorded hash.");
  });
});

describe("generation and rendering defaults", () => {
  it("stamps packets and datasets with the current time when none is given", () => {
    const before = Date.now();
    for (const generatedAt of [getPublicMethodologyReproducibilityPacket().generatedAt, getPublicMethodologyCaseStudyDataset().generatedAt]) {
      const stamped = Date.parse(generatedAt);
      expect(stamped).toBeGreaterThanOrEqual(before - 1000);
      expect(stamped).toBeLessThanOrEqual(Date.now() + 1000);
    }
  });

  it("renders an empty cell for a question with no L0 or L5 option", () => {
    const packet = structuredClone(getPublicMethodologyReproducibilityPacket({ generatedAt: "2026-01-01T00:00:00.000Z" }));
    const first = packet.questionBank.questions[0]!;
    first.options = [];
    const markdown = renderPublicMethodologyReproducibilityMarkdown(packet);
    expect(markdown).toContain(`| ${first.id} | ${first.layerName.replaceAll("|", "\\|")} | ${first.title.replaceAll("|", "\\|").replace(/\n/g, " ")} |  |  |`);
  });

  it("renders a missing per-case layer score as 0.00", () => {
    const dataset = structuredClone(getPublicMethodologyCaseStudyDataset({ generatedAt: "2026-01-01T00:00:00.000Z" }));
    const row = dataset.cases[0]!;
    row.layerScores = {};
    const line = renderPublicMethodologyCaseStudyDatasetMarkdown(dataset).split("\n").find(text => text.startsWith(`| ${row.caseId} | 0.00 |`));
    expect(line).toBeDefined();
    expect(line!.split("|").slice(2, -1).every(cell => cell.trim() === "0.00")).toBe(true);
  });

  it("renders a custom question set's unknown reach and a policy not required for external claims", () => {
    const manifest = structuredClone(getPublicMethodologyManifest());
    manifest.scoreScale = manifest.scoreScale.map(row => ({ ...row, questionsThatCanReach: null }));
    manifest.externalSourceVerificationPolicy = { ...manifest.externalSourceVerificationPolicy, requiredForExternalClaims: false };
    const markdown = renderPublicMethodologyMarkdown(manifest);
    expect(markdown).toContain("not known for a custom question set");
    expect(markdown).toContain("- Required for external claims: no");
  });
});

describe("methodology versioning receipt", () => {
  it("fails closed and names each missing audit field when the source-review rows are absent", () => {
    const manifest = { ...getPublicMethodologyManifest(), scoreClaimBoundaries: [], metricValidationGates: [] };
    const receipt = buildDiagnosticMethodologyVersioningReceipt(manifest);
    expect(receipt.status).toBe("fail_closed");
    expect(receipt.missingAuditFields.length).toBeGreaterThan(0);
    expect(receipt.missingAuditFields).toContain("sourceReview.chemGraph.metricGate");
    expect(receipt.failClosedReasons).toEqual(receipt.missingAuditFields.map(field => `Missing methodology-versioning audit field: ${field}`));
    expect(buildDiagnosticMethodologyVersioningReceipt(getPublicMethodologyManifest()).status).toBe("ready");
  });
});
