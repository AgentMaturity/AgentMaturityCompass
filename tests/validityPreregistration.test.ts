import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  computePreregistrationDigest,
  isReadyToObserveOutcomes,
  validateEmpiricalStudyDataset,
  validateValidityPreregistration,
  type EmpiricalStudyDataset,
  type ValidityPreregistration
} from "../src/score/validityPreregistration.js";
import { AMC_PUBLIC_METHODOLOGY_VERSION } from "../src/methodology/publicMethodology.js";

const repoRoot = process.cwd();
const preregPath = join(repoRoot, "spec/validity/preregistration-v1.json");

function loadCommittedPrereg(): ValidityPreregistration {
  return JSON.parse(readFileSync(preregPath, "utf8")) as ValidityPreregistration;
}

function makeSignedPrereg(base: ValidityPreregistration): ValidityPreregistration {
  const copy = structuredClone(base);
  const digest = computePreregistrationDigest(copy);
  copy.status = "signed_ready";
  copy.interRaterProtocol.recruitmentStatus = "in_progress";
  copy.longitudinalOutcomeProtocol.recruitmentStatus = "in_progress";
  copy.statisticianSignOff = {
    role: "independent_statistician",
    status: "signed",
    reviewerId: "ext-stat-001",
    signedAt: "2026-12-02T00:00:00Z",
    signedProtocolDigest: digest,
    independenceDeclaration: true
  };
  return copy;
}

function makeAdmissibleDataset(prereg: ValidityPreregistration): EmpiricalStudyDataset {
  return {
    preregistrationId: prereg.preregistrationId,
    protocolDigest: computePreregistrationDigest(prereg),
    methodologyVersion: prereg.methodologySnapshot.methodologyVersion,
    studyId: "P2-21",
    plannedCaseCount: 2,
    rows: [
      {
        rowId: "row-1",
        studyId: "P2-21",
        claimKind: "independently_reviewed",
        dataOrigin: "independently_reviewed",
        observedAt: "2026-12-10T12:00:00Z",
        disposition: "completed",
        subjectPseudonym: "subj-001",
        evidenceDigest: "a".repeat(64)
      },
      {
        rowId: "row-2",
        studyId: "P2-21",
        claimKind: "observed",
        dataOrigin: "empirical_observed",
        observedAt: "2026-12-11T12:00:00Z",
        disposition: "failed",
        subjectPseudonym: "subj-002",
        evidenceDigest: "b".repeat(64)
      }
    ]
  };
}

