import { complianceContext, evaluateMappingRequirement, type ComplianceEvidenceSource } from "../catalog/evidence/mappingAdapter.js";
import { loadCatalog } from "../catalog/loader.js";
import type { ProducerRecord } from "../catalog/types.js";
import type { ReaderTrust } from "../claims/evidenceProvenance.js";
import { builtInComplianceMappings } from "./builtInMappings.js";
import type { ValidationCollection, ValidationControlSpec, ValidationObservation } from "./validationControlEvidence.js";

export interface ValidationMappingContext {
  workspaceId: string;
  since: number;
  now: number;
  monitorKeys: string[];
  reader: () => ReaderTrust;
}
let producers: readonly ProducerRecord[] | undefined;

export function validationMappings(...ids: string[]) {
  return ids.map(id => {
    const mapping = builtInComplianceMappings.find(candidate => candidate.id === id);
    if (!mapping) throw new Error(`Unknown validation cross-reference: ${id}`);
    return mapping;
  });
}

export function mappedValidationObservations(evidence: ValidationCollection, spec: ValidationControlSpec, agentId: string) {
  const { mappingContext: scope } = evidence;
  if (!scope) return [];
  const observations = new Map<string, ValidationObservation>();
  for (const observation of evidence.verified) {
    const { event, reference } = observation;
    if (event && reference.kind === "ledger-event" && event.id === reference.id && event.event_hash === reference.digestSha256) {
      observations.set(event.id, observation);
    }
  }
  if (observations.size === 0) return [];
  const source: ComplianceEvidenceSource = {
    workspaceId: scope.workspaceId, agentId,
    rows: [...observations.values()].map(row => row.event!),
    chainError: null, monitorKeys: scope.monitorKeys, reader: scope.reader,
    assurance: { packs: new Map(), runs: new Map(), unverifiable: [] }
  };
  const ctx = complianceContext({ workspaceId: scope.workspaceId, agentId, windowStartTs: scope.since,
    windowEndTs: scope.now, producers: producers ??= loadCatalog().producers });
  return [spec.mapping, ...(spec.relatedMappings ?? [])].flatMap(mapping =>
    mapping.evidenceRequirements.flatMap((requirement, index) => {
      const result = evaluateMappingRequirement(mapping, requirement, index, source, ctx);
      const violation = requirement.type === "requires_no_audit";
      if (!violation && result.result.dimensions.evidence !== "sufficient") return [];
      return result.refs.map(({ eventId }) => ({
        ...observations.get(eventId)!.reference, outcome: violation ? "violation" as const : "support" as const
      }));
    }));
}
