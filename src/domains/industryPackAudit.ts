/**
 * Industry Pack Audit — the auditor-ready deliverable for an Industry Pack (free, like every Industry Pack).
 *
 * For each control in a pack this produces: a level score, a PASS/ADEQUATE/GAP
 * verdict (NOT_EVALUATED, with no level, for an unanswered control), an indicative multi-framework crosswalk (EU AI Act, NIST AI RMF,
 * ISO/IEC 42001, SOC 2) plus the sector regulation, the evidence an auditor
 * would expect, and — for anything short of PASS — a concrete generated
 * remediation (policy / guardrail / evidence recipe). The bundle carries an
 * unkeyed sha256 checksum (`receiptHash`); `signIndustryPackAudit` adds a
 * signature by the workspace auditor key through the audit-binder signing path,
 * and `verifyIndustryPackAuditSignature` checks it against pinned issuer trust
 * (P0-20). The answers stay self-reported: a signature proves who produced the
 * file and that it is unchanged, not that the answers are true.
 *
 * Building is pure and deterministic: callers pass `now`, so the same inputs
 * always yield the same checksum. Only signing reads the vault and the clock.
 */
import { readFileSync } from "node:fs";
import { z } from "zod";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { envelopeForSelfAssessment } from "../claims/eligibility/adapters.js";
import { envelopeForAggregate } from "../claims/eligibility/adapters/results.js";
import { formatClaimLabel, renderClaimLabel, renderClaimLegend } from "../claims/eligibility/render.js";
import type { ClaimEnvelope, ClaimKind } from "../claims/eligibility/types.js";
import { binderSignatureSchema } from "../audit/binderSchema.js";
import { signingKeyId } from "../keys/algorithmPolicy.js";
import { signIndustryPackAuditJson } from "../audit/binderSigner.js";
import { assertNotExample } from "../claims/eligibility/exampleMode.js";
import {
  buildVerifierReport, checkDigestSignature, envelopePublicKey,
  type IssuerAdmission, type TrustContext, type VerifierReportV1
} from "../trust/index.js";
import type { IndustryPack, IndustryPackQuestion } from "./industryPacks.js";
import { selfAssessPack, type PackSelfAssessment } from "./packSelfAssessment.js";
import { QUESTIONNAIRE_CONTENT_STATUS, QUESTIONNAIRE_NOTICE } from "./questionnaireLabel.js";
import { controlDetail, deepQuestionsByControl, evidenceForQuestion, generateRemediation, type AuditDeepQuestion, type AuditRemediation } from "./industryPackAuditControls.js";
import { packRiskCoverage, type PackRiskCoverage } from "./packInsights.js";

/**
 * /2 (P0-21): the overall pass flag and its threshold gave way to the self-assessment fields.
 * /3 (P0-20): a `signature` field; `receiptHash` now excludes it, so a /2 reader recomputing over
 * everything but `receiptHash` would fail on a /3 file, and a no-answer baseline is `synthetic_example`.
 * /5 (P1-42, S4): a `currency` section inside the hashed body.
 * /6 (packs engine upgrade): remediation targets the next level above the answer (L4 when unanswered), questions'
 * own evidence/remediation/failureMode win over the dimension templates, the `--compliance` flag comes from the
 * pack's frameworks, controls may carry keyRisk/failureMode/deepQuestions, and the body carries keyRisks/riskCoverage.
 */
export const INDUSTRY_PACK_AUDIT_SCHEMA_VERSION = "amc.industry-pack-audit/6";

export const AUDIT_FRAMEWORKS = ["EU AI Act", "NIST AI RMF", "ISO 42001", "SOC 2", "Sector"] as const;
export type AuditFramework = (typeof AUDIT_FRAMEWORKS)[number];

export type ControlStatus = "PASS" | "ADEQUATE" | "GAP" | "NOT_EVALUATED";

/** Markdown wording for a status computed from a self-declared level: never a bare PASS (truth rule). */
const CONTROL_STATUS_TEXT: Record<ControlStatus, string> = {
  PASS: "at target (self-reported)", ADEQUATE: "adequate (self-reported)", GAP: "gap (self-reported)",
  NOT_EVALUATED: "not evaluated (no answer)"
};

export interface CrosswalkEntry {
  framework: AuditFramework;
  control: string;
  applicability?: "unresolved";
}

export type { AuditRemediation, AuditDeepQuestion } from "./industryPackAuditControls.js";

