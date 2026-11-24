import { z } from "zod";
import { eventMeta, evidenceProducer } from "../claims/evidenceProvenance.js";
import type { EvidenceEvent } from "../types.js";
import { isBoundToControl, subjectRole } from "./evidenceBinding.js";
import type { ComplianceMapping } from "./mappingSchema.js";

export interface ValidationInput {
  workspace: string;
  agentId: string;
  since: number;
  now: number;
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
  references: z.array(validationReference),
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
}

function eligible(row: ValidationObservation, mapping: ComplianceMapping, agentId: string): boolean {
  if (row.reference.outcome === "context") return false;
  const event = row.event;
  if (!event) return row.reference.kind !== "ledger-event";
  if (typeof eventMeta(event).tenantId === "string" && eventMeta(event).tenantId !== "") return false;
  const role = subjectRole(event, agentId, mapping.binding?.scope ?? "agent");
  if (role === "none" || (role === "violation-only" && row.reference.outcome !== "violation")) return false;
  return evidenceProducer(event) === "amc-runtime" && mapping.evidenceRequirements.some(requirement =>
    requirement.type === "requires_evidence_event" && requirement.eventTypes.includes(event.event_type)
    && isBoundToControl(event, mapping, requirement));
}

function evidenceState(references: readonly ValidationReference[], unmet: readonly string[], decision: ApplicabilityDecision | null) {
  if (references.some(ref => ref.outcome === "violation")) return "failed";
  if (decision !== null) return "not applicable";
  if (references.length === 0) return "not evidenced";
  return unmet.length > 0 ? "partially evidenced" : "evidenced";
}

export function evaluateValidationControl(
  spec: ValidationControlSpec, agentId: string, evidence: ValidationCollection, decision?: ApplicabilityDecision
): ValidationControlEvidence {
  const kinds = new Set(spec.requirements.flatMap(requirement => requirement.kinds ?? []));
  const eligibleRefs = evidence.verified
    .filter(row => kinds.has(row.reference.kind) && eligible(row, spec.mapping, agentId))
    .map(row => row.reference);
  const references = [...new Map(eligibleRefs.map(ref => [JSON.stringify([ref.kind, ref.id, ref.digestSha256, ref.outcome]), ref])).values()];
  const unmet = spec.requirements.flatMap(requirement => {
    const distinct = new Set(references.filter(ref => ref.outcome === "support" && requirement.kinds?.includes(ref.kind)).map(ref => ref.id));
    if (distinct.size >= (requirement.minDistinct ?? 1)) return [];
    return [requirement.provider ? `${requirement.label} — to be supplied by the provider` : requirement.label];
  });
  const applicability = decision?.controlId === spec.mapping.id ? applicabilityDecision.parse(decision) : null;
  const state = evidenceState(references, unmet, applicability);
  return {
    controlId: spec.mapping.id, title: `${spec.mapping.category}. ${spec.mapping.description}`, section: spec.section,
    wordingToCheck: spec.wordingToCheck === true, state, references,
    unverifiable: evidence.unverifiable.filter(item => kinds.has(item.kind)),
    unmet: state === "not applicable" ? [] : unmet,
    applicability
  };
}
