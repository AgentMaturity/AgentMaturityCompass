import { excludeFromLiveTraffic } from "../budgets/measuredUsage.js";
import { budgetMeta } from "../budgets/nativeBudgetUsage.js";
import { readerTrustFor } from "../claims/evidenceProvenance.js";
import { agentActivity, name } from "./recordWords.js";
import { strengthOf, type RecordStrength } from "./recordStrength.js";
import type { EvidenceEvent } from "../types.js";

export interface Mark {
  ts: number;
  agentId: string;
  session: string;
  kind: string;
  by: "AMC" | "program";
  action?: boolean;
  change?: boolean;
  asked?: boolean;
  refused?: boolean;
  strength: RecordStrength;
  controlOnly?: boolean;
  unknownEnd?: string;
}

/** Hooks write one ledger session per receipt. Join registrations to outcomes using the program's session. */
export function watchedRunId(meta: Record<string, unknown>, fallback?: string): string | undefined {
  const registration = meta.registration && typeof meta.registration === "object" ? meta.registration as Record<string, unknown> : undefined;
  const id = meta.sessionSha256 ?? registration?.sessionSha256 ?? registration?.piSessionSha256 ?? registration?.dshSessionSha256;
  if (typeof id === "string" && id) return id;
  return registration ? fallback : undefined;
}

/** Each record belongs to its own time window, even if the question and answer straddle midnight. */
export function workMarks(rows: readonly EvidenceEvent[], runs: ReadonlyMap<string, { agentId: string; trial: boolean; provider?: string }>, workspace?: string): Mark[] {
  const reader = readerTrustFor(workspace);
  const marks: Mark[] = [];
  const providers = new Map<string, string>();
  const changes = new Set<string>();
  const simulations = new Set<string>();
  const decisions = new Set<string>();
  for (const row of rows) {
    const run = runs.get(row.session_id);
    if (run?.trial) continue;
    const meta = budgetMeta(row);
    const activity = agentActivity(row.event_type, meta);
    if (!activity || excludeFromLiveTraffic(row, meta)) continue;
    if (run && row.event_type === "request/header") providers.set(row.session_id, name(meta.providerId) ?? "");
    const kind = row.event_type;
    const agentId = run?.agentId ?? meta.agentId;
    if (typeof agentId !== "string" || !agentId || ["system", "workspace", "unknown", "any"].includes(agentId)) continue;
    const strength = strengthOf(row, reader, providers.get(row.session_id) ?? run?.provider ?? null);
    const mark: Mark = { kind: kind === "audit" ? activity : kind, strength, ts: row.ts, agentId, session: row.session_id, by: run ? "AMC" : "program" };
    if (run) {
      const step = kind === "audit" && meta.ownerStep && typeof meta.ownerStep === "object"
        ? meta.ownerStep as Record<string, unknown> : meta;
      const key = (id: unknown) => JSON.stringify([row.session_id, step.turn, step.step, id]);
      if (kind === "approval/request") {
        mark.asked = true;
        if (meta.actionClass && meta.actionClass !== "READ_ONLY") changes.add(key(meta.toolCallId));
      }
      if (kind === "audit" && meta.auditType === "TOOL_CALL_ALLOWED" && meta.parentToken === null) {
        if (meta.effectiveMode === "SIMULATE") simulations.add(key(meta.callId));
        else if (meta.actionClass && meta.actionClass !== "READ_ONLY") changes.add(key(meta.callId));
      }
      if (kind === "tool/call") mark.action = true;
      if (kind === "tool/result") {
        mark.refused = meta.denied === true || meta.outcome === "DENIED";
        if (meta.outcome === "TOOL_OUTCOME_UNKNOWN") mark.unknownEnd = JSON.stringify([row.session_id, meta.toolCallId]);
        mark.change = meta.outcome === "OK" && changes.has(key(meta.toolCallId)) && !simulations.has(key(meta.toolCallId));
      }
    } else {
      // Hook receipts can be separate ledger sessions for one watched run.
      const watched = watchedRunId(meta, row.session_id);
      mark.session = watched ?? (typeof meta.run_id === "string" ? meta.run_id : row.session_id);
      const call = JSON.stringify([agentId, meta.provider, meta.actionId ?? [mark.session, meta.toolUseId ?? row.id]]);
      if (kind === "audit" && (meta.controlSchemaVersion !== undefined || meta.approvalControlSchemaVersion !== undefined)) {
        // A control decision may have only an action id. Its ledger receipt is not a separate watched run.
        mark.controlOnly = !watched;
        mark.asked = meta.decision === "ask";
        mark.refused = meta.decision === "deny";
        mark.action = !decisions.has(call);
        decisions.add(call);
      } else if ((kind === "tool_result" || kind === "audit") && (meta.postExecutionSchemaVersion || meta.codexObservationSchemaVersion)) {
        mark.action = !decisions.has(call);
        decisions.add(call);
      } else if (kind === "llm_response") mark.refused = meta.refusal === true;
    }
    marks.push(mark);
  }
  return marks.sort((a, b) => a.ts - b.ts);
}
