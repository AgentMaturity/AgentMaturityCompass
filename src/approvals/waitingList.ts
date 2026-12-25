import { z } from "zod";
import type { AfterYes } from "./afterYes.js";
import { deciderNames } from "../a4/a4Deciders.js";
import { livePrincipal, memberCandidates } from "../a4/a4Identity.js";
import type { A4Principal } from "../a4/a4Schema.js";
import type { ApiRouteContext } from "../api/index.js";
import { FULL_REPORT_EXPORT } from "../audit/disclosureTools.js";
import { listAuditEvidenceRequests } from "../audit/evidenceRequests.js";
import type { UserRole } from "../auth/roles.js";
import { activeFreezeStatus } from "../drift/freezeEngine.js";
import { assertSigningAvailable } from "../esign/esignEnforce.js";
import { esignRequiredFor } from "../esign/esignQuorum.js";
import { approvalCallField } from "../evidence/sessionAudit.js";
import { listAgents, loadAgentConfig } from "../fleet/registry.js";
import { mcpToolWords } from "../mcp/mcpToolWords.js";
import { redactReasoningMemoryItem } from "../learning/reasoningMemory.js";
import { listHeldReasoningMemory, noteShownWhole, studioMemoryDecisions, studioReviewAllowed } from "../learning/reasoningMemoryReview.js";
import { itemIntegrityProblem } from "../learning/reasoningMemoryGate.js";
import { secretRegions } from "../shield/redaction/redactSecrets.js";
import { isToolhubCommand } from "../toolhub/commandArguments.js";
import { AI_REVIEW_TOOL, aiReviewFor } from "../residency/aiReview.js";
import { inCheckPass } from "../utils/checkPass.js";
import { countedApprovalDecisions, inspectApprovalActivityInventory, type ApprovalDecisionRecord } from "./approvalChainStore.js";
import { countedVotes } from "./standing/match.js";
import { alreadyApproved, requesterExcluded, studioRule } from "./approvalEligibility.js";
import { approvalSettingsError, SUBJECT_ERASURE_APPROVAL_TOOL } from "./approvalEngine.js";
import { contextReasonCode, getApprovalInboxItem, type ApprovalInboxItem } from "./approvalInbox.js";
import { loadApprovalPolicy } from "./approvalPolicyEngine.js";
import { evaluateApprovalQuorum, isApprovalInitiator } from "./approvalQuorum.js";
import { needsPlanReview } from "./approvalSchemas.js";
import { readProjects } from "./waitingProjects.js";

export const waitingQuery: z.ZodType<{ view?: "asked" | "decided"; limit?: number }> = z.strictObject({
  view: z.enum(["asked", "decided"]).optional(),
  limit: z.string().regex(/^[1-9][0-9]{0,2}$/).transform(Number).pipe(z.number().max(200)).optional()
}).refine(q => q.limit === undefined || q.view !== undefined);
type Query = z.infer<typeof waitingQuery>;
type Source = "approvals" | "projects" | "memory" | "evidence";
type Health = "ok" | "partly" | "unavailable" | "not_allowed" | "off";
export type Offer = { you: "decide" | "only_no" | "decided" | "no_role" | "terminal" | "blocked" | "unknown"; why?: string[] };
type Vote = { username: string; decision: string; ts: number };
export interface WaitingItem extends Offer {
  canDecide?: string[] | number; status?: string; id: string; kind: "call" | "step" | "gate" | "memory" | "evidence" | "other";
  agentId: string; agentName: string; projectId?: string; projectName?: string; stage?: string; gate?: string; revisionNo?: number;
  toolName?: string; /** "add_note of notes" for a tool of a tool program. */ toolWords?: string; actionClass?: string; riskTier?: string; summary?: string; stopped?: boolean; afterYes?: AfterYes;
  askedBy: { username: string | null; you: boolean | null }; createdTs: number; expiresTs: number | null;
  required: number; received: number; decided: Vote[]; rolesAllowed: readonly UserRole[]; needsSignature: boolean;
}
export interface WaitingResult {
  evaluatedAt: string; truncated?: boolean;
  person: { username: string; roles: readonly UserRole[] } | null;
  sources: Record<Source, Health>;
  problems: { source: Source; agentId?: string; projectId?: string; reasonCodes: string[] }[];
  items: WaitingItem[];
}
export interface Reader {
  workspace: string; now: number; principal: A4Principal | null; admin: boolean;
  eligible: Map<string, A4Principal[]>; history: boolean; decisions: Map<string, number>; people: A4Principal[]; result: WaitingResult;
  agent(id: string): { agentId: string; agentName: string };
  problem(source: Source, reasonCodes: string[], where?: { agentId?: string; projectId?: string }): void;
}
export function asker(reader: Reader, initiator?: string, shared = false): WaitingItem["askedBy"] {
  const { principal, people } = reader;
  if (!initiator) return { username: null, you: null };
  const matches = (p: A4Principal) => /^(LOCAL_USER|WORKSPACE_ROUTER):/.test(initiator) ? initiator === p.key : isApprovalInitiator({ initiator }, p);
  const found = people.filter(matches);
  const you = principal && (found.length > 1 ? null : matches(principal));
  return { you, username: you ? principal?.username ?? null :
    (shared || principal?.roles.includes("OWNER")) && found.length === 1 ? found[0]!.username : null };
}

