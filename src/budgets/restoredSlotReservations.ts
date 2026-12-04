import type { EvidenceEvent } from "../types.js";
import { canonicalize } from "../utils/json.js";
import type { TrialRunInput } from "../experiments/trialExecutor.js";
import {
  budgetMeta,
  budgetSessionAgent,
  NATIVE_BUDGET_RESERVATION,
} from "./nativeBudgetUsage.js";
import { nativeUsdUnits } from "./nativeUsdAmount.js";

export interface ResumeBudgetSlot {
  stamp: TrialRunInput["stamp"];
  side: "baseline" | "candidate";
  claimed: boolean;
  completed: boolean;
}

/** Restore from previously verified ledger events under the signed experiment lock. */
export function readSlotReservations(
  rows: EvidenceEvent[],
  slots: ResumeBudgetSlot[],
  envelopeId: string,
  agentId: string,
  bounds: ReadonlyMap<string, { amount: bigint; expiresAt: number }>,
  startedTs: number
) {
  const grouped = new Map(
    slots.map((slot) => {
      const { trialId, caseId } = slot.stamp.caseExecution;
      const key = trialId + ":" + caseId;
      const headers: { id: string; sessionId: string; amount: bigint }[] = [];
      return [key, { ...slot, key, headers }] as const;
    })
  );
  const headers = new Map(
    rows
      .filter((r) => r.event_type === "request/header")
      .map((row) => [row.id, row])
  );
  const seen = new Set<string>();
  const invalid = () =>
    new Error(
      "Native experiment reservation or request identity cannot be reconciled."
    );
  for (const row of rows) {
    const meta = budgetMeta(row);
    if (meta.experimentEnvelopeId !== envelopeId) continue;
    const slot = grouped.get(String(meta.experimentSlot));
    const header = headers.get(String(meta.headerEventId));
    const reserved =
      typeof meta.reservedCostUsd === "number"
        ? nativeUsdUnits(meta.reservedCostUsd)
        : null;
    const bound = bounds.get(String(meta.usdBoundDigest));
    const admittedAt = meta.experimentAdmittedAtMs;
    if (
      !slot?.claimed ||
      meta.experimentStage !== slot.side ||
      meta.agentId !== agentId ||
      !header ||
      meta.trustTier !== "OBSERVED" ||
      row.event_type !== "audit" ||
      meta.auditType !== NATIVE_BUDGET_RESERVATION ||
      meta.kind !== "llm" ||
      meta.nativeSessionId !== header.session_id ||
      meta.reservationKey !== "llm:" + header.session_id + ":" + header.id ||
      seen.has(header.id) ||
      reserved === null ||
      !bound ||
      bound.amount !== reserved ||
      typeof admittedAt !== "number" ||
      !Number.isSafeInteger(admittedAt) ||
      admittedAt < startedTs ||
      admittedAt > row.ts ||
      admittedAt >= bound.expiresAt ||
      budgetSessionAgent(rows, header.session_id) !== agentId ||
      canonicalize(budgetMeta(header).caseExecution ?? null) !==
        canonicalize(slot.stamp.caseExecution)
    )
      throw invalid();
    seen.add(header.id);
    slot.headers.push({
      id: header.id,
      sessionId: header.session_id,
      amount: reserved,
    });
  }
  for (const [id, header] of headers) {
    const ref = budgetMeta(header).caseExecution as
      | Partial<TrialRunInput["stamp"]["caseExecution"]>
      | undefined;
    if (ref && grouped.has(ref.trialId + ":" + ref.caseId) && !seen.has(id))
      throw invalid();
  }
  return [...grouped.values()].filter((slot) => slot.claimed);
}
