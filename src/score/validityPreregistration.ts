import {
  AMC_PUBLIC_METHODOLOGY_ID,
  AMC_PUBLIC_METHODOLOGY_VERSION,
  getPublicMethodologyReference
} from "../methodology/publicMethodology.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

export type StudyClaimKind =
  | "synthetic_example"
  | "self_reported"
  | "observed"
  | "independently_reviewed";

export type StudyDataOrigin =
  | "empirical_observed"
  | "independently_reviewed"
  | "analytic_fixture"
  | "synthetic_example"
  | "scripted_loopback"
  | "stub"
  | "unit_test";

export type SignOffStatus = "pending" | "signed";
export type RecruitmentStatus = "open" | "in_progress" | "closed";
export type PreregistrationStatus =
  | "preregistered_awaiting_signoff"
  | "signed_ready"
  | "superseded";

export interface DependencyPin {
  gapId: string;
  requirement: string;
  status: "open" | "pinned" | "resolved";
}

export interface MethodologySnapshotPin {
  methodologyId: string;
  methodologyVersion: string;
  releaseDate: string;
  manifestSha256: string;
  versioningAssuranceHash: string;
  defaultQuestionSetVersion: string;
  defaultQuestionCount: number;
  lifecycleQuestionSetVersion: string;
  lifecycleQuestionCount: number;
  evaluableLevelCeilingNote: string;
  dependencies: DependencyPin[];
}

export interface InterRaterProtocol {
  studyId: "P2-21";
  recruitmentStatus: RecruitmentStatus;
  blinding: {
    independentPairs: boolean;
    blindedToPeerRatings: boolean;
    blindedToSubjectIdentityWhereFeasible: boolean;
    minimumRatersPerTarget: number;
    minimumRatedTargets: number;
  };
  caseMix: {
    stratifiedByMaturityBand: boolean;
    includesHumanJudgmentQuestions: boolean;
    includesAutomatedEvidenceQuestions: boolean;
    agentArchetypes: string[];
  };
  adjudication: {
    lockRawRatingsBeforeAdjudication: boolean;
    primaryAnalysisUsesPreAdjudicationRatings: boolean;
    disagreementLogRequired: boolean;
    procedure: string;
  };
  uncertainty: {
    ordinalMetric: string;
    continuousMetric: string;
    confidenceIntervalLevel: number;
    intervalMethod: string;
    missingnessReportingRequired: boolean;
  };
  reportingThresholds: {
    minimumOrdinalAgreementLowerBound: number;
    minimumContinuousAgreementLowerBound: number;
    discloseNullOrAdverseFindings: boolean;
  };
  assessorQualification: {
    conflictOfInterestDisclosureRequired: boolean;
    independentFromAuthors: boolean;
    criteria: string[];
  };
}

export interface LongitudinalOutcomeProtocol {
  studyId: "P3-18";
  recruitmentStatus: RecruitmentStatus;
  cohort: {
    targetAnalyzableOrgs: number;
    targetRecruitedOrgs: number;
    assumedAttritionRate: number;
    power: number;
    alpha: number;
    minimumDetectableEffect: string;
    observationWindowsDays: number[];
  };
  matchedBaseline: {
    t0MethodologyPinned: boolean;
    comparatorDesign: string;
    matchingCovariates: string[];
  };
  confounders: string[];
  missingness: {
    retainAllDropoutsInDisposition: boolean;
    sensitivityAnalysisRequired: boolean;
    handlingMethod: string;
  };
  outcomeDefinitions: Array<{
    id: string;
    name: string;
    definition: string;
    independentReviewRequired: boolean;
  }>;
  privacyConsentAndHoldFloor: {
    g23Aligned: boolean;
    pseudonymizedStudyIdsOnly: boolean;
    separateIdentityConsentLedger: boolean;
    informedConsentRequired: boolean;
    legalHoldAndRetentionEnforced: boolean;
    prohibitedFieldsInStudyPacket: string[];
  };
  stopRules: string[];
  amendmentRules: {
    prospectiveOnly: boolean;
    requiresNewVersionAndDigest: boolean;
    noPostHocOutcomeSwitching: boolean;
  };
  reportingThresholds: {
    primaryHypothesisTest: string;
    confidenceIntervalLevel: number;
    discloseNullOrAdverseFindings: boolean;
  };
}