const policyFor = inCheckPass((workspace: string) => loadApprovalPolicy(workspace));

const settingsError = inCheckPass(approvalSettingsError);
const signingAvailable = inCheckPass(assertSigningAvailable);
type WaitingApproval = Pick<ApprovalInboxItem, "request" | "decisions" | "status" | "quorum" | "contextIntegrity">;

function approval(reader: Reader, inbox: WaitingApproval, toolhub: ApiRouteContext["toolhub"]): WaitingItem {
  const { workspace, principal, admin } = reader;
  const { request: r, quorum } = inbox;
  const rule = studioRule(policyFor(workspace), r);
  const { rolesAllowed } = rule;
  const votes = countedApprovalDecisions(inbox.decisions);
  const mine = principal && votes.filter(v => v.userId === principal.userId && v.authentication === "authenticated").at(-1);
  if (mine && reader.people.filter(p => p.userId === principal?.userId).length === 1) reader.decisions.set(r.approvalRequestId, mine.decisionTs);
  const needsSignature = esignRequiredFor(r, "APPROVE_EXECUTE");
  let signingReady = true;
  try { signingAvailable(workspace); }
  catch { signingReady = false; }
  const offer = (p: A4Principal | null): Offer => {
    if (p && !rolesAllowed.some(role => p.roles.includes(role))) return { you: "no_role" };
    if (!inbox.contextIntegrity.valid) return { you: "blocked", why: [inbox.contextIntegrity.reasonCode ?? "CONTEXT_UNTRUSTED"] };
    if (r.toolName === SUBJECT_ERASURE_APPROVAL_TOOL) return { you: "terminal" };
    if (!p) return { you: admin ? "only_no" : "unknown" };
    if (requesterExcluded(r, p, () => rule.requireDistinctUsers)) return { you: "only_no" };
    if (rule.requireDistinctUsers && alreadyApproved(votes, p)) return { you: "decided" };
    if (needsSignature && (p.authSource !== "LOCAL_USER" || !r.esignRequirement?.roles.some(role => p.roles.includes(role))))
      return { you: "only_no", why: ["ESIGN_REQUIRED"] };
    if (!signingReady) return { you: "only_no", why: ["ESIGN_REQUIRED"] };
    if (isToolhubCommand(r) && (!toolhub || !approvalCallField(workspace, r, inbox.status,
      { ...p, isAdmin: false, sessionAuthSource: p.authSource }, toolhub).call?.approveHere))
      return { you: "only_no", why: ["COMMAND_UNAVAILABLE"] };
    return { you: "decide" };
  };
  if (inbox.status === "PENDING") reader.eligible.set(r.approvalRequestId, reader.people.filter(p =>
    !requesterExcluded(r, p, () => rule.requireDistinctUsers) && !alreadyApproved(votes, p) && ["decide", "terminal"].includes(offer(p).you)));
  const ai = r.toolName === AI_REVIEW_TOOL, programTool = mcpToolWords(workspace, r.toolName);
  const call = ai || /^(apr_|hook-|intent_)/.test(r.intentId);
  const step = needsPlanReview(r) || /^(a4-|catalog-refresh-)/.test(r.intentId);
  return { status: inbox.status, id: r.approvalRequestId, ...reader.agent(r.agentId), kind: call ? "call" : step ? "step" : "other",
    ...(secretRegions(r.toolName).length ? {} : { toolName: r.toolName }), ...(programTool ? { toolWords: programTool } : {}), actionClass: r.actionClass, riskTier: r.riskTier,
    ...(ai && { summary: aiReviewFor(workspace, r)?.paper.title ?? "Change the AIs allowed here" }),
    askedBy: asker(reader, r.initiator), createdTs: r.createdTs, expiresTs: r.expiresTs,
    required: quorum.required, received: quorum.received, rolesAllowed, needsSignature,
    decided: votes.map(v => ({ username: v.username, decision: v.decision, ts: v.decisionTs })),
    ...(inbox.status === "PENDING" ? offer(principal) : { you: mine ? "decided" : "blocked" }) };
}

