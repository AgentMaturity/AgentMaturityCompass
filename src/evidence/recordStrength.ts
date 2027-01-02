import { TASK_QUEUE_BINARY } from "../ledger/ledgerSessionTransactions.js";
import { effectiveTrustTier, eventMeta, evidenceProducer, type ReaderTrust } from "../claims/evidenceProvenance.js";

export type RecordStrength = "made" | "said" | "seen" | "told" | "checked";

export const decisionTypes: ReadonlySet<string> = new Set([
  "APPROVAL_DECISION_RECORDED", "CONSOLE_APPROVAL_DECIDED", "APPROVAL_DECIDED"
]);

/** The approvals engine takes its answer from a person. A standing rule, a withdrawn question and an expired one have no person. */
export function personAnswered(meta: Readonly<Record<string, unknown>>): boolean {
  return meta.answeredBy === "approvals-engine" && (meta.answer === "allow" || meta.answer === "deny");
}

/** Rows that repeat what another program sent. Their stored tier says only that AMC saw the report arrive. */
function reported(meta: Readonly<Record<string, unknown>>): boolean {
  return meta.sourceProtocol !== undefined || meta.auditType === "NO_CODE_EXECUTION_INGESTED" || meta.auditType === "NO_CODE_ACTION_CAPTURED";
}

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
  if (meta.source === TASK_QUEUE_BINARY) return "seen";
  if (producer !== "amc-runtime" || reported(meta) || meta.contentTier === "SELF_REPORTED") return "told";
  const type = row.event_type === "audit" ? meta.auditType : row.event_type;
  if (typeof type === "string" && (decisionTypes.has(type) || (type === "approval/answer" && personAnswered(meta))
    || type === "user/message" || type === "user/attachment" || type === "REASONING_MEMORY_REVIEW" || type === "A4_STATE"
    || (type === "ACTION_STATE" && meta.resolution === "operator"))) return "said";
  return tier === "SELF_REPORTED" && meta.trustTier !== undefined ? "told" : "seen";
}
