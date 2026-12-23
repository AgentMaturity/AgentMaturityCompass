import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import YAML from "yaml";
import { getPublicKeyHistory } from "../crypto/keys.js";
import { claimFields } from "../claims/eligibility/render.js";
import { parseWindowToMs } from "../utils/time.js";
import { pathExists, readUtf8 } from "../utils/fs.js";
import { openLedger } from "../ledger/ledger.js";
import { resolveAgentId } from "../fleet/paths.js";
import { descopedReason, familyReview, type ComplianceFramework } from "./frameworks.js";
import { defaultComplianceMapsFile } from "./builtInMappings.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { complianceMapsPath, publishComplianceMaps, publishComplianceMapsAsync, readComplianceMapsPair, type ComplianceMapsPublicationOptions } from "./complianceMapPublication.js";
import {
  complianceMapsSchema,
  type ComplianceCategoryResult,
  type ComplianceCategoryStatus,
  type ComplianceMapping,
  type ComplianceMapsFile,
  type ComplianceMapsFileInput,
  type ComplianceReportJson
} from "./mappingSchema.js";
import { coverageScore } from "./coverageScorer.js";
import { excludeFromLiveTraffic } from "../budgets/measuredUsage.js";
import { countAttestedOnce, effectiveTrustTier, eventMeta, evidenceProducer, readerTrustFor } from "../claims/evidenceProvenance.js";
import { evidenceForSessionVerification } from "../ledger/encryption/ledgerCipher.js";
import { isDiagnosticGeneratedAudit } from "../diagnostic/runVerdictReceipt.js";
import type { ClaimEnvelope, ResultState } from "../claims/eligibility/types.js";
import { envelopeForAggregate, envelopeForUnverifiedResult } from "../claims/eligibility/adapters/results.js";
import { loadCatalog } from "../catalog/loader.js";
import type { ControlResult } from "../catalog/evidence/types.js";
import {
  complianceContext, evaluateMappingRequirement, ledgerChainError, type ComplianceEvidenceSource, type RequirementEvaluation
} from "../catalog/evidence/mappingAdapter.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { subjectRole, verifiedAssuranceByPack } from "./evidenceBinding.js";
import { stationsForMapping } from "./stationTags.js";
import { attributedValidationFinding } from "./validationDiagnosticFinding.js";
import type { EvidenceEvent } from "../types.js";
import type { Station } from "../domains/stations.js";

/** Retained sync SDK API. Its checked signature is prepared before the first body replacement. */
export function initComplianceMaps(workspace: string, file?: ComplianceMapsFileInput): { path: string; sigPath: string } {
  return publishComplianceMaps(workspace, file);
}
/** Maintained initialized-workspace path; no provider work occurs under the short publication lock. */
export function initComplianceMapsAsync(workspace: string, file?: ComplianceMapsFileInput, options: ComplianceMapsPublicationOptions = {}): Promise<{ path: string; sigPath: string }> {
  return publishComplianceMapsAsync(workspace, file, options);
}

export function loadComplianceMaps(workspace: string, explicitPath?: string): ComplianceMapsFile {
  const path = explicitPath ? resolve(workspace, explicitPath) : complianceMapsPath(workspace);
  if (!pathExists(path)) {
    if (!explicitPath) {
      return defaultComplianceMapsFile();
    }
    throw new Error(`Compliance maps not found: ${path}`);
  }
  return complianceMapsSchema.parse(YAML.parse(readUtf8(path)) as unknown);
}

function verifyComplianceMapsBytes(workspace: string, path: string, body: Buffer | null, sidecar: Buffer | null): {
  valid: boolean; signatureExists: boolean; reason: string | null; path: string; sigPath: string;
} {
  const sigPath = `${path}.sig`;
  if (body === null) return { valid: false, signatureExists: false, reason: "compliance maps missing", path, sigPath };
  if (sidecar === null) return { valid: false, signatureExists: false, reason: "compliance maps signature missing", path, sigPath };
  return { ...verifyAuditorSignatureBytes(workspace, "COMPLIANCE_MAPS", body, sidecar), signatureExists: true, path, sigPath };
}
export class ComplianceMapsUntrustedError extends Error {
  readonly code = "COMPLIANCE_MAPS_UNTRUSTED";
  constructor(readonly path: string, reason: string | null) {
    super(`COMPLIANCE_MAPS_UNTRUSTED: ${path} ${reason ?? "does not verify"}; fix or remove the file (plain \`amc compliance init\` rewrites the built-in set), nothing was merged or re-signed`);
    this.name = "ComplianceMapsUntrustedError";
  }
}
/**
 * The workspace's signed maps, parsed from the very bytes whose signature verified (one read: nothing can change between
 * the check and the parse), or the built-in defaults when no file exists. A file that is unsigned or does not verify is
 * refused, never merged and re-signed as trusted (fix3 S11).
 */
