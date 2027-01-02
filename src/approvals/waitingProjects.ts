import { checkGateVote, evaluateFor, loadA4State } from "../a4/a4Gates.js";
import { gateStatus, type A4GateStatus, type A4ReadinessState } from "../a4/a4Readiness.js";
import { openA4RouteStore, withA4StoreAccess } from "../a4/a4RouteStore.js";
import { assertVisible, callOf } from "../a4/a4Router.js";
import { a4PreviewEnabled, type A4Principal } from "../a4/a4Schema.js";
import { A4StoreError, type A4Store } from "../a4/a4Store.js";
import { checkedDecision } from "../a4/assembleResolve.js";
import { RESOLUTION_PURPOSE } from "../a4/spec/assemble.js";
import { assertOwnerMode } from "../mode/mode.js";
import { approvalDecisionSchema } from "./approvalChainStore.js";
import type { ApprovalInboxItem } from "./approvalInbox.js";
import { defaultApprovalPolicy } from "./approvalPolicyEngine.js";
import { asker, type Offer, type Reader, type WaitingItem } from "./waitingList.js";

function refusal(error: unknown): Offer {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "A4_NOT_READY";
  const why = error instanceof A4StoreError && error.detail && typeof error.detail === "object" && "reasonCodes" in error.detail
    && Array.isArray(error.detail.reasonCodes) ? error.detail.reasonCodes.map(String) : [code];
  if (code === "A4_DUPLICATE_DECISION") return { you: "decided", why };
  return { you: ["A4_NOT_A_MEMBER", "GATE_ROLE_NOT_ALLOWED", "PRINCIPAL_ROLE_INSUFFICIENT", "PRINCIPAL_NOT_MEMBER",
    "ADMIN_TOKEN_REFUSED"].includes(code) ? "no_role" : "blocked", why };
}

function offer(check: (vote: "approve" | "deny") => void): Offer {
  try { check("approve"); return { you: "decide" }; }
  catch (yes) {
    try { check("deny"); return { you: "only_no", why: refusal(yes).why }; }
    catch (no) { return refusal(no); }
  }
}

function projectAsker(reader: Reader, state: A4ReadinessState, key?: string): WaitingItem["askedBy"] {
  // Auditors and the bootstrap token can read projects without being members.
  return asker(reader, key, state.members.some(member => member.principalKey === reader.principal?.key));
}

function gateItem(reader: Reader, store: A4Store, state: A4ReadinessState, gate: A4GateStatus): WaitingItem {
  const { project } = state;
  const { row, request } = gate;
  const decide = (principal: A4Principal | null): Offer => {
    if (!principal) return { you: "no_role", why: ["ADMIN_TOKEN_REFUSED"] };
    const { readiness, query } = evaluateFor(store, state, principal, callOf({ principal }), row.stage, reader.now);
    const result = offer(decision => {
      assertOwnerMode(reader.workspace, "a4 " + decision);
      checkGateVote(state, gate, readiness, query, principal, { decision, reason: "Review",
        expectedGateSeq: gate.requestedSeq, expectedRequestDigestSha256: row.binding_digest }, "a4d_preview", reader.now);
    });
    return row.gate === "policy" && result.you === "decide" ? { you: "terminal" } : result;
  };
  if (gate.status === "PENDING") reader.eligible.set(row.gate_id, reader.people.filter(p =>
    p.key !== row.requested_by_key && p.roles.some(role => request.rolesAllowed.includes(role)) &&
    !gate.counted.some(v => v.approver_key === p.key) && ["decide", "terminal"].includes(decide(p).you)));
  const mine = gate.counted.find(v => v.approver_key === reader.principal?.key);
  if (mine) reader.decisions.set(row.gate_id, mine.ts);
  return { status: gate.status, id: row.gate_id, kind: "gate", ...reader.agent(project.agent_id), projectId: project.project_id, projectName: project.name,
    stage: row.stage, gate: row.gate, revisionNo: row.revision_no, askedBy: projectAsker(reader, state, row.requested_by_key),
    createdTs: row.ts, expiresTs: row.expires_ts, rolesAllowed: request.rolesAllowed, required: gate.required, received: gate.approvals,
    decided: gate.counted.map(d => {
      const v = approvalDecisionSchema.parse(JSON.parse(d.decision_json));
      return { username: v.username, decision: v.decision, ts: v.decisionTs };
    }), needsSignature: false, ...(gate.status === "PENDING" ? decide(reader.principal) : { you: mine ? "decided" : "blocked" }) };
}