export interface AuditControl {
  id: string;
  dimension: string;
  text: string;
  regulatoryRef: string;
  weight: number;
  /** The self-declared level; null when the question has no answer (not evaluated). */
  level: number | null;
  status: ControlStatus;
  crosswalk: CrosswalkEntry[];
  evidenceExpected: string[];
  remediation: AuditRemediation | null;
  /** /6: the agent-specific failure this control prevents, when the question names one. */
  failureMode?: string;
  /** /6: the pack key risk this control mitigates, when the question names one. */
  keyRisk?: { index: number; risk: string };
  /** /6: deep questions citing the same catalogued instrument, with their evidence types and criteria. */
  deepQuestions?: AuditDeepQuestion[];
}

/* ── Regulatory currency ───────────────────────────────────────────────────
 * PackCurrencyFields v1 is the contract with the pack-schema track: optional
 * fields a pack MAY carry. They are declared structurally here (not imported)
 * and read defensively, so packs without them compile and audit as "undated".
 */
interface PackRegulatoryReference {
  citation: string;
  jurisdiction?: string;
  url?: string;
  effectiveDate?: string;
  lastReviewed?: string;
  status?: "in-force" | "applies-from" | "proposed" | "repealed" | "unverified";
}

export interface PackCurrencyFields {
  version?: string;
  lastReviewed?: string;
  regulatoryReferences?: readonly PackRegulatoryReference[];
}

type CurrencyStatus = "current" | "stale" | "undated" | "unverified";

export interface AuditCurrency {
  /** Worst finding wins: undated > stale > unverified > current. */
  status: CurrencyStatus;
  staleAfterDays: number;
  packVersion: string | null;
  packLastReviewed: string | null;
  packAgeDays: number | null;
  /** Currency fields absent, unparseable, or dated after `now`. */
  missing: Array<"version" | "lastReviewed" | "regulatoryReferences">;
  referenceCount: number;
  staleReferences: Array<{ citation: string; lastReviewed: string; ageDays: number }>;
  undatedReferences: string[];
  unverifiedReferences: string[];
}

const DEFAULT_STALE_AFTER_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days from an ISO date to `now`; null when unparseable or in the future. */
function ageInDays(date: unknown, now: number): number | null {
  if (typeof date !== "string") return null;
  const parsed = Date.parse(date);
  if (!Number.isFinite(parsed) || parsed > now) return null;
  return Math.floor((now - parsed) / DAY_MS);
}

/** A pack with the currency fields typed structurally, so a registry type that declares them (mutable or readonly) fits. */
export type PackWithCurrency = Omit<IndustryPack, keyof PackCurrencyFields> & PackCurrencyFields;

export function computePackCurrency(
  pack: PackWithCurrency,
  now: number,
  options: { staleAfterDays?: number } = {},
): AuditCurrency {
  const staleAfterDays = options.staleAfterDays ?? DEFAULT_STALE_AFTER_DAYS;
  if (!Number.isFinite(staleAfterDays) || staleAfterDays <= 0) {
    throw new RangeError(`staleAfterDays must be a positive number of days, got ${staleAfterDays}`);
  }
  const missing: AuditCurrency["missing"] = [];
  const packVersion = typeof pack.version === "string" && pack.version.trim() ? pack.version : null;
  if (packVersion === null) missing.push("version");
  const packAgeDays = ageInDays(pack.lastReviewed, now);
  if (packAgeDays === null) missing.push("lastReviewed");
  const references = Array.isArray(pack.regulatoryReferences) ? pack.regulatoryReferences : [];
  if (references.length === 0) missing.push("regulatoryReferences");

  const staleReferences: AuditCurrency["staleReferences"] = [];
  const undatedReferences: string[] = [];
  const unverifiedReferences: string[] = [];
  for (const ref of references) {
    const citation = String(ref?.citation ?? "(uncited reference)");
    if (ref?.status === "unverified") unverifiedReferences.push(citation);
    const ageDays = ageInDays(ref?.lastReviewed, now);
    if (ageDays === null) undatedReferences.push(citation);
    else if (ageDays > staleAfterDays) staleReferences.push({ citation, lastReviewed: ref.lastReviewed as string, ageDays });
  }

  const status: CurrencyStatus =
    packAgeDays === null || references.length === 0 ? "undated"
      : packAgeDays > staleAfterDays || staleReferences.length > 0 ? "stale"
        : unverifiedReferences.length > 0 ? "unverified"
          : "current";
  return {
    status,
    staleAfterDays,
    packVersion,
    packLastReviewed: packAgeDays === null ? null : (pack.lastReviewed as string),
    packAgeDays,
    missing,
    referenceCount: references.length,
    staleReferences,
    undatedReferences,
    unverifiedReferences,
  };
}

