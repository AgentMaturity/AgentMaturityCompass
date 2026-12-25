import type { OrgSseHub } from "../org/orgSse.js";

export type AssuranceSseEventType =
  | "ASSURANCE_RUN_UPDATED"
  | "ASSURANCE_CERT_UPDATED"
  | "ASSURANCE_THRESHOLD_BREACH";

export function emitAssuranceSse(params: {
  hub: Pick<OrgSseHub, "emit">;
  type: AssuranceSseEventType;
  nodeIds?: string[];
}): void {
  params.hub.emit({
    type: params.type,
    nodeIds: params.nodeIds ?? [],
    ts: Date.now(),
    version: 1
  });
}

/** A missing measurement may block readiness but cannot establish a threshold breach. */
export function emitMeasuredAssuranceBreach(hub: Pick<OrgSseHub, "emit">, score: {
  readonly status: string; readonly riskAssuranceScore?: number | null;
}): void {
  if (score.status !== "FAIL" || !Number.isFinite(score.riskAssuranceScore)) return;
  emitAssuranceSse({ hub, type: "ASSURANCE_THRESHOLD_BREACH" });
}