function evidence(reader: Reader): void {
  const { workspace, principal: p, result, admin } = reader;
  const owner = p?.roles.includes("OWNER");
  if (!admin && !p?.roles.some(role => ["OWNER", "OPERATOR", "AUDITOR"].includes(role))) {
    result.sources.evidence = "not_allowed";
    return;
  }
  for (const row of listAuditEvidenceRequests(workspace, p?.username)) {
    const { review, pendingApprovalRequestId } = row;
    const index = result.items.findIndex(item => item.id === pendingApprovalRequestId);
    const grant = index < 0 ? undefined : result.items[index];
    if (!reader.history && !["NEEDS_OWNER", "PENDING", "HELD"].includes(review.state)) continue;
    const askedBy = asker(reader, row.requesterUserIdHash ? "sha256-16:" + row.requesterUserIdHash : undefined);
    const rolesAllowed: UserRole[] = review.state === "PENDING" ? ["OWNER", "AUDITOR"] : ["OWNER"];
    const you = ["CLOSED", "READY"].includes(review.state) ? "blocked" : !p ? "only_no" : review.state === "HELD" ? owner ? "only_no" : "blocked"
      : !rolesAllowed.some(role => p.roles.includes(role)) ? "no_role"
      : askedBy.you ? "only_no" : !review.canReview ? "decided"
      : review.state === "NEEDS_OWNER" ? "decide" : grant?.you ?? "unknown";
    if (review.state === "NEEDS_OWNER" || review.state === "PENDING") {
      const pool = grant ? reader.eligible.get(grant.id) ?? [] : review.state === "NEEDS_OWNER" ? reader.people : [];
      reader.eligible.set(row.requestId, pool.filter(person => rolesAllowed.some(role => person.roles.includes(role)) &&
        !isApprovalInitiator({ initiator: "sha256-16:" + row.requesterUserIdHash }, person)));
    }
    const mine = grant && reader.decisions.get(grant.id);
    if (mine) reader.decisions.set(row.requestId, mine);
    const item: WaitingItem = { status: review.state, id: row.requestId, kind: "evidence", ...reader.agent(grant?.agentId ?? ("scope" in row && row.scope.type === "AGENT" ? row.scope.id : "default")),
      askedBy, createdTs: "createdTs" in row ? row.createdTs : 0, expiresTs: grant?.expiresTs ?? null, required: grant?.required ?? 2, received: grant?.received ?? 0,
      decided: grant?.decided ?? [], rolesAllowed, needsSignature: grant?.needsSignature ?? false, you };
    if (index < 0) result.items.push(item);
    else result.items[index] = item;
  }
}

