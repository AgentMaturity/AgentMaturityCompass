import { effectiveTrustTier, eventMeta, evidenceProducer, type ReaderTrust } from "../claims/evidenceProvenance.js";

export type RecordStrength = "made" | "said" | "seen" | "told" | "checked";

export const decisionTypes: ReadonlySet<string> = new Set([
  "APPROVAL_DECISION_RECORDED", "CONSOLE_APPROVAL_DECIDED", "APPROVAL_DECIDED"
]);

/** A display mark describes the source, independently of whether the seal still fits. */
export function strengthOf(
  row: Parameters<typeof effectiveTrustTier>[0],
  reader: () => ReaderTrust,
  provider: string | null
): RecordStrength {
  const tier = effectiveTrustTier(row, reader);
  if (tier === null || provider === "stub") return "made";
  if (tier === "ATTESTED") return "checked";
  const meta = eventMeta(row);
  const producer = evidenceProducer(row);
  if (producer === "manual") return "said";
  if (producer !== "amc-runtime" || meta.contentTier === "SELF_REPORTED") return "told";
  const type = row.event_type === "audit" ? meta.auditType : row.event_type;
  if (typeof type === "string" && (decisionTypes.has(type) || type === "approval/answer" || type === "user/message"
    || type === "user/attachment" || type === "REASONING_MEMORY_REVIEW" || type === "A4_STATE" || type === "INCIDENT_CREATED")) return "said";
  return tier === "SELF_REPORTED" && meta.trustTier !== undefined ? "told" : "seen";
}