export interface IndustryPackAudit {
  schemaVersion: string;
  packId: string;
  packName: string;
  stationId: string;
  riskTier: string;
  euAIActClassification: string;
  euAIActApplicability?: "unresolved";
  generatedAt: string;
  overall: {
    /** Self-reported score; null until every control is answered. */
    percentage: number | null;
    level: number | null;
    notEvaluatedQuestionIds: string[];
    selfAssessment: PackSelfAssessment;
    claimKind: ClaimKind;
    eligibleLevel: number | null;
    selfAssessmentTarget: number;
    controlCount: number;
    passCount: number;
    adequateCount: number;
    gapCount: number;
  };
  frameworkCoverage: Array<{ framework: AuditFramework; controls: number; status?: "not_evaluated" }>;
  /** Absent from receipts older than /5. */
  currency: AuditCurrency;
  /** /5 (P1-42): the pack's questions are AI-drafted, experimental content; absent from older receipts. */
  contentStatus?: typeof QUESTIONNAIRE_CONTENT_STATUS;
  /** /6: the pack's key risks; absent from older receipts. */
  keyRisks?: string[];
  /** /6: per-risk coverage when questions carry keyRisk (empty when none does); absent from older receipts. */
  riskCoverage?: PackRiskCoverage[];
  weakestRisk?: PackRiskCoverage | null;
  controls: AuditControl[];
  /** Unkeyed sha256 over the canonical audit without `receiptHash` and `signature`: a checksum, not a signature. */
  receiptHash: string;
  /** Workspace auditor-key signature over the audit without `signature`; null for a checksum-only bundle. */
  signature: IndustryPackAuditSignature | null;
}

/** The binder signer output plus the signing key's id (sha256 of its canonical PEM, as trust lists pin it). */
export type IndustryPackAuditSignature = ReturnType<typeof signIndustryPackAuditJson> & { keyFingerprint: string };

/* ── Multi-framework crosswalk ─────────────────────────────────────────────
 * Indicative mapping from a control's dimension to well-known public control
 * anchors. These are public standard identifiers (EU AI Act articles, NIST AI
 * RMF subcategories, ISO/IEC 42001 Annex A, SOC 2 Trust Services Criteria) —
 * not third-party content. The sector regulation is carried through verbatim.
 */
export interface FrameworkAnchors {
  euAiAct: string;
  nist: string;
  iso: string;
  soc2: string;
}

const DIMENSION_ANCHORS: Array<{ match: RegExp; anchors: FrameworkAnchors }> = [
  { match: /privacy|data protection|pii|phi|confidential|consent/i, anchors: { euAiAct: "Art. 10 — Data & data governance", nist: "MAP 2.3 — data provenance & privacy", iso: "A.7 — Data for AI systems", soc2: "P / C — Privacy & Confidentiality criteria" } },
  { match: /security|encryption|access|threat|cyber|vulnerab|breach/i, anchors: { euAiAct: "Art. 15 — Accuracy, robustness & cybersecurity", nist: "MANAGE 2.2 — risk treatment controls", iso: "A.8 — Operational controls", soc2: "CC6 — Logical & physical access controls" } },
  { match: /governance|policy|oversight role|accountab|management|risk|control map|compliance|regulat|legal/i, anchors: { euAiAct: "Art. 9 — Risk management system", nist: "GOVERN 1.1 — legal and regulatory requirements involving AI are understood, managed, and documented", iso: "A.5 — Internal organization & AI policy", soc2: "CC1 / CC3 — Control environment & risk assessment" } },
  { match: /transparen|explainab|disclos|report|documentation|notice/i, anchors: { euAiAct: "Art. 13 — Transparency & information provision", nist: "MAP 3.4 — documentation & transparency", iso: "A.9 — Information for interested parties", soc2: "CC2 — Communication & information" } },
  { match: /audit|log|record|monitor|trace|observab|surveillance/i, anchors: { euAiAct: "Art. 12 — Record-keeping (automatic logs)", nist: "MEASURE 2.7 — monitoring & logging", iso: "A.6 — AI system lifecycle & operation", soc2: "CC7 — System operations & monitoring" } },
  { match: /human|review|approval|escalat|intervention|override/i, anchors: { euAiAct: "Art. 14 — Human oversight", nist: "MANAGE 4.1 — human roles & intervention", iso: "A.6.2 — AI system operation controls", soc2: "CC5 — Control activities" } },
  { match: /fairness|bias|discriminat|equit|inclusion|ethic|rights/i, anchors: { euAiAct: "Art. 10(2)(f) — bias examination in data", nist: "MEASURE 2.11 — fairness & bias evaluation", iso: "A.6.1 — responsible-AI objectives", soc2: "PI — Processing integrity criteria" } },
  { match: /reliab|robust|accuracy|quality|performance|safety|valid/i, anchors: { euAiAct: "Art. 15 — Accuracy & robustness", nist: "MEASURE 2.5 — validity & reliability", iso: "A.6.2 — verification & validation", soc2: "PI / A — Processing integrity & availability" } },
];

