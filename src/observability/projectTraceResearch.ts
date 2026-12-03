import { setImmediate as yieldTurn } from "node:timers/promises";
import { z } from "zod";
import { onlineJobStatus } from "../eval/onlineProjectionEval.js";
import { openLedger } from "../ledger/ledger.js";
import { projectPrefix, readProjectedSpanRow, type ProjectedSpan } from "../watch/traceProjection.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import type { EvidenceEvent } from "../types.js";

const kinds = ["AGENT","LLM","CHAIN","TOOL","RETRIEVER","RERANKER","EMBEDDING","GUARDRAIL","EVALUATOR","PROMPT","DECISION","UNKNOWN"] as const;
const request = z.strictObject({
  job: z.enum(["triage","coverage","evaluator-health"]), projectId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  agentId: z.string().min(1).max(256), fromMs: z.number().int().nonnegative().safe(), untilMs: z.number().int().positive().safe(),
  maxReceipts: z.number().int().min(0).max(256), traffic: z.enum(["unclassified","synthetic_example"]),
  expectedKinds: z.array(z.enum(kinds)).max(12).optional(), onlineJobId: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).refine(q => q.untilMs > q.fromMs && q.untilMs - q.fromMs <= 7 * 86_400_000, "Window must be positive and at most seven days.");
export type TraceResearchRequest = z.input<typeof request>;
const citation = (s: ProjectedSpan) => ({projectId:s.projectId, agentId:s.agentId, leaseId:s.leaseId, eventId:s.eventId, eventHash:s.eventHash, traceId:s.traceId, spanId:s.spanId});

export async function runProjectTraceResearch(workspace: string, raw: TraceResearchRequest, options: {signal?: AbortSignal; sessionTokenFile?: string} = {}) {
  const q = request.parse(raw);
  const workspaceId = workspaceIdFromDirectory(workspace);
  const base = {tool:"amc.trace.research/v1", workspaceId, projectId:q.projectId, agentId:q.agentId, job:q.job,
    traffic:q.traffic, clock:"receipt", fromMs:q.fromMs, untilMs:q.untilMs, maxReceipts:q.maxReceipts, externalCostUsd:0, disposition:"read-only"};
  if (options.signal?.aborted) return {...base, state:"cancelled", examined:0, findings:[]};
  if (q.maxReceipts === 0) return {...base, state:"budget_exhausted", examined:0, findings:[]};
  if (q.job === "coverage" && !q.expectedKinds?.length) throw new Error("Coverage requires the expected span kinds.");
  let job: ReturnType<typeof onlineJobStatus> | undefined;
  if (q.job === "evaluator-health") {
    if (!q.onlineJobId || !options.sessionTokenFile) throw new Error("Evaluator health requires a tracked operator and a job revision.");
    try { job = onlineJobStatus(workspace, options.sessionTokenFile, q.onlineJobId); }
    catch { throw new Error("Evaluator job unavailable to this operator."); }
    if (job.spec.query.projectId !== q.projectId || job.spec.query.agentId !== q.agentId || job.spec.trafficClass !== q.traffic) {
      throw new Error("Evaluator job unavailable in this scope.");
    }
  }
  const ledger = openLedger(workspace, {readonly:true});
  try {
    const ids = ledger.db.prepare("SELECT id FROM evidence_events WHERE id GLOB ? AND ts >= ? AND ts < ? ORDER BY ts,rowid LIMIT ?")
      .all(projectPrefix(workspaceId,q)+"*",q.fromMs,q.untilMs,q.maxReceipts+1) as {id:string}[];
    if (ids.length > q.maxReceipts) return {...base, state:"budget_exhausted", examined:0, findings:[]};
    const read = ledger.db.prepare("SELECT rowid AS row_id, * FROM evidence_events WHERE id = ?");
    const rows: ProjectedSpan[] = [];
    let unavailable = 0, excluded = 0, examined = 0;
    for (const entry of ids) {
      await yieldTurn();
      if (options.signal?.aborted) return {...base, state:"cancelled", examined, findings:[]};
      const span = ledger.db.transaction(() => {
        const row = read.get(entry.id) as EvidenceEvent & {row_id:number} | undefined;
        return row ? readProjectedSpanRow(ledger,q,row) : null;
      })();
      examined++;
      if (!span) unavailable++;
      else if (span.trafficClass === q.traffic) rows.push(span);
      else excluded++;
    }
    const groups = new Map<string,ProjectedSpan[]>();
    const targets = q.job === "triage" ? rows.filter(s => s.status === "error") : rows;
    for (const s of targets) { const group = groups.get(s.kind) ?? []; group.push(s); groups.set(s.kind,group); }
    const observations = { ...base, examined, unavailable, excluded, retained:rows.length,
      state:unavailable ? "incomplete" : "complete" };
    if (job) {
      try {
        const current = onlineJobStatus(workspace, options.sessionTokenFile!, q.onlineJobId!);
        if (current.evaluatorDigest !== job.evaluatorDigest || current.populationDigest !== job.populationDigest) throw new Error();
      } catch { throw new Error("Evaluator job unavailable to this operator."); }
      const ids = new Set(rows.map(s => s.eventId));
      const results = job.outcomes.filter(outcome => ids.has(outcome.eventId));
      const scored = results.filter(r => r.disposition === "scored").length;
      const measured = new Set(results.map(r => r.eventId));
      return {...observations, findings:[{jobId:job.id, evaluatorDigest:job.evaluatorDigest, populationDigest:job.populationDigest,
        jobState:job.state, windowOutcomes:results.length, scored, otherOutcomes:results.length-scored,
        citations:rows.filter(s => measured.has(s.eventId)).slice(0,10).map(citation)}]};
    }
    if (q.job === "coverage") {
      return {...observations, findings:[...new Set(q.expectedKinds)].map(kind => {
        const spans = groups.get(kind) ?? [];
        return {kind, count:spans.length, state:spans.length ? "observed" : unavailable ? "unresolved" : "absent_in_window", citations:spans.slice(0,5).map(citation)};
      })};
    }
    return {...observations, findings:[...groups.entries()].sort((a,b) => b[1].length-a[1].length || a[0].localeCompare(b[0]))
      .map(([kind,spans]) => ({kind, errorObservations:spans.length, citations:spans.slice(0,5).map(citation)}))};
  } finally { ledger.close(); }
}