export function loadVerifiedComplianceMaps(workspace: string): ComplianceMapsFile {
  const path = complianceMapsPath(workspace);
  const pair = readComplianceMapsPair(path);
  if (pair.body === null) return defaultComplianceMapsFile();
  const verdict = verifyComplianceMapsBytes(workspace, path, pair.body.bytes, pair.sidecar?.bytes ?? null);
  if (!verdict.valid) throw new ComplianceMapsUntrustedError(path, verdict.reason);
  return complianceMapsSchema.parse(YAML.parse(pair.body.bytes.toString("utf8")) as unknown);
}
export function verifyComplianceMapsSignature(workspace: string, explicitPath?: string): ReturnType<typeof verifyComplianceMapsBytes> {
  const path = explicitPath ? resolve(workspace, explicitPath) : complianceMapsPath(workspace);
  try { const pair = readComplianceMapsPair(path); return verifyComplianceMapsBytes(workspace, path, pair.body?.bytes ?? null, pair.sidecar?.bytes ?? null); }
  catch { return { valid: false, signatureExists: pathExists(`${path}.sig`), reason: "invalid compliance maps signature", path, sigPath: `${path}.sig` }; }
}

export { ComplianceMapsPublicationError } from "./complianceMapPublication.js";

const STATUS_BY_RESULT: Readonly<Record<ResultState, ComplianceCategoryStatus>> = {
  pass: "SATISFIED", fail: "MISSING", not_evaluated: "NOT_EVALUATED"
};
const LIST_CAP = 24;
/** Said wherever a person looks for a pass: complianceContext hands every evaluation `plan: null`, so none can come (S-19). */
export const NO_PASS_YET = "No category can pass in this version of AMC: this report does not read which controls apply to you";

function envelopeOf(producer: string, result: ControlResult): ClaimEnvelope {
  return { claimKind: result.claimKind, statusDimensions: result.dimensions,
    provenance: { producer, method: "runtime_observation", evidenceRefs: result.admitted.map((row) => row.ref.id) },
    eligibleLevel: null, reasons: result.claimReasons };
}

/**
 * A category from its requirements' control results (P1-11): fail when any requirement fails, pass only when every one
 * passes, the weakest claim kind and the worst evidence (envelopeForAggregate). `status` is derived from the result for
 * one more minor release and is never PARTIAL.
 */
function evaluateMapping(mapping: ComplianceMapping, evaluations: RequirementEvaluation[], now: number): ComplianceCategoryResult {
  const producer = `compliance:${mapping.framework}:${mapping.id}`;
  const claim = envelopeForAggregate(producer, evaluations.map((row) => envelopeOf(producer, row.result)), now);
  const dimensions = claim.statusDimensions;
  const reasons = [...new Set(evaluations.flatMap((row) => [...row.notes, ...row.result.reasons]))];
  const needed = evaluations
    .filter((row) => row.result.dimensions.result === "fail" || row.result.dimensions.evidence !== "sufficient"
      || (row.result.claimKind !== "observed" && row.result.claimKind !== "independently_reviewed"))
    .map((row) => row.needed);
  if (dimensions.applicability.state !== "applicable") needed.push(NO_PASS_YET);
  return {
    id: mapping.id,
    framework: mapping.framework,
    category: mapping.category,
    description: mapping.description,
    status: STATUS_BY_RESULT[dimensions.result],
    result: dimensions.result,
    evidence: dimensions.evidence,
    dimensions,
    claimKind: claim.claimKind,
    claimLabel: claimFields(claim).claimLabel,
    claimReasons: claim.reasons,
    notEvaluatedReasons: dimensions.result === "not_evaluated" ? reasons : [],
    reasons,
    evidenceRefs: evaluations.flatMap((row) => row.refs).slice(0, LIST_CAP),
    admitted: evaluations.flatMap((row) => row.result.admitted).slice(0, LIST_CAP),
    rejected: evaluations.flatMap((row) => row.result.rejected).slice(0, LIST_CAP),
    neededToSatisfy: [...new Set(needed)]
  };
}

