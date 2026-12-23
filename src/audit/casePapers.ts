import { join } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { agentExists, getAgentPaths } from "../fleet/paths.js";
import { agentConfigSchema, listAgents } from "../fleet/registry.js";
import { nodeAgentIds, verifiedOrgMembership } from "../org/orgStore.js";
import { captureOrgFiles, orgPairBytes } from "../org/preparedOrgPairs.js";
import { verifyRawConfigSignature } from "../config/configSignaturePair.js";
import {
  approvalConsumptionPaths,
  approvalRequestBindingDigest,
  inspectApprovalActivityInventory,
  listApprovalDecisions,
  loadApprovalRequestRecord,
  verifyArtifactBytes
} from "../approvals/approvalChainStore.js";
import { verifiedActionPolicy } from "../governor/actionPolicyStore.js";
import { readA4Store } from "../a4/a4Store.js";
import { loadA4State, storedSpecOf } from "../a4/a4Gates.js";
import { openLedger } from "../ledger/ledger.js";
import { recordWindow } from "../evidence/recordDetail.js";
import { checkRecord } from "../evidence/recordCheck.js";
import { opened, RecordReader } from "../evidence/recordList.js";
import { sessionActions } from "../evidence/sessionAudit.js";
import { eventMeta } from "../claims/evidenceProvenance.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { safeIdSchema } from "../utils/pathSafety.js";
import type { AuditPolicy } from "./auditPolicySchema.js";
import { BinderPrivateText, hashAuditId, scanBinderForPii } from "./binderRedaction.js";
import {
  kinds,
  paperSchema,
  type CaseActor,
  type CaseRow,
  type CaseSelection,
  type Paper,
  type PaperKind
} from "./caseSchema.js";
import type { BinderCollectResult } from "./binderCollector.js";
import type { BinderConformanceProjection } from "./binderConformanceRun.js";
import { AuditSelectionError } from "./auditSelection.js";

export class MissingSubject extends Error {
  constructor() {
    super("AMC cannot find that agent or group. Choose one from this workspace.");
  }
}

export function caseSubjects(workspace: string, s: CaseSelection): string[] {
  if (s.scopeType === "WORKSPACE") return [...new Set(["default", ...listAgents(workspace).map((row) => row.id)])];
  if (s.scopeType === "AGENT" && agentExists(workspace, s.scopeId)) return [s.scopeId];
  if (s.scopeType === "NODE") {
    const org = verifiedOrgMembership(workspace);
    if (org?.nodes.some((node) => node.id === s.scopeId)) return nodeAgentIds(org, s.scopeId);
  }
  throw new MissingSubject();
}

type Privacy = AuditPolicy["auditPolicy"]["privacy"];
function verifiedAgent(workspace: string, id: string, privacy: Privacy): CaseRow {
  const file = getAgentPaths(workspace, id).agentConfig;
  const snapshot = captureOrgFiles([file, file + ".sig"], workspace);
  const body = orgPairBytes(snapshot, file)!,
    sig = orgPairBytes(snapshot, file + ".sig")!;
  const stamp = z
    .object({ signature: z.string(), digestSha256: z.string(), envelope: z.never().optional() })
    .parse(JSON.parse(sig.toString()));
  const sha256 = sha256Hex(body);
  if (stamp.digestSha256 !== sha256 || !verifyRawConfigSignature(workspace, sha256, stamp.signature)) throw new Error();
  const config = agentConfigSchema.parse(YAML.parse(body.toString()));
  if (config.id !== id) throw new Error();
  const agentId = privacy.exportAgentIdsHashed ? hashAuditId(id, privacy.hashTruncBytes) : id;
  const name = privacy.allowFreeTextFields.includes("agent.name") ? config.agentName : "Name withheld";
  return {
    at: config.updatedTs,
    facts: { agentId, name, version: String(config.updatedTs) },
    refs: [{ id: "agent:" + agentId, sha256, strength: "said" }]
  };
}