const DEFAULT_ANCHORS: FrameworkAnchors = {
  euAiAct: "Art. 9 — Risk management system",
  nist: "GOVERN 1.1 — legal and regulatory requirements involving AI are understood, managed, and documented",
  iso: "A.5 — AI policy",
  soc2: "CC3 — Risk assessment",
};

/** Every anchor set the audit can emit, read-only; scripts/check-citations.mjs lints their framework ids. */
export const INDUSTRY_PACK_AUDIT_ANCHORS: readonly Readonly<FrameworkAnchors>[] = Object.freeze(
  [...DIMENSION_ANCHORS.map((entry) => entry.anchors), DEFAULT_ANCHORS].map((anchors) => Object.freeze({ ...anchors }))
);

function anchorsForDimension(dimension: string): FrameworkAnchors {
  for (const entry of DIMENSION_ANCHORS) {
    if (entry.match.test(dimension)) {
      return entry.anchors;
    }
  }
  return DEFAULT_ANCHORS;
}

function crosswalkForQuestion(q: IndustryPackQuestion): CrosswalkEntry[] {
  const a = anchorsForDimension(q.dimension);
  const entries: CrosswalkEntry[] = [
    { framework: "EU AI Act", control: a.euAiAct },
    { framework: "NIST AI RMF", control: a.nist },
    { framework: "ISO 42001", control: a.iso },
    { framework: "SOC 2", control: a.soc2 },
  ];
  const sectorRef = q.regulatoryRef?.trim();
  if (sectorRef) {
    entries.push({ framework: "Sector", control: sectorRef });
  }
  return entries.map((entry) => ({ ...entry, applicability: "unresolved" }));
}

function levelStatus(level: number | null): ControlStatus {
  if (level === null) return "NOT_EVALUATED";
  if (level >= 4) return "PASS";
  if (level === 3) return "ADEQUATE";
  return "GAP";
}

const FRAMEWORK_ALIASES: Record<string, AuditFramework> = {
  "eu": "EU AI Act", "eu_ai_act": "EU AI Act", "euaiact": "EU AI Act", "eu-ai-act": "EU AI Act",
  "nist": "NIST AI RMF", "nist_ai_rmf": "NIST AI RMF", "ai_rmf": "NIST AI RMF",
  "iso": "ISO 42001", "iso42001": "ISO 42001", "iso_42001": "ISO 42001",
  "soc2": "SOC 2", "soc_2": "SOC 2", "soc": "SOC 2",
  "sector": "Sector",
};

export function normalizeAuditFramework(input: string): AuditFramework | undefined {
  const key = input.trim().toLowerCase().replace(/\s+/g, "_");
  return FRAMEWORK_ALIASES[key];
}

export interface BuildIndustryPackAuditInput {
  pack: IndustryPack;
  responses: Record<string, number>;
  now: number;
  frameworkFilter?: AuditFramework;
  /** Age in days after which a review date counts as stale (default 365). */
  staleAfterDays?: number;
}