/** A category that was not evaluated for a reason outside its evidence: the claim, the message and what would fix it. */
function unevaluatedMapping(mapping: ComplianceMapping, claim: ClaimEnvelope, message: string, needed: string): ComplianceCategoryResult {
  return {
    id: mapping.id,
    framework: mapping.framework,
    category: mapping.category,
    description: mapping.description,
    status: "NOT_EVALUATED",
    result: "not_evaluated",
    evidence: claim.statusDimensions.evidence,
    dimensions: claim.statusDimensions,
    claimKind: claim.claimKind,
    claimLabel: claimFields(claim).claimLabel,
    claimReasons: claim.reasons,
    notEvaluatedReasons: [message],
    reasons: [message],
    evidenceRefs: [],
    admitted: [],
    rejected: [],
    neededToSatisfy: [needed]
  };
}

/** Unsigned or tampered maps decide nothing: every category is not evaluated on untrusted evidence. */
function untrustedMapping(mapping: ComplianceMapping, reason: string | null, now: number): ComplianceCategoryResult {
  const message = `Compliance maps signature invalid (${reason ?? "unknown"}); categories are not evaluated against untrusted maps.`;
  const claim = envelopeForUnverifiedResult({ producer: `compliance:${mapping.framework}:${mapping.id}`, recordCount: 0,
    regulated: true, signatureValid: false, now });
  return unevaluatedMapping(mapping, claim, message, "Run `amc compliance init` (or re-sign the maps), then `amc compliance verify`");
}

/** A descoped category (ISO/IEC 42005): no evidence is read for it and coverage leaves it out (P1-45). */
function descopedMapping(mapping: ComplianceMapping, reason: string, now: number): ComplianceCategoryResult {
  const claim = envelopeForUnverifiedResult({ producer: `compliance:${mapping.framework}:${mapping.id}`, recordCount: 0,
    regulated: true, applicability: { state: "unresolved", reason }, now });
  return { ...unevaluatedMapping(mapping, claim, reason, "A licensed copy of the standard and a named expert's review (D-08)"), descoped: reason };
}

function monitorKeysOf(workspace: string): string[] | null {
  try {
    return getPublicKeyHistory(workspace, "monitor");
  } catch {
    return null;
  }
}