function projectRows(reader: Reader, store: A4Store, state: A4ReadinessState, requests: ReadonlyMap<string, Pick<ApprovalInboxItem, "request">>): void {
  const { workspace, principal, result, now } = reader;
  const { project, members } = state;
  const projectId = project.project_id;
  let visible = true;
  try { assertVisible({ principal }, members); } catch { visible = false; }
  for (const link of state.chain) {
    const opened = link.kind === "EFFECT_GATE_OPENED";
    const id = opened ? link.body.approvalRequestId : link.kind === "EVIDENCE_REF" && link.body.purpose === RESOLUTION_PURPOSE ? link.body.refId : null;
    if (typeof id !== "string") continue;
    const inbox = requests.get(id);
    if (!inbox || inbox.request.agentId !== project.agent_id) continue;
    const index = result.items.findIndex(item => item.id === id);
    const item = result.items[index]!;
    const initiator = inbox.request.initiator ?? (opened && typeof link.body.actorKey === "string" ? link.body.actorKey : undefined);
    reader.eligible.set(id, (reader.eligible.get(id) ?? []).filter(p => p.key !== initiator &&
      offer(verb => checkedDecision({ workspace, principal: p, store }, projectId, id, verb)).you === "decide"));
    if (!visible) {
      result.items[index] = { ...item, kind: "step", you: "no_role", why: ["A4_NOT_A_MEMBER"] };
      continue;
    }
    const projectVote = offer(verb => checkedDecision({ workspace, principal, store }, projectId, id, verb));
    result.items[index] = { ...item, kind: "step", projectId, projectName: project.name, stage: typeof link.body.stage === "string" ? link.body.stage : project.stage,
      askedBy: projectAsker(reader, state, initiator), ...(item.you === "decide" || ["blocked", "no_role"].includes(projectVote.you) ? projectVote : {}) };
  }
  if (!visible) return;
  // gateStatus reads the gate's signed rule. The quorum evaluator ignores the display policy.
  const policy = defaultApprovalPolicy();
  for (const row of state.gates) {
    const gate = gateStatus(state, row, policy, now);
    if (reader.history || gate.status === "PENDING") result.items.push(gateItem(reader, store, state, gate));
  }
}

export function readProjects(reader: Reader, requests: ReadonlyMap<string, Pick<ApprovalInboxItem, "request">>): void {
  const { workspace, principal, result, admin } = reader;
  if (!a4PreviewEnabled()) result.sources.projects = "off";
  else if (!principal && !admin) result.sources.projects = "not_allowed";
  else try {
    const store = openA4RouteStore(workspace, "GET", null, () => undefined);
    try {
      withA4StoreAccess(store, () => {
        const rows = store.ledger.db.prepare("SELECT project_id FROM a4_projects ORDER BY created_ts").all() as { project_id: string }[];
        for (const { project_id: projectId } of rows) {
          try { projectRows(reader, store, loadA4State(store, projectId, reader.now), requests); }
          catch {
            reader.problem("projects", ["PROJECT_UNAVAILABLE"],
              admin || principal?.roles.some(role => role === "OWNER" || role === "AUDITOR") ? { projectId } : {});
          }
        }
      });
    } finally { store.close(); }
  } catch {
    reader.problem("projects", ["PROJECTS_UNAVAILABLE"]);
    result.sources.projects = "unavailable";
  }
  result.items = result.items.map(item => {
    const request = requests.get(item.id)?.request;
    if (!request || item.projectId || item.why?.includes("A4_NOT_A_MEMBER")) return item;
    if (item.kind === "step" || (result.sources.projects !== "ok" && request.intentId.startsWith("resolve:")))
      return { ...item, kind: "step", you: "unknown" };
    return item;
  });
}