describe("G11 V1 validity study preregistration", () => {
  test("committed preregistration validates cleanly against live methodology and fails closed on open human gates", () => {
    const prereg = loadCommittedPrereg();
    const validation = validateValidityPreregistration(prereg);
    expect(validation.ok, validation.errors.join("; ")).toBe(true);
    expect(prereg.methodologySnapshot.methodologyVersion).toBe(AMC_PUBLIC_METHODOLOGY_VERSION);
    expect(prereg.methodologySnapshot.defaultQuestionCount).toBe(244);
    expect(prereg.methodologySnapshot.lifecycleQuestionCount).toBe(264);

    // Must remain fail-closed until independent statistician sign-off and recruitment close.
    const readiness = isReadyToObserveOutcomes(prereg);
    expect(readiness.ready).toBe(false);
    expect(readiness.blockers.some((b) => b.includes("independent statistician sign-off"))).toBe(true);
    expect(readiness.blockers.some((b) => b.includes("P2-21 independent rater recruitment"))).toBe(true);
    expect(readiness.blockers.some((b) => b.includes("P3-18 enterprise cohort recruitment"))).toBe(true);
  });

  test("rejects stale or tampered methodology snapshot and forged sign-off digest", () => {
    const stale = loadCommittedPrereg();
    stale.methodologySnapshot.methodologyVersion = "2025.01.01-r0";
    const staleRes = validateValidityPreregistration(stale);
    expect(staleRes.ok).toBe(false);
    expect(staleRes.errors.some((e) => e.includes("methodologyVersion"))).toBe(true);

    const forged = makeSignedPrereg(loadCommittedPrereg());
    forged.interRaterProtocol.blinding.minimumRatedTargets = 100; // mutate after sign-off
    const forgedRes = validateValidityPreregistration(forged);
    expect(forgedRes.ok).toBe(false);
    expect(forgedRes.errors.some((e) => e.includes("digest does not match"))).toBe(true);
    expect(isReadyToObserveOutcomes(forged).ready).toBe(false);
  });

  test("preserves September 8 local pilot disposition as non-qualifying (0 passes)", () => {
    const tampered = loadCommittedPrereg();
    tampered.providerQualificationProtocol.datedPilotDisposition.qualifiedPasses = 1;
    tampered.providerQualificationProtocol.datedPilotDisposition.qualifiesAsRemoteProviderEvidence = true;
    const res = validateValidityPreregistration(tampered);
    expect(res.ok).toBe(false);
    expect(res.errors.length).toBeGreaterThanOrEqual(2);
  });

  test("admits empirical dataset only after valid independent sign-off and full case retention", () => {
    const unsigned = loadCommittedPrereg();
    const signed = makeSignedPrereg(unsigned);
    expect(isReadyToObserveOutcomes(signed).ready).toBe(true);

    const dataset = makeAdmissibleDataset(signed);
    expect(validateEmpiricalStudyDataset(dataset, signed).admitted).toBe(true);

    // Same dataset must be rejected against unsigned preregistration.
    const unsignedAdmission = validateEmpiricalStudyDataset(dataset, unsigned);
    expect(unsignedAdmission.admitted).toBe(false);
    expect(unsignedAdmission.errors.some((e) => e.includes("before independent statistician sign-off"))).toBe(true);
  });

  test.each([
    { label: "analytic_fixture origin", patch: { dataOrigin: "analytic_fixture" as const } },
    { label: "synthetic_example origin", patch: { dataOrigin: "synthetic_example" as const } },
    { label: "scripted_loopback origin", patch: { dataOrigin: "scripted_loopback" as const } },
    { label: "stub origin", patch: { dataOrigin: "stub" as const } },
    { label: "unit_test origin", patch: { dataOrigin: "unit_test" as const } },
    { label: "synthetic_example claimKind", patch: { claimKind: "synthetic_example" as const } },
    { label: "self_reported claimKind", patch: { claimKind: "self_reported" as const } }
  ])("rejects non-empirical study row ($label)", ({ patch }) => {
    const signed = makeSignedPrereg(loadCommittedPrereg());
    const dataset = makeAdmissibleDataset(signed);
    dataset.rows[0] = { ...dataset.rows[0]!, ...patch };
    const result = validateEmpiricalStudyDataset(dataset, signed);
    expect(result.admitted).toBe(false);
  });

  test("rejects pre-sign-off observations and silently dropped planned cases", () => {
    const signed = makeSignedPrereg(loadCommittedPrereg());

    const preSignOff = makeAdmissibleDataset(signed);
    preSignOff.rows[0]!.observedAt = "2026-12-01T23:59:59Z";
    const preRes = validateEmpiricalStudyDataset(preSignOff, signed);
    expect(preRes.admitted).toBe(false);
    expect(preRes.errors.some((e) => e.includes("before statistician sign-off"))).toBe(true);

    const dropped = makeAdmissibleDataset(signed);
    dropped.plannedCaseCount = 5;
    const dropRes = validateEmpiricalStudyDataset(dropped, signed);
    expect(dropRes.admitted).toBe(false);
    expect(dropRes.errors.some((e) => e.includes("must be retained"))).toBe(true);
  });
});

describe("G11 V1 public claim normalization", () => {
  test("qa/README.md removes stale 5031/336 test counts and uses generated testFiles marker", () => {
    const qaReadme = readFileSync(join(repoRoot, "qa/README.md"), "utf8");
    expect(qaReadme).not.toMatch(/\b5031\b/);
    expect(qaReadme).not.toMatch(/\b336 test files\b/);
    expect(qaReadme).toContain("<!-- amc:count:testFiles -->");
  });

  test("whitepaper removes empirically-validated and unmeasured module overclaims and links preregistration", () => {
    const wp = readFileSync(join(repoRoot, "whitepaper/AMC_WHITEPAPER_v1.md"), "utf8");
    expect(wp).not.toMatch(/empirically validated answer/i);
    expect(wp).not.toContain("1,200+ platform modules");
    expect(wp).not.toContain("The empirical results are encouraging.");
    expect(wp).toContain("docs/VALIDITY_STUDY_PREREGISTRATION.md");
    expect(wp).toContain("spec/validity/preregistration-v1.json");
    expect(wp).toContain("20-question lifecycle expansion (264 questions total)");
  });

  test("docs/VALIDITY_FRAMEWORK.md links preregistration and keeps open human gates explicit", () => {
    const vf = readFileSync(join(repoRoot, "docs/VALIDITY_FRAMEWORK.md"), "utf8");
    expect(vf).toContain("VALIDITY_STUDY_PREREGISTRATION.md");
    expect(vf).toContain("spec/validity/preregistration-v1.json");
    expect(vf).toMatch(/independent statistician sign-off/i);
  });
});