export function generateComplianceReport(params: {
  workspace: string;
  trust?: import("../trust/trustContext.js").TrustContext;
  agentId?: string;
  window: string;
  windowEndTs?: number;
  framework: ComplianceFramework;
  /** Keep only mappings whose stations include this one; the kept categories are evaluated exactly as without it. */
  station?: Station;
  mapsPath?: string;
}): ComplianceReportJson {
  const workspace = params.workspace;
  const agentId = resolveAgentId(workspace, params.agentId);
  const now = Date.now();
  const windowMs = parseWindowToMs(params.window);
  const windowEndTs = params.windowEndTs ?? now;
  if (!Number.isSafeInteger(windowEndTs) || windowEndTs < 1 || windowEndTs > now) throw new Error("Invalid evidence window end.");
  const windowStartTs = windowEndTs - windowMs;
  const path = params.mapsPath ? resolve(workspace, params.mapsPath) : complianceMapsPath(workspace);
  const body = pathExists(path) ? readFileSync(path) : null;
  if (body === null && params.mapsPath) throw new Error(`Compliance maps not found: ${path}`);
  const maps = body === null ? defaultComplianceMapsFile() : complianceMapsSchema.parse(YAML.parse(body.toString("utf8")) as unknown);
  let sidecar: Buffer | null = null, invalidSidecar = false;
  try { if (pathExists(`${path}.sig`)) sidecar = readFileSync(`${path}.sig`); } catch { invalidSidecar = true; }
  const verify = invalidSidecar ? { valid: false, reason: "invalid compliance maps signature" } : verifyComplianceMapsBytes(workspace, path, body, sidecar);
  const { station } = params;
  const mappings = maps.complianceMaps.mappings.filter((row) => row.framework === params.framework
    && (station === undefined || stationsForMapping(row).includes(station)));
  const ledger = openLedger(workspace);
  try {
    // One read of the whole chain: the rows a category counts are the rows whose chain was verified here.
    const chain = ledger.getAllEvents();
    const monitorKeys = monitorKeysOf(workspace);
    const reader = readerTrustFor(workspace);
    const workspaceId = workspaceIdFromDirectory(workspace);
    // A diagnostic run's policy finding names no agent itself; the signed rows it was read from do. The validation package
    // and the GRC export attribute it by this same rule, so a violation they count is one this report shows (S-19).
    const ofSubject = (event: EvidenceEvent) => subjectRole(event, agentId, "workspace") !== "none" ? event
      : attributedValidationFinding(event, agentId, workspaceId, monitorKeys ?? [], ledger);
    const source: ComplianceEvidenceSource = {
      workspaceId,
      agentId,
      // Events that could matter to this subject at any scope; the evidence contracts decide how each counts.
      rows: chain.filter((event) => event.ts >= windowStartTs && event.ts <= windowEndTs).flatMap((event) => ofSubject(event) ?? []),
      chainError: monitorKeys === null ? "this workspace has no monitor key to verify its ledger" : ledgerChainError(chain, monitorKeys, { workspace, ledger, trust: params.trust }),
      monitorKeys: monitorKeys ?? [],
      reader,
      assurance: verifiedAssuranceByPack({ workspace, agentId, windowStartTs, windowEndTs })
    };
    const ctx = complianceContext({ workspaceId: source.workspaceId, agentId, windowStartTs, windowEndTs,
      producers: loadCatalog().producers });

    const categories = mappings.map((mapping) => {
      const descoped = descopedReason(mapping);
      if (descoped !== null) return descopedMapping(mapping, descoped, now);
      return verify.valid
        ? evaluateMapping(mapping, mapping.evidenceRequirements.map((requirement, index) =>
          evaluateMappingRequirement(mapping, requirement, index, source, ctx)), now)
        : untrustedMapping(mapping, verify.reason, now);
    });

    const trustCounts = {
      observed: 0,
      attested: 0,
      selfReported: 0
    };
    // Synthetic rows count for nothing, not even as SELF_REPORTED (P0-18); the workspace's own keys never attest, and an
    // attested event counts once, inside the window of its own time. A chain that does not verify vouches for no tier.
    // A diagnostic run's own audit rows are AMC bookkeeping, left out exactly as the diagnostic leaves them out.
    const subjectRows = source.rows.map(row => evidenceForSessionVerification(workspace, row))
      .filter((row) => subjectRole(row, agentId, "agent") === "positive" && evidenceProducer(row) !== "synthetic"
      && !excludeFromLiveTraffic(row, eventMeta(row)) && !isDiagnosticGeneratedAudit(row.event_type, eventMeta(row)));
    const tiers = new Map(subjectRows.map((row) => [row, source.chainError ? "SELF_REPORTED" : effectiveTrustTier(row, reader)]));
    for (const event of countAttestedOnce(subjectRows, (row) => tiers.get(row), { startTs: windowStartTs, endTs: windowEndTs })) {
      const tier = tiers.get(event);
      if (tier === "OBSERVED" || tier === "OBSERVED_HARDENED") trustCounts.observed += 1;
      else if (tier === "ATTESTED") trustCounts.attested += 1;
      else trustCounts.selfReported += 1;
    }
    const total = Math.max(1, trustCounts.observed + trustCounts.attested + trustCounts.selfReported);
    const trustTierCoverage = {
      observed: Number((trustCounts.observed / total).toFixed(4)),
      attested: Number((trustCounts.attested / total).toFixed(4)),
      selfReported: Number((trustCounts.selfReported / total).toFixed(4))
    };

    return {
      reportId: randomUUID(),
      ts: now,
      workspace,
      framework: params.framework,
      ...(station === undefined ? {} : { station }),
      agentId,
      windowStartTs,
      windowEndTs,
      configTrusted: verify.valid,
      configReason: verify.valid ? null : verify.reason,
      trustTierCoverage,
      coverage: coverageScore(categories.filter((row) => row.descoped === undefined)),
      categories,
      familyReview: familyReview(params.framework),
      nonClaims: [
        "This report provides evidence-backed signals only; it is not legal advice.",
        "Controls without control-bound AMC runtime evidence in the window are NOT_EVALUATED; absence of evidence is never a pass.",
        `${NO_PASS_YET}. Complete evidence is still shown as not evaluated, and a failure is still shown as a failure.`,
        "Ledger evidence is verified against this workspace's own monitor key: a local audit trail, not a portable verdict.",
        "Owner attestations must be explicitly signed and are not inferred automatically."
      ]
    };
  } finally {
    ledger.close();
  }
}