function memory(reader: Reader, agentId: string): void {
  for (const row of listHeldReasoningMemory(reader.workspace, agentId)) {
    if (row.status !== "pending" || !row.item || itemIntegrityProblem(reader.workspace, row.file, row.item)) { reader.problem("memory", ["MEMORY_UNVERIFIED"], { agentId }); continue; }
    const item = redactReasoningMemoryItem(row.item, reader.workspace);
    const expiresTs = Date.parse(item.expiresAt);
    if (!(expiresTs > reader.now)) continue;
    const owners = studioReviewAllowed(reader.workspace) ? reader.people.filter(p => p.roles.includes("OWNER") &&
      p.authSource === "LOCAL_USER" && !p.roles.includes("AGENT") && p.userId !== "local-demo") : [];
    reader.eligible.set(item.memoryId, owners);
    const shown = noteShownWhole(item.summary);
    reader.result.items.push({ id: item.memoryId, kind: "memory", ...reader.agent(agentId),
      summary: !shown || secretRegions(item.summary).length || /[/\\]/.test(item.summary) ? "AMC hid this note. Open it to review it." : item.summary,
      askedBy: { username: null, you: null }, createdTs: Date.parse(item.createdAt), expiresTs, required: 1, received: 0,
      decided: [], rolesAllowed: ["OWNER"], needsSignature: false, you: shown && reader.principal && owners.includes(reader.principal) ? "decide" : "terminal" });
  }
}