export function casePapers(
  workspace: string,
  selection: CaseSelection,
  actor: CaseActor,
  collected: BinderCollectResult,
  start: number,
  through: number,
  privacy: Privacy
): Paper[] {
  const allows = (field: string) => privacy.allowFreeTextFields.includes(field);
  const { generatedTs: now, binderId } = collected.binder;
  const agents = caseSubjects(workspace, selection);
  const included = (kind: PaperKind) => !selection.omit.includes(kind);
  const rows = new Map<PaperKind, CaseRow[]>(kinds.map((kind) => [kind, []]));
  const add = (kind: PaperKind, row: CaseRow) => rows.get(kind)!.push(row);
  const gaps = new Set<string>();
  function missing(
    kind: PaperKind,
    reason: "no-record" | "unchecked" | "unreadable" | "withheld" | "outside-period",
    field?: string
  ) {
    const key = JSON.stringify([kind, reason, field]);
    if (gaps.has(key)) return;
    gaps.add(key);
    add("missing", { at: now, refs: [], facts: { kind, reason, ...(field ? { field } : {}) } });
  }
  if (!allows("preparedBy.name")) missing("missing", "withheld", "preparer name");
  for (const agentId of agents) {
    if (included("agent"))
      try {
        const row = verifiedAgent(workspace, agentId, privacy);
        if (!allows("agent.name")) missing("agent", "withheld", "agent name");
        if (row.at <= now) add("agent", row);
        else missing("agent", "unchecked");
      } catch {
        missing("agent", "unreadable");
      }
    if (!included("decisions")) continue;
    try {
      if (!inspectApprovalActivityInventory({ workspace, agentId }).valid) missing("decisions", "unchecked");
      for (const vote of listApprovalDecisions({ workspace, agentId, includeUncounted: true })) {
        if (vote.decisionTs < start || vote.decisionTs > through) continue;
        const requestId = safeIdSchema.parse(vote.approvalRequestId);
        const params = { workspace, agentId, approvalRequestId: requestId };
        const request = loadApprovalRequestRecord({ ...params, requireValidSignature: true });
        if (
          vote.authentication !== "authenticated" ||
          vote.requestDigestSha256 !== approvalRequestBindingDigest(request) ||
          request.agentId !== agentId ||
          request.createdTs > vote.decisionTs
        ) {
          missing("decisions", "unchecked", "vote or request");
          continue;
        }
        const id = safeIdSchema.parse(vote.approvalDecisionId);
        const file = join(approvalConsumptionPaths(params).decisions, id + ".json");
        const pair = captureOrgFiles([file, file + ".sig"], workspace);
        const body = orgPairBytes(pair, file)!;
        if (
          !verifyArtifactBytes(workspace, body, orgPairBytes(pair, file + ".sig")!).valid ||
          canonicalize(JSON.parse(body.toString())) !== canonicalize(vote)
        )
          throw new Error();
        const by = { id: vote.userId, name: allows("decisions.by.name") ? vote.username : "Name withheld" };
        if (!allows("decisions.by.name")) missing("decisions", "withheld", "reviewer name");
        const recorded = vote.reason && !["Approved", "Denied"].includes(vote.reason);
        const reason = recorded && allows("decisions.reason") ? vote.reason : undefined;
        if (!reason) missing("decisions", recorded ? "withheld" : "no-record", "reason");
        add("decisions", {
          at: vote.decisionTs,
          refs: [{ id, sha256: sha256Hex(body), strength: "said" }],
          facts: { requestId, by, decision: vote.decision, ...(reason ? { reason } : {}) }
        });
      }
    } catch {
      missing("decisions", "unreadable");
    }
  }
  if (included("rules")) {
    missing("rules", "unchecked", "rules at the time of each action");
    try {
      const verified = verifiedActionPolicy(workspace);
      if (!verified) throw new Error();
      for (const rule of verified.policy.actions)
        add("rules", {
          at: now,
          facts: {
            ruleId: rule.actionClass,
            actionClass: rule.actionClass,
            effect: rule.allowExecute ? "Conditional" : "No execution",
            ...(rule.requireExecTicket ? { limit: "Execution ticket required" } : {})
          },
          refs: [{ id: "action-policy", sha256: verified.digest, strength: "said" }]
        });
    } catch {
      missing("rules", "unreadable");
    }
  }
  if (included("tests")) {
    missing("tests", "unchecked", "project trials");
    if (collected.conformanceFiles) {
      const run = JSON.parse(collected.conformanceFiles.json) as BinderConformanceProjection;
      if (run.generatedTs >= start && run.generatedTs <= through)
        for (const item of run.requirements)
          add("tests", {
            at: run.generatedTs,
            facts: { caseId: item.id, result: item.status },
            refs: [{ id: run.conformanceRunId, sha256: run.reportJsonSha256, strength: "seen" }]
          });
      else missing("tests", "outside-period");
    }
  }
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const reader = new RecordReader(ledger, new Set(["OWNER"]));
    function reference(id: string) {
      const window = recordWindow(reader, id);
      if (!window || !checkRecord(reader, window).ok) throw new Error();
      const row = opened(workspace, window.row);
      return { id, sha256: row.event_hash, strength: reader.describe(row, [], false).strength };
    }
    if (included("job"))
      try {
        const store = readA4Store(ledger);
        for (const project of store.listProjects()) {
          if (!agents.includes(project.agent_id)) continue;
          const state = loadA4State(store, project.project_id, now);
          const revision = state.revisions.filter((r) => r.ts <= through && r.stage === "aspire").at(-1);
          if (!revision) {
            missing("job", "no-record", "brief");
            continue;
          }
          if (!allows("job.job")) {
            missing("job", "withheld", "job description");
            continue;
          }
          const brief = z.object({ problem: z.string().min(1) }).parse(storedSpecOf(revision).brief);
          add("job", {
            at: revision.ts,
            facts: { projectId: project.project_id, job: brief.problem },
            refs: [reference(revision.evidence_event_id)]
          });
        }
      } catch {
        missing("job", "unreadable");
      }
    if (included("actions"))
      try {
        const sessions = new Set<string>();
        type Stored = NonNullable<ReturnType<typeof recordWindow>>["row"];
        const selected = ledger.db
          .prepare("SELECT rowid,* FROM evidence_events WHERE ts BETWEEN ? AND ? AND event_type='tool/call' ORDER BY rowid")
          .all(start, through) as Stored[];
        for (const call of selected) {
          if (call.event_type !== "tool/call" || sessions.has(call.session_id)) continue;
          const detail = reader.describe(opened(workspace, call), [], false);
          if (!detail.agentId || !agents.includes(detail.agentId)) continue;
          sessions.add(call.session_id);
          const actions = sessionActions(workspace, detail.agentId, call.session_id);
          if (!actions) {
            missing("actions", "unchecked");
            continue;
          }
          const events = ledger.db
            .prepare("SELECT rowid,* FROM evidence_events WHERE session_id=? ORDER BY rowid")
            .all(call.session_id) as Stored[];
          const calls = events.filter((e) => e.event_type === "tool/call");
          for (const action of actions) {
            if (action.at < start || action.at > through) continue;
            const source = calls[action.index - 1];
            if (!source || source.ts !== action.at) throw new Error();
            const meta = eventMeta(opened(workspace, source));
            if (meta.toolName !== action.tool || !meta.toolCallId) throw new Error();
            const result = events.filter((e) => {
              if (e.event_type !== "tool/result") return false;
              const m = eventMeta(opened(workspace, e));
              return m.toolCallId === meta.toolCallId && m.step === meta.step && m.turn === meta.turn;
            });
            if (result.length !== 1 || result[0]!.ts < action.at || result[0]!.ts > through) {
              missing("actions", "unchecked", "result");
              continue;
            }
            add("actions", {
              at: action.at,
              refs: [reference(source.id), reference(result[0]!.id)],
              facts: { tool: action.tool, outcome: action.outcome, simulated: action.simulated }
            });
          }
        }
        missing("actions", "unchecked", "activity outside recorded chats");
      } catch {
        missing("actions", "unreadable");
      }
  } finally {
    ledger.close();
  }
  return kinds.map((kind) => {
    const items = rows.get(kind)!;
    const omitted = !included(kind);
    if (omitted) add("missing", { at: now, refs: [], facts: { kind, reason: "omitted", by: actor } });
    else if (kind !== "missing" && !items.length && !rows.get("missing")!.some((r) => "kind" in r.facts && r.facts.kind === kind))
      missing(kind, "no-record");
    const paper = {
      v: 1,
      binderId,
      kind,
      rows: items,
      state: omitted ? "omitted" : items.length || kind === "missing" ? "included" : "unavailable",
      ...(omitted ? { omittedBy: actor } : {})
    };
    const scan = scanBinderForPii(paper);
    if (scan.status === "FAIL") throw new BinderPrivateText(scan, [kind]);
    const parsed = paperSchema.safeParse(paper);
    if (!parsed.success)
      throw new AuditSelectionError(
        "A paper is too large or contains unsupported text. Narrow the period or leave that paper out."
      );
    return parsed.data;
  });
}
