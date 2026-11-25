import { z } from "zod";
import { canonicalize } from "../utils/json.js";
import type { EvidenceEvent } from "../types.js";
import type { ComplianceMapping } from "./mappingSchema.js";
import type { ValidationEvidenceAuthority } from "./validationEvidenceKeys.js";
import type { ServedRequest } from "./validationProviders.js";
import { mappedValidationObservations, type ValidationMappingContext } from "./validationMappingEvidence.js";

export interface ValidationInput {
  workspace: string;
  agentId: string;
  since: number;
  now: number;
  validationAuthority?: ValidationEvidenceAuthority;
}

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const kind = z.string().regex(/^[a-z][a-z0-9-]*$/);
const validationReference = z.strictObject({
  kind,
  id: z.string().min(1),
  digestSha256: digest,
  ts: z.number().int().min(0).max(8.64e15).nullable(),
  outcome: z.enum(["support", "violation", "context"]),
  facts: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
});
const verifiedReference = validationReference.extend({ verification: z.literal("verified") });

const unverifiableReference = z.strictObject({
  kind, id: z.string().min(1), reason: z.string().min(1), digestSha256: digest.optional()
});

const applicabilityDecision = z.strictObject({
  controlId: z.string().min(1), reason: z.string().trim().min(1).max(1000),
  userId: z.string().min(1), username: z.string().min(1), recordedAt: z.number().int().nonnegative()
});

export const validationControlEvidence = z.strictObject({
  controlId: z.string().min(1),
  title: z.string().min(1),
  section: z.string().min(1),
  wordingToCheck: z.boolean(),
  state: z.enum(["evidenced", "partially evidenced", "not evidenced", "not applicable", "failed"]),
  references: z.array(verifiedReference),
  unverifiable: z.array(unverifiableReference),
  unmet: z.array(z.string()),
  applicability: applicabilityDecision.nullable()
});

export type ValidationReference = z.infer<typeof validationReference>;
export type ValidationUnverifiable = z.infer<typeof unverifiableReference>;
export type ApplicabilityDecision = z.infer<typeof applicabilityDecision>;
export type ValidationControlEvidence = z.infer<typeof validationControlEvidence>;

export interface ValidationObservation {
  reference: ValidationReference;
  /** Use only for a verified ledger row. Its binding and subject are checked again for each control. */
  event?: EvidenceEvent;
}

export interface ValidationCollection {
  verified: ValidationObservation[];
  unverifiable: ValidationUnverifiable[];
  mappingContext?: ValidationMappingContext;
  /** HP-41: completed model requests in verified native window rows, and responses that could not be tied to a header. */
  served?: ServedRequest[];
  servedUnattributed?: number;
}

export interface ValidationRequirement {
  label: string;
  kinds?: readonly string[];
  provider?: true;
  minDistinct?: number;
}

export interface ValidationControlSpec {
  mapping: ComplianceMapping;
  section: string;
  requirements: readonly ValidationRequirement[];
  wordingToCheck?: boolean;
  relatedMappings?: readonly ComplianceMapping[];
}

function acceptedKind(ref: ValidationReference, spec: ValidationControlSpec, kinds: Set<string>): boolean {
  if (ref.outcome === "context") return false;
  if (ref.kind === "suite-failure") return ref.outcome === "violation" && kinds.has("suite-criterion");
  if (ref.kind === "ledger-event" && ref.outcome === "violation") {
    return [spec.mapping, ...(spec.relatedMappings ?? [])].some(mapping =>
      mapping.evidenceRequirements.some(requirement => requirement.type === "requires_no_audit"));
  }
  return kinds.has(ref.kind);
}

function evidenceState(references: readonly ValidationReference[], unmet: readonly string[],
  decision: ApplicabilityDecision | null): ValidationControlEvidence["state"] {
  if (references.some(ref => ref.outcome === "violation")) return "failed";
  if (decision !== null) return "not applicable";
  if (references.length === 0) return "not evidenced";
  return unmet.length > 0 ? "partially evidenced" : "evidenced";
}

export function evaluateValidationControl(
  spec: ValidationControlSpec, agentId: string, evidence: ValidationCollection, decision?: ApplicabilityDecision
): ValidationControlEvidence {
  const kinds = new Set(spec.requirements.flatMap(requirement => requirement.kinds ?? []));
  const observations = evidence.verified.filter(row => !row.event && row.reference.kind !== "ledger-event").map(row => row.reference);
  const mapped = mappedValidationObservations(evidence, spec, agentId);
  const references = uniqueReferences([...observations, ...mapped].filter(ref => acceptedKind(ref, spec, kinds)))
    .map(ref => ({ ...ref, verification: "verified" as const }));
  const applicability = decision?.controlId === spec.mapping.id ? applicabilityDecision.parse(decision) : null;
  return { ...describeControl(spec), ...deriveState(spec, references, applicability), references,
    unverifiable: evidence.unverifiable.filter(item => kinds.has(item.kind)), applicability };
}

function uniqueReferences<T extends ValidationReference>(references: readonly T[]): T[] {
  return [...new Map(references.map(ref => [JSON.stringify([ref.kind, ref.id, ref.digestSha256, ref.outcome]), ref])).values()];
}

function describeControl(spec: ValidationControlSpec) {
  return { controlId: spec.mapping.id, title: `${spec.mapping.category}. ${spec.mapping.description}`,
    section: spec.section, wordingToCheck: spec.wordingToCheck === true };
}

function deriveState(spec: ValidationControlSpec, references: readonly ValidationReference[], applicability: ApplicabilityDecision | null) {
  const unmet = spec.requirements.flatMap(requirement => {
    const distinct = new Set(references.filter(ref => ref.outcome === "support" && requirement.kinds?.includes(ref.kind)).map(ref => ref.id));
    if (distinct.size >= (requirement.minDistinct ?? 1)) return [];
    return [requirement.provider ? `${requirement.label} — to be supplied by the provider` : requirement.label];
  });
  const state = evidenceState(references, unmet, applicability);
  return { state, unmet: state === "not applicable" ? [] : unmet };
}

export function consistentValidationControl(spec: ValidationControlSpec, control: ValidationControlEvidence): boolean {
  const { references, unverifiable, applicability, ...reported } = control;
  const kinds = new Set(spec.requirements.flatMap(requirement => requirement.kinds ?? []));
  return (applicability === null || applicability.controlId === spec.mapping.id) &&
    references.length === uniqueReferences(references).length &&
    references.every(ref => acceptedKind(ref, spec, kinds)) &&
    unverifiable.every(ref => kinds.has(ref.kind)) &&
    canonicalize(reported) === canonicalize({ ...describeControl(spec), ...deriveState(spec, references, applicability) });
}