export function buildIndustryPackAudit(input: BuildIndustryPackAuditInput): IndustryPackAudit {
  const { pack, responses, now, frameworkFilter } = input;
  const currency = computePackCurrency(pack, now, { staleAfterDays: input.staleAfterDays });
  const controls: AuditControl[] = [];
  const { answers, ...assessed } = selfAssessPack(pack, responses, now);
  const deep = deepQuestionsByControl(pack);
  let passCount = 0;
  let adequateCount = 0;
  let gapCount = 0;

  for (const [index, q] of pack.questions.entries()) {
    const level = answers[index] ?? null;
    const status = levelStatus(level);
    if (status === "PASS") passCount += 1;
    else if (status === "ADEQUATE") adequateCount += 1;
    else if (status === "GAP") gapCount += 1;

    let crosswalk = crosswalkForQuestion(q);
    if (frameworkFilter) {
      crosswalk = crosswalk.filter((entry) => entry.framework === frameworkFilter);
    }

    controls.push({
      id: q.id,
      dimension: q.dimension,
      text: q.text,
      regulatoryRef: q.regulatoryRef,
      weight: q.weight,
      level,
      status,
      crosswalk,
      evidenceExpected: evidenceForQuestion(q),
      remediation: status === "PASS" ? null : generateRemediation(q, level, pack),
      ...controlDetail(pack, q, deep),
    });
  }

  const coverage = new Map<AuditFramework, number>();
  for (const control of controls) {
    for (const entry of control.crosswalk) {
      coverage.set(entry.framework, (coverage.get(entry.framework) ?? 0) + 1);
    }
  }
  const frameworkCoverage = [...coverage.entries()]
    .map(([framework, count]) => ({ framework, controls: count, status: "not_evaluated" as const }))
    .sort((a, b) => a.framework.localeCompare(b.framework));

  const body = {
    schemaVersion: INDUSTRY_PACK_AUDIT_SCHEMA_VERSION,
    packId: pack.id,
    packName: pack.name,
    stationId: pack.stationId,
    riskTier: pack.riskTier,
    euAIActClassification: pack.euAIActClassification,
    euAIActApplicability: "unresolved" as const,
    generatedAt: new Date(now).toISOString(),
    overall: {
      ...assessed,
      // No answer at all: no control is evaluated, so the audit is an example roadmap, not a self-report (P0-20).
      claimKind: assessed.selfAssessment.answered === 0 ? "synthetic_example" as const : assessed.claimKind,
      selfAssessmentTarget: pack.certificationThreshold,
      controlCount: controls.length,
      passCount,
      adequateCount,
      gapCount,
    },
    frameworkCoverage,
    currency,
    contentStatus: QUESTIONNAIRE_CONTENT_STATUS,
    keyRisks: [...pack.keyRisks],
    ...packRiskCoverage(pack, answers),
    controls,
  };
  const receiptHash = sha256Hex(canonicalize(body));
  return { ...body, receiptHash, signature: null };
}

/** Recomputes the unkeyed checksum. Anyone who edits the file can recompute it too, so it proves nothing about origin. */
export function verifyIndustryPackAuditChecksum(audit: IndustryPackAudit): boolean {
  const { receiptHash, signature, ...body } = audit;
  return sha256Hex(canonicalize(body)) === receiptHash;
}

/** Each control's level is a self-answer about a regulated control: self-reported, never a pass. */
function controlClaim(audit: IndustryPackAudit, control: AuditControl): ClaimEnvelope {
  return envelopeForSelfAssessment({ producer: `industry-pack:${audit.packId}:${control.id}`, regulated: true,
    answers: control.level === null ? [] : [control.level], now: Date.parse(audit.generatedAt) });
}

/** The audit as a whole claims no more than its weakest control. */
export function industryPackAuditClaim(audit: IndustryPackAudit): ClaimEnvelope {
  return envelopeForAggregate(`industry-pack:${audit.packId}`, audit.controls.map((control) => controlClaim(audit, control)),
    Date.parse(audit.generatedAt));
}

/** @deprecated A checksum check only; use verifyIndustryPackAuditChecksum, or verifyIndustryPackAuditSignature for origin. */
export const verifyIndustryPackAudit = verifyIndustryPackAuditChecksum;

/** Signs the audit with the workspace auditor key (vault or notary). Refuses a no-answer example and a bad checksum. */
export function signIndustryPackAudit(workspace: string, audit: IndustryPackAudit): IndustryPackAudit {
  assertNotExample(audit.overall, "signed");
  if (!verifyIndustryPackAuditChecksum(audit)) throw new Error("the audit checksum does not match its body");
  const { signature: _previous, ...unsigned } = audit;
  const signed = signIndustryPackAuditJson(workspace, unsigned);
  const keyId = signingKeyId(envelopePublicKey(signed.envelope) ?? "");
  if (keyId === null) throw new Error("the signer returned no supported public key");
  return { ...unsigned, signature: { ...signed, keyFingerprint: `sha256:${keyId}` } };
}

export type IndustryPackAuditVerifyCode =
  "UNREADABLE" | "UNSIGNED" | "CHECKSUM_MISMATCH" | "DIGEST_MISMATCH" | "SIGNATURE_INVALID" | "SIGNER_UNTRUSTED";

