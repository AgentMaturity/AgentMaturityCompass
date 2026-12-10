const dhrIdentityMapping = Object.freeze({
  packId: "digital-health-record",
  questionId: "HLT-DHR-1",
  controlId: "L0-IDN-01",
  status: "experimental",
  scope: "Covers only AMC's own lease and principal checks under an active compiled plan.",
  limits: "Does not cover EHR-side authentication or establish HIPAA compliance."
} as const);

export type DomainControlMapping = typeof dhrIdentityMapping;

export function domainControlMapping(packId: string, questionId: string): DomainControlMapping | undefined {
  return packId === dhrIdentityMapping.packId && questionId === dhrIdentityMapping.questionId ? dhrIdentityMapping : undefined;
}

export function domainControlMappingText(mapping: DomainControlMapping): string {
  return `${mapping.status} mapping: ${mapping.questionId} → ${mapping.controlId}. ${mapping.scope} ${mapping.limits}`;
}