type Forecast = (call: ApprovalInboxItem["request"]) => AfterYes | undefined;
export const waitingList: (workspace: string, context?: ApiRouteContext, forecast?: Forecast, query?: Query) => WaitingResult =
  inCheckPass((workspace: string, context?: ApiRouteContext, forecast?: Forecast, query: Query = {}) => {
  const now = Date.now(), id = context?.principalId;
  const people: A4Principal[] = [];
  const directory = memberCandidates(workspace, false, now);
  let incomplete = directory.limited;
  for (const candidate of directory.candidates) {
    const person = livePrincipal(workspace, candidate.authSource, candidate.userId, "browser_csrf", now);
    if (!("ok" in person)) people.push(person);
    else incomplete = true;
  }
  const principal = people.find(p => "session:" + p.key === id) ?? null;
  const admin = id === "bootstrap-admin";
  const result: WaitingResult = { evaluatedAt: new Date(now).toISOString(), person: principal && { username: principal.username, roles: principal.roles },
    sources: { approvals: "ok", projects: "ok", evidence: "ok", memory: "ok" }, problems: [], items: [] };
  const names = new Map<string, string>();
  const reader: Reader = { eligible: new Map(), history: !!query.view, decisions: new Map(), workspace, now, principal, admin, people, result,
    agent(agentId) {
      if (!names.has(agentId)) {
        try { names.set(agentId, loadAgentConfig(workspace, agentId).agentName); }
        catch { names.set(agentId, agentId); }
      }
      return { agentId, agentName: names.get(agentId)! };
    },
    problem(source, reasonCodes, where = {}) {
      result.sources[source] = "partly";
      result.problems.push({ source, ...where, reasonCodes });
    }
  };
  if (incomplete) reader.problem("approvals", ["REVIEWERS_UNAVAILABLE"]);
  const agents = new Set(["default"]);
  try { for (const agent of listAgents(workspace)) agents.add(agent.id); }
  catch { for (const source of ["approvals", "memory"] as const) reader.problem(source, ["AGENTS_UNAVAILABLE"]); }
  const requests = new Map<string, WaitingApproval>();
  for (const agentId of agents) {
    try { if (!reader.history) memory(reader, agentId); } catch { reader.problem("memory", ["MEMORY_UNAVAILABLE"], { agentId }); }
    try {
      const params = { workspace, agentId, ...context?.toolhub?.commandReviews };
      const decisions = new Map<string, ApprovalDecisionRecord[]>();
      let consumed: ReadonlySet<string> = new Set();
      const inventory = inspectApprovalActivityInventory({ ...params, onVerified(rows, spent) {
        consumed = spent;
        for (const row of rows) {
          const prior = decisions.get(row.approvalRequestId);
          if (prior) prior.push(row);
          else decisions.set(row.approvalRequestId, [row]);
        }
      } });
      if (!inventory.valid) { reader.problem("approvals", inventory.reasonCodes, { agentId }); continue; }
      const frozen = activeFreezeStatus(workspace, agentId);
      for (const r of inventory.requests) {
        if (!reader.history && (r.status !== "PENDING" || r.expiresTs <= now)) continue;
        // A display can reuse this scan's verified bytes. Decisions always open the individual request again.
        let inbox: WaitingApproval;
        if (r.toolName === FULL_REPORT_EXPORT) {
          // Exports also check the reviewed destination and scope.
          inbox = getApprovalInboxItem({ ...params, approvalRequestId: r.approvalRequestId });
        } else {
          const votes = decisions.get(r.approvalRequestId) ?? [];
          const quorum = consumed.has(r.approvalRequestId)
            ? { status: "CONSUMED" as const, required: r.requiredApprovals, received: r.requiredApprovals }
            : evaluateApprovalQuorum({ request: r, decisions: countedVotes(workspace, r, votes), now });
          const { policyHash, toolsHash, budgetsHash } = r.boundHashes;
          let error: unknown;
          try { error = settingsError(workspace, { policyHash, toolsHash, budgetsHash }); }
          catch (failure) { error = failure ?? "unavailable"; }
          if (error !== null) params.onInvalidContext?.(r);
          inbox = { request: r, decisions: votes, status: quorum.status, quorum,
            contextIntegrity: { valid: error === null, reasonCode: error === null ? null : contextReasonCode(error) } };
        }
        if (!reader.history && inbox.status !== "PENDING") continue;
        const row = approval(reader, inbox, context?.toolhub);
        requests.set(row.id, inbox);
        const stopped = frozen.actionClasses.includes(r.actionClass);
        result.items.push(row.kind === "call" ? { ...row, stopped, afterYes: r.toolName === AI_REVIEW_TOOL ? "next_step" : forecast?.(r) } : row);
      }
    } catch { reader.problem("approvals", ["APPROVAL_UNAVAILABLE"], { agentId }); }
  }
  readProjects(reader, requests);
  try { evidence(reader); }
  catch { reader.problem("evidence", ["EVIDENCE_UNAVAILABLE"]); result.sources.evidence = "unavailable"; }
  if (query.view === "decided" && principal?.authSource === "LOCAL_USER") {
    try {
      for (const review of studioMemoryDecisions(workspace, principal.userId)) {
        reader.decisions.set(review.memoryId, review.ts);
        result.items.push({ id: review.memoryId, kind: "memory", ...reader.agent(review.agentId),
          askedBy: { username: null, you: null }, createdTs: review.ts, expiresTs: null, required: 1,
          received: review.decision === "accept" ? 1 : 0, status: review.decision,
          decided: [{ username: principal.username, decision: review.decision, ts: review.ts }],
          rolesAllowed: ["OWNER"], needsSignature: false, you: "decided" });
      }
    } catch { reader.problem("memory", ["MEMORY_UNAVAILABLE"]); result.sources.memory = "unavailable"; }
  }
  result.items = result.items.map(item => {
    const people = item.you === "unknown" ? [] : reader.eligible.get(item.id) ?? [];
    return { ...item, canDecide: deciderNames(principal, item.askedBy.you, item.you === "decide", people) ?? people.length };
  });
  if (query.view) {
    const decided = query.view === "decided";
    const mine = result.items.filter(item => principal && (decided ? reader.decisions.has(item.id) : item.askedBy.you));
    const time = (item: WaitingItem) => decided ? reader.decisions.get(item.id)! : item.createdTs;
    mine.sort((a, b) => time(b) - time(a));
    const limit = query.limit ?? 50;
    return { ...result, truncated: mine.length > limit, items: mine.slice(0, limit).map(item => decided ? { ...item, you: "decided" as const } : item) };
  }
  result.items.sort((a, b) => (a.expiresTs ?? Infinity) - (b.expiresTs ?? Infinity));
  return result;
});