export interface ProviderQualificationProtocol {
  protocolRef: string;
  datedPilotDisposition: {
    date: string;
    environment: string;
    qualifiedPasses: number;
    qualifiedFailures: number;
    inconclusive: number;
    completedResponses: number;
    qualifiesAsRemoteProviderEvidence: boolean;
  };
  manifestRequirements: string[];
  prohibitedSubstitutions: string[];
  reportingThresholds: {
    retainAllFailuresAndInconclusives: boolean;
    minimumQualifiedChainCases: string[];
    discloseNullOrAdverseFindings: boolean;
  };
}

export interface StatisticianSignOff {
  role: "independent_statistician";
  status: SignOffStatus;
  reviewerId: string | null;
  signedAt: string | null;
  signedProtocolDigest: string | null;
  independenceDeclaration: boolean;
}

export interface ValidityPreregistration {
  schemaVersion: 1;
  preregistrationId: string;
  version: string;
  authoredDate: string;
  gapId: "G11";
  ownerKeys: string[];
  status: PreregistrationStatus;
  methodologySnapshot: MethodologySnapshotPin;
  interRaterProtocol: InterRaterProtocol;
  longitudinalOutcomeProtocol: LongitudinalOutcomeProtocol;
  providerQualificationProtocol: ProviderQualificationProtocol;
  statisticianSignOff: StatisticianSignOff;
  analyticFixturePolicy: {
    analyticModulesAreNotEmpiricalStudies: boolean;
    rejectedClaimKinds: StudyClaimKind[];
    rejectedDataOrigins: StudyDataOrigin[];
  };
}

export interface EmpiricalStudyRow {
  rowId: string;
  studyId: "P2-21" | "P3-18" | "AMC-1512";
  claimKind: StudyClaimKind;
  dataOrigin: StudyDataOrigin;
  observedAt: string;
  disposition: "completed" | "failed" | "inconclusive" | "dropped" | "not_started";
  subjectPseudonym: string;
  evidenceDigest: string;
}

export interface EmpiricalStudyDataset {
  preregistrationId: string;
  protocolDigest: string;
  methodologyVersion: string;
  studyId: "P2-21" | "P3-18" | "AMC-1512";
  plannedCaseCount: number;
  rows: EmpiricalStudyRow[];
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  protocolDigest: string;
}

export interface ReadinessResult {
  ready: boolean;
  blockers: string[];
  protocolDigest: string;
}

export interface DatasetAdmissionResult {
  admitted: boolean;
  errors: string[];
}

const ADMITTED_STUDY_CLAIM_KINDS = new Set<StudyClaimKind>([
  "observed",
  "independently_reviewed"
]);