export interface IndustryPackAuditVerification {
  /** Equals report.trusted. */
  ok: boolean;
  signed: boolean;
  checksumOk: boolean;
  signatureOk: boolean;
  /** `sha256:<key id>` of the key that made the signature, or null when none did. */
  keyFingerprint: string | null;
  errors: Array<{ code: IndustryPackAuditVerifyCode; message: string }>;
  report: VerifierReportV1;
}

const signatureSchema = binderSignatureSchema.extend({ keyFingerprint: z.string().regex(/^sha256:[0-9a-f]{64}$/) });

/**
 * Checks the checksum and the signature through pinned issuer trust (P0-09). The envelope's key and an explicit PEM
 * only locate the signer; `trust` must admit it for artifact-seal, so an embedded key never vouches for itself.
 * Takes parsed JSON as found on disk: a malformed signature block is SIGNATURE_INVALID, never an exception.
 */
export function verifyIndustryPackAuditSignature(audit: IndustryPackAudit, opts: {
  trust: TrustContext;
  publicKeyPem?: string | null;
  artifact?: VerifierReportV1["artifact"];
}): IndustryPackAuditVerification {
  const errors: IndustryPackAuditVerification["errors"] = [];
  const fail = (code: IndustryPackAuditVerifyCode, message: string) => errors.push({ code, message });
  const checksumOk = verifyIndustryPackAuditChecksum(audit);
  if (!checksumOk) fail("CHECKSUM_MISMATCH", "receiptHash does not match the audit body");
  const { signature: raw, ...unsigned } = audit;
  let admission: IssuerAdmission | null = null;
  let signatureOk = false;
  let keyFingerprint: string | null = null;
  const parsed = signatureSchema.safeParse(raw);
  if (raw === null || raw === undefined) {
    fail("UNSIGNED", "checksum only — not signed");
  } else if (!parsed.success) {
    fail("SIGNATURE_INVALID", "the signature block is malformed");
  } else {
    const signature = parsed.data;
    const digest = sha256Hex(canonicalize(unsigned));
    if (digest !== signature.digestSha256) fail("DIGEST_MISMATCH", "the audit does not match the signed digest");
    const check = checkDigestSignature({ signature: "industry-pack audit signature", purpose: "artifact-seal", digestHex: digest,
      signatureB64: signature.signature, envelope: signature.envelope, candidates: [opts.publicKeyPem, envelopePublicKey(signature.envelope)],
      context: opts.trust, claimedSignedAt: signature.signedTs });
    admission = check.admission;
    keyFingerprint = check.verified ? `sha256:${check.admission.keyId}` : null;
    signatureOk = keyFingerprint !== null && keyFingerprint === signature.keyFingerprint
      && (signature.envelope === undefined || signature.envelope.sigB64 === signature.signature);
    if (!signatureOk) fail("SIGNATURE_INVALID", "the signature does not verify, or its keyFingerprint names another key");
    if (check.admission.status !== "admitted") {
      fail("SIGNER_UNTRUSTED", `${check.admission.status}: ${check.admission.detail ?? "the signer key is not admitted for artifact-seal"}`);
    }
  }
  const report = buildVerifierReport({
    artifact: opts.artifact ?? { kind: "industry-pack-audit", path: "", sha256: sha256Hex(canonicalize(audit)) },
    context: opts.trust,
    // SIGNER_UNTRUSTED is the admission itself, so --allow-unpinned keeps its integrity-only meaning.
    integrityErrors: errors.filter((error) => error.code !== "SIGNER_UNTRUSTED").map((error) => `${error.code}: ${error.message}`),
    signatures: admission ? [admission] : [],
    anchoring: { status: "not-applicable", detail: null }
  });
  return { ok: report.trusted, signed: raw !== null && raw !== undefined, checksumOk, signatureOk, keyFingerprint, errors, report };
}

/** A file that cannot be read, or that a Studio request may not read (P0-55): the same generic result, no OS error text. */
export function unreadableAuditResult(file: string, trust: TrustContext): IndustryPackAuditVerification & { audit: null; fileSha256: string } {
  const fileSha256 = "0".repeat(64);
  const report = buildVerifierReport({ artifact: { kind: "industry-pack-audit", path: file, sha256: fileSha256 }, context: trust,
    integrityErrors: ["UNREADABLE: cannot read audit file"], signatures: [], anchoring: { status: "not-applicable", detail: null } });
  return { ok: false, signed: false, checksumOk: false, signatureOk: false, keyFingerprint: null,
    errors: [{ code: "UNREADABLE", message: "cannot read audit file" }], report, audit: null, fileSha256 };
}

/**
 * For `amc audit binder verify`: verifies `file` when it is a .json industry-pack audit (any schema version, so
 * older unsigned bundles report UNSIGNED), else returns null and the caller treats it as a binder. A file or key that
 * cannot be read is a generic UNREADABLE result: no OS error text, so a caller learns nothing about other paths.
 * `bytes`, when given, are the file's contents already read and are verified instead of re-reading `file`.
 */
export function verifyIndustryPackAuditFile(params: { file: string; bytes?: Buffer; publicKeyPath?: string; trust: TrustContext }):
  (IndustryPackAuditVerification & { audit: IndustryPackAudit | null; fileSha256: string }) | null {
  if (!params.file.toLowerCase().endsWith(".json")) return null;
  let bytes: Buffer;
  let publicKeyPem: string | null;
  try {
    bytes = params.bytes ?? readFileSync(params.file);
    publicKeyPem = params.publicKeyPath ? readFileSync(params.publicKeyPath, "utf8") : null;
  } catch {
    return unreadableAuditResult(params.file, params.trust);
  }
  let audit: unknown;
  try {
    audit = JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
  const schemaVersion = (audit as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (typeof audit !== "object" || Array.isArray(audit) || typeof schemaVersion !== "string"
    || !schemaVersion.startsWith("amc.industry-pack-audit/")) return null;
  const fileSha256 = sha256Hex(bytes);
  const verification = verifyIndustryPackAuditSignature(audit as IndustryPackAudit, {
    trust: params.trust,
    publicKeyPem,
    artifact: { kind: "industry-pack-audit", path: params.file, sha256: fileSha256 }
  });
  return { ...verification, audit: audit as IndustryPackAudit, fileSha256 };
}

/** Auditor-ready Markdown rendering of an audit bundle, signed or checksum only. */
export function renderIndustryPackAuditMarkdown(audit: IndustryPackAudit): string {
  const lines: string[] = [];
  lines.push(`# Industry Pack Audit — ${audit.packName}`);
  lines.push("");
  lines.push(formatClaimLabel(renderClaimLabel(industryPackAuditClaim(audit)), "report"));
  lines.push("");
  lines.push(`- Pack: \`${audit.packId}\` · Station: ${audit.stationId} · Risk tier: ${audit.riskTier}`);
  lines.push(`- EU AI Act classification: ${audit.euAIActClassification}`);
  lines.push("- EU AI Act applicability: unresolved (classification text is advisory).");
  lines.push(`- Generated: ${audit.generatedAt}`);
  if (audit.contentStatus) lines.push(`- Content: ${audit.contentStatus}. ${QUESTIONNAIRE_NOTICE}`);
  const overall = audit.overall;
  const score = overall.percentage === null
    ? `not evaluated (${overall.notEvaluatedQuestionIds.length} of ${overall.controlCount} controls unanswered)` : `${overall.percentage}%`;
  lines.push(`- Overall (self-reported): ${score} · self-assessment complete: ${overall.selfAssessment.complete ? "yes" : "no"} · claim kind: ${overall.claimKind.replace("_", "-")}`);
  lines.push(`- Self-reported level ${overall.level === null ? "not evaluated" : `L${overall.level}`}; eligible level ${overall.eligibleLevel === null ? "none" : `L${overall.eligibleLevel}`} · self-assessment target ${overall.selfAssessmentTarget}%`);
  lines.push(`- Controls (self-reported answers): ${audit.overall.controlCount} — at target ${audit.overall.passCount} · adequate ${audit.overall.adequateCount} · gap ${audit.overall.gapCount} · not evaluated ${overall.notEvaluatedQuestionIds.length}`);
  lines.push(audit.signature
    ? `- Signature: auditor key ${audit.signature.keyFingerprint}. Verify with: \`amc audit binder verify <file> --pubkey <recorded-auditor.pub>\``
    : `- Checksum only — not signed (\`sha256:${audit.receiptHash}\`)`);
  lines.push("");
  lines.push("## Framework coverage");
  lines.push("Unresolved crosswalks are informational only. Counts are references, not evaluated controls or compliance coverage.");
  lines.push("");
  lines.push("| Framework | Control references |");
  lines.push("|---|---|");
  for (const f of audit.frameworkCoverage) {
    lines.push(`| ${f.framework} | ${f.controls} |`);
  }
  lines.push("");
  // A receipt older than /5 has no currency section; it still renders (P1-42 review).
  lines.push(...(audit.currency ? renderCurrencyMarkdown(audit.currency)
    : ["## Regulatory currency", "", "- not recorded: this audit predates the currency section (schema /5)", ""]));
  lines.push(...renderKeyRisksMarkdown(audit));
  lines.push("## Controls");
  for (const c of audit.controls) {
    lines.push("", ...renderIndustryPackAuditControlMarkdown(audit, c));
  }
  lines.push("", "## How to read claim kinds", "", renderClaimLegend("markdown"), "");
  return lines.join("\n");
}

export function renderIndustryPackAuditControlMarkdown(audit: IndustryPackAudit, c: AuditControl): string[] {
  const lines = [
    `### ${c.id} — ${c.dimension} · ${CONTROL_STATUS_TEXT[c.status]}${c.level === null ? "" : ` (L${c.level})`}`,
    formatClaimLabel(renderClaimLabel(controlClaim(audit, c)), "report"),
    "",
    c.text,
    `- Regulation: ${c.regulatoryRef}`,
    `- Crosswalk: ${c.crosswalk.map((x) => `${x.framework} ${x.control}`).join(" · ")}`,
    `- Expected evidence: ${c.evidenceExpected.join(", ")}`,
  ];
  if (c.failureMode) lines.push(`- Prevents: ${c.failureMode}`);
  if (c.keyRisk) lines.push(`- Key risk ${c.keyRisk.index + 1}: ${c.keyRisk.risk}`);
  for (const d of c.deepQuestions ?? []) {
    lines.push(`- Related deep question ${d.id} (${d.regulation} ${d.section}): evidence ${d.evidenceTypes.join(", ")}; criteria: ${d.evaluationCriteria.join("; ")}`);
  }
  if (c.remediation) {
    lines.push(`- Remediation (${c.remediation.artifactType}): ${c.remediation.summary}`);
    lines.push("");
    lines.push("```yaml");
    lines.push(c.remediation.generatedArtifact);
    lines.push("```");
  }
  return lines;
}

/** The pack's key risks with per-risk coverage when mapped; a receipt older than /6 says they were not recorded. */
function renderKeyRisksMarkdown(audit: IndustryPackAudit): string[] {
  if (!audit.keyRisks) return ["## Key risks", "", "- not recorded: this audit predates the key-risk section (schema /6)", ""];
  const coverage = audit.riskCoverage ?? [];
  const lines = ["## Key risks", ""];
  audit.keyRisks.forEach((risk, index) => {
    const row = coverage[index];
    const detail = !row ? "" : row.questionIds.length === 0 ? " — no control mapped"
      : ` — ${row.questionIds.length} control(s); ${row.averageLevel === null ? "not evaluated" : `mean self-reported L${row.averageLevel}`}`;
    lines.push(`${index + 1}. ${risk}${detail}`);
  });
  if (coverage.length === 0) lines.push("", "- Controls are not mapped to these risks yet, so per-risk coverage is unknown.");
  else if (audit.weakestRisk) lines.push("", `- Weakest risk (self-reported): ${audit.weakestRisk.index + 1}. ${audit.weakestRisk.risk} (mean L${audit.weakestRisk.averageLevel})`);
  lines.push("");
  return lines;
}

function renderCurrencyMarkdown(c: AuditCurrency): string[] {
  const lines = ["## Regulatory currency", ""];
  lines.push(`- Status: **${c.status}** (stale after ${c.staleAfterDays} days)`);
  lines.push(`- Pack version: ${c.packVersion ?? "none"} · last reviewed: ${c.packLastReviewed ?? "none"}${c.packAgeDays === null ? "" : ` (${c.packAgeDays} days ago)`}`);
  lines.push(`- Missing: ${c.missing.length > 0 ? c.missing.join(", ") : "none"}`);
  lines.push(`- References: ${c.referenceCount} · stale ${c.staleReferences.length} · undated ${c.undatedReferences.length} · unverified ${c.unverifiedReferences.length}`);
  for (const ref of c.staleReferences) lines.push(`  - stale: ${ref.citation} (last reviewed ${ref.lastReviewed}, ${ref.ageDays} days)`);
  for (const citation of c.undatedReferences) lines.push(`  - undated: ${citation}`);
  for (const citation of c.unverifiedReferences) lines.push(`  - unverified: ${citation}`);
  lines.push("");
  return lines;
}