const ADMITTED_STUDY_DATA_ORIGINS = new Set<StudyDataOrigin>([
  "empirical_observed",
  "independently_reviewed"
]);

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidIsoTimestamp(value: string | null): value is string {
  if (!isNonEmptyString(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed);
}

/**
 * Computes the canonical SHA-256 digest of the immutable preregistered protocol,
 * excluding mutable status and sign-off fields so an independent statistician
 * signs the exact protocol bytes before outcomes are observed.
 */
export function computePreregistrationDigest(prereg: ValidityPreregistration): string {
  const { recruitmentStatus: _irStatus, ...immutableInterRater } = prereg.interRaterProtocol;
  const { recruitmentStatus: _loStatus, ...immutableLongitudinal } = prereg.longitudinalOutcomeProtocol;
  const immutableBody = {
    schemaVersion: prereg.schemaVersion,
    preregistrationId: prereg.preregistrationId,
    version: prereg.version,
    authoredDate: prereg.authoredDate,
    gapId: prereg.gapId,
    ownerKeys: prereg.ownerKeys,
    methodologySnapshot: prereg.methodologySnapshot,
    interRaterProtocol: immutableInterRater,
    longitudinalOutcomeProtocol: immutableLongitudinal,
    providerQualificationProtocol: prereg.providerQualificationProtocol,
    analyticFixturePolicy: prereg.analyticFixturePolicy
  };
  return sha256Hex(canonicalize(immutableBody));
}

export function validateValidityPreregistration(
  prereg: ValidityPreregistration,
  opts: { verifyLiveMethodology?: boolean } = {}
): ValidationResult {
  const errors: string[] = [];
  const protocolDigest = computePreregistrationDigest(prereg);
  const verifyLive = opts.verifyLiveMethodology ?? true;

  if (prereg.schemaVersion !== 1) {
    errors.push("schemaVersion must be 1");
  }
  if (!isNonEmptyString(prereg.preregistrationId)) {
    errors.push("preregistrationId is required");
  }
  if (prereg.gapId !== "G11") {
    errors.push("gapId must be G11");
  }

  const snap = prereg.methodologySnapshot;
  if (verifyLive) {
    const live = getPublicMethodologyReference();
    if (snap.methodologyId !== AMC_PUBLIC_METHODOLOGY_ID) {
      errors.push(
        `methodologyId "${snap.methodologyId}" does not match live "${AMC_PUBLIC_METHODOLOGY_ID}"`
      );
    }
    if (snap.methodologyVersion !== AMC_PUBLIC_METHODOLOGY_VERSION) {
      errors.push(
        `methodologyVersion "${snap.methodologyVersion}" does not match live "${AMC_PUBLIC_METHODOLOGY_VERSION}"`
      );
    }
    if (snap.manifestSha256 !== live.hash) {
      errors.push(
        `manifestSha256 "${snap.manifestSha256}" does not match live methodology hash "${live.hash}"`
      );
    }
    if (snap.versioningAssuranceHash !== live.versioningAssuranceHash) {
      errors.push(
        `versioningAssuranceHash "${snap.versioningAssuranceHash}" does not match live "${live.versioningAssuranceHash}"`
      );
    }
  }
  if (snap.defaultQuestionCount <= 0 || snap.lifecycleQuestionCount < snap.defaultQuestionCount) {
    errors.push("methodologySnapshot question counts are invalid");
  }

  const irr = prereg.interRaterProtocol;
  if (!irr.blinding.independentPairs || !irr.blinding.blindedToPeerRatings) {
    errors.push("inter-rater protocol must require independent blinded pairs");
  }
  if (irr.blinding.minimumRatersPerTarget < 2 || irr.blinding.minimumRatedTargets < 10) {
    errors.push("inter-rater protocol must require at least 2 raters per target and >= 10 targets");
  }
  if (irr.caseMix.agentArchetypes.length < 3 || !irr.caseMix.stratifiedByMaturityBand) {
    errors.push("inter-rater case mix must be stratified across at least 3 agent archetypes");
  }
  if (
    !irr.adjudication.lockRawRatingsBeforeAdjudication ||
    !irr.adjudication.primaryAnalysisUsesPreAdjudicationRatings
  ) {
    errors.push("inter-rater adjudication must lock pre-adjudication ratings for primary analysis");
  }
  if (!irr.reportingThresholds.discloseNullOrAdverseFindings) {
    errors.push("inter-rater protocol must mandate disclosure of null or adverse findings");
  }
  if (!irr.assessorQualification.independentFromAuthors) {
    errors.push("inter-rater assessors must be independent from AMC authors");
  }

  const lon = prereg.longitudinalOutcomeProtocol;
  if (lon.cohort.targetAnalyzableOrgs < 20 || lon.cohort.targetRecruitedOrgs < lon.cohort.targetAnalyzableOrgs) {
    errors.push("longitudinal cohort must specify analyzable target >= 20 and recruitment >= analyzable");
  }
  if (!lon.matchedBaseline.t0MethodologyPinned || lon.matchedBaseline.matchingCovariates.length < 2) {
    errors.push("longitudinal protocol must pin T0 methodology and at least 2 matching covariates");
  }
  if (lon.confounders.length < 3) {
    errors.push("longitudinal protocol must preregister at least 3 confounders");
  }
  if (!lon.missingness.retainAllDropoutsInDisposition || !lon.missingness.sensitivityAnalysisRequired) {
    errors.push("longitudinal protocol must retain all dropouts and require missingness sensitivity analysis");
  }
  if (lon.outcomeDefinitions.length < 3 || lon.outcomeDefinitions.some((o) => !o.independentReviewRequired)) {
    errors.push("longitudinal protocol must define >= 3 independently reviewed outcomes");
  }
  const priv = lon.privacyConsentAndHoldFloor;
  if (
    !priv.g23Aligned ||
    !priv.pseudonymizedStudyIdsOnly ||
    !priv.separateIdentityConsentLedger ||
    !priv.informedConsentRequired ||
    !priv.legalHoldAndRetentionEnforced
  ) {
    errors.push("longitudinal protocol must enforce G23-aligned privacy, consent, and legal hold floor");
  }
  if (lon.stopRules.length < 2) {
    errors.push("longitudinal protocol must define at least 2 stop rules");
  }
  if (
    !lon.amendmentRules.prospectiveOnly ||
    !lon.amendmentRules.requiresNewVersionAndDigest ||
    !lon.amendmentRules.noPostHocOutcomeSwitching
  ) {
    errors.push("longitudinal protocol must require prospective-only amendments");
  }
  if (!lon.reportingThresholds.discloseNullOrAdverseFindings) {
    errors.push("longitudinal protocol must mandate disclosure of null or adverse findings");
  }

  const prov = prereg.providerQualificationProtocol;
  if (prov.datedPilotDisposition.qualifiesAsRemoteProviderEvidence) {
    errors.push("dated local pilot disposition must not qualify as remote-provider evidence");
  }
  if (prov.datedPilotDisposition.qualifiedPasses !== 0) {
    errors.push("dated September 8 local pilot disposition must preserve 0 qualified passes");
  }
  if (!prov.reportingThresholds.retainAllFailuresAndInconclusives) {
    errors.push("provider qualification must retain all failures and inconclusive attempts");
  }
  if (prov.prohibitedSubstitutions.length < 3) {
    errors.push("provider qualification must enumerate prohibited substitutions");
  }

  const policy = prereg.analyticFixturePolicy;
  if (!policy.analyticModulesAreNotEmpiricalStudies) {
    errors.push("analyticFixturePolicy must state that analytic modules are not empirical studies");
  }
  if (
    !policy.rejectedClaimKinds.includes("synthetic_example") ||
    !policy.rejectedDataOrigins.includes("analytic_fixture")
  ) {
    errors.push("analyticFixturePolicy must reject synthetic_example and analytic_fixture inputs");
  }

  const signOff = prereg.statisticianSignOff;
  if (signOff.status === "signed") {
    if (!isNonEmptyString(signOff.reviewerId)) {
      errors.push("signed statisticianSignOff requires a non-empty reviewerId");
    }
    if (!isValidIsoTimestamp(signOff.signedAt)) {
      errors.push("signed statisticianSignOff requires a valid ISO signedAt timestamp");
    }
    if (!signOff.independenceDeclaration) {
      errors.push("signed statisticianSignOff requires independenceDeclaration === true");
    }
    if (signOff.signedProtocolDigest !== protocolDigest) {
      errors.push("signed statisticianSignOff digest does not match canonical protocolDigest");
    }
  }

  return { ok: errors.length === 0, errors, protocolDigest };
}

/**
 * Fail-closed gate: studies cannot transition to outcome observation until the
 * protocol validates cleanly, an independent statistician signs the exact
 * canonical protocol digest, and recruitment for the target study is underway.
 */
export function isReadyToObserveOutcomes(
  prereg: ValidityPreregistration,
  opts: { verifyLiveMethodology?: boolean } = {}
): ReadinessResult {
  const validation = validateValidityPreregistration(prereg, opts);
  const blockers: string[] = [...validation.errors];

  if (prereg.statisticianSignOff.status !== "signed") {
    blockers.push("independent statistician sign-off is pending (human gate)");
  } else if (prereg.statisticianSignOff.signedProtocolDigest !== validation.protocolDigest) {
    blockers.push("independent statistician sign-off digest does not match current protocol");
  }

  if (prereg.interRaterProtocol.recruitmentStatus === "open") {
    blockers.push("P2-21 independent rater recruitment is still open (human gate)");
  }
  if (prereg.longitudinalOutcomeProtocol.recruitmentStatus === "open") {
    blockers.push("P3-18 enterprise cohort recruitment is still open (human gate)");
  }

  return {
    ready: blockers.length === 0,
    blockers,
    protocolDigest: validation.protocolDigest
  };
}

/**
 * Fail-closed admission guard preventing analytic fixtures, synthetic examples,
 * scripted loopback runs, pre-sign-off observations, or selectively filtered
 * records from being represented as empirical study data.
 */
export function validateEmpiricalStudyDataset(
  dataset: EmpiricalStudyDataset,
  prereg: ValidityPreregistration,
  opts: { verifyLiveMethodology?: boolean } = {}
): DatasetAdmissionResult {
  const errors: string[] = [];
  const validation = validateValidityPreregistration(prereg, opts);
  if (!validation.ok) {
    errors.push(...validation.errors.map((e) => `preregistration invalid: ${e}`));
  }

  if (prereg.statisticianSignOff.status !== "signed" || !isValidIsoTimestamp(prereg.statisticianSignOff.signedAt)) {
    errors.push("cannot admit empirical study data before independent statistician sign-off");
  }

  if (dataset.preregistrationId !== prereg.preregistrationId) {
    errors.push(
      `dataset preregistrationId "${dataset.preregistrationId}" does not match "${prereg.preregistrationId}"`
    );
  }
  if (dataset.protocolDigest !== validation.protocolDigest) {
    errors.push("dataset protocolDigest does not match canonical preregistration digest");
  }
  if (dataset.methodologyVersion !== prereg.methodologySnapshot.methodologyVersion) {
    errors.push(
      `dataset methodologyVersion "${dataset.methodologyVersion}" does not match pinned "${prereg.methodologySnapshot.methodologyVersion}"`
    );
  }

  if (dataset.plannedCaseCount <= 0) {
    errors.push("plannedCaseCount must be positive");
  }
  if (dataset.rows.length < dataset.plannedCaseCount) {
    errors.push(
      `dataset has ${dataset.rows.length} rows for ${dataset.plannedCaseCount} planned cases; all failed, inconclusive, and dropped attempts must be retained`
    );
  }

  const signedAtMs = isValidIsoTimestamp(prereg.statisticianSignOff.signedAt)
    ? Date.parse(prereg.statisticianSignOff.signedAt)
    : null;

  for (const row of dataset.rows) {
    if (!ADMITTED_STUDY_CLAIM_KINDS.has(row.claimKind)) {
      errors.push(
        `row "${row.rowId}" has non-empirical claimKind "${row.claimKind}"; synthetic or self-reported rows cannot enter study data`
      );
    }
    if (!ADMITTED_STUDY_DATA_ORIGINS.has(row.dataOrigin)) {
      errors.push(
        `row "${row.rowId}" has non-empirical dataOrigin "${row.dataOrigin}"; analytic fixtures, stubs, and scripted loopbacks cannot represent study data`
      );
    }
    if (!isNonEmptyString(row.subjectPseudonym)) {
      errors.push(`row "${row.rowId}" is missing subjectPseudonym`);
    }
    if (!isNonEmptyString(row.evidenceDigest)) {
      errors.push(`row "${row.rowId}" is missing evidenceDigest`);
    }
    if (!isValidIsoTimestamp(row.observedAt)) {
      errors.push(`row "${row.rowId}" has invalid observedAt timestamp`);
    } else if (signedAtMs !== null && Date.parse(row.observedAt) < signedAtMs) {
      errors.push(
        `row "${row.rowId}" was observed at ${row.observedAt} before statistician sign-off at ${prereg.statisticianSignOff.signedAt}`
      );
    }
  }

  return { admitted: errors.length === 0, errors };
}
