import { existsSync } from "node:fs";
import { join } from "node:path";
import { getApprovalInboxItem } from "../approvals/approvalInbox.js";
import { inspectApprovalActivityInventory } from "../approvals/approvalChainStore.js";
import { listAgents } from "../fleet/registry.js";
import { killSwitchStatus } from "../runtime/killSwitch.js";
import { openLedger, verifyEvidenceEventIntegrity } from "../ledger/ledger.js";
import { sha256Hex } from "../utils/hash.js";
import { isConnectorChannel } from "./connectorAdapters.js";
import { captureIntegrationConfiguration } from "./integrationQueueEnqueue.js";
import { enqueueConnectorIntegrationEvent } from "./integrationDispatcher.js";
import { openIntegrationQueueDb } from "./integrationQueueDb.js";
import { recordEnqueueFailure } from "./connectorPublication.js";
import { PERSON_NOTICES, personNotices, type PersonNotice, type PersonNoticeKind } from "./personNews.js";

type Kind = "APPROVAL_REQUEST_CREATED" | "PROJECT_WAITING" | "WORKSPACE_STOPPED" | "AGENT_QUIET" | PersonNoticeKind;
interface Notice extends Partial<Pick<PersonNotice, "status" | "eventId" | "chatId" | "step">> { kind: Kind; id: string; agentId: string; since: number; until?: number }
const problems = new Set<string>();
export function noticeWarning(workspace: string): string | null {
  return problems.has(workspace) ? "AMC could not check every notice. Open Approvals and check the agents." : null;
}

export function sendingStopped(workspace: string): boolean {
  const state = killSwitchStatus(workspace);
  return !!state.unverifiable.length || state.kills.some(row => row.scope.kind === "workspace" && row.mode === "stop_all");
}

function pending(workspace: string, agentId: string, approvalRequestId: string, project = false, binding?: unknown): Notice | null {
  const row = getApprovalInboxItem({workspace, agentId, approvalRequestId});
  const { request } = row;
  if ((project && binding !== undefined && binding !== row.requestBindingDigestSha256) || !row.requestIntegrity.valid || !row.contextIntegrity.valid || !row.chainIntegrity.valid || request.agentId !== agentId) throw new Error("Check the signed request.");
  if (row.status !== "PENDING" || request.expiresTs <= Date.now()) return null;
  return {kind: project ? "PROJECT_WAITING" : "APPROVAL_REQUEST_CREATED", id: approvalRequestId, agentId, since: request.createdTs, until: request.expiresTs};
}

async function projectNotices(workspace: string): Promise<Notice[]> {
  const { openA4RouteStore, withA4StoreAccess } = await import("../a4/a4RouteStore.js");
  const { gateStatus } = await import("../a4/a4Readiness.js");
  const { loadA4State } = await import("../a4/a4State.js");
  const { defaultApprovalPolicy } = await import("../approvals/approvalPolicyEngine.js");
  const store = openA4RouteStore(workspace, "GET", null, () => undefined);
  const notices: Notice[] = [];
  try {
    withA4StoreAccess(store, () => {
      const rows = store.ledger.db.prepare("SELECT project_id FROM a4_projects").all() as { project_id: string }[];
      const now = Date.now();
      for (const row of rows) {
        try {
          const state = loadA4State(store, row.project_id, now), agentId = state.project.agent_id;
          for (const gate of state.gates) {
            if (gateStatus(state, gate, defaultApprovalPolicy(), now).status === "PENDING" && gate.expires_ts > now)
              notices.push({kind:"PROJECT_WAITING", agentId, id: gate.gate_id + "/" + gate.revision_no, since:gate.ts, until:gate.expires_ts});
          }
          for (const link of state.chain) {
            if (link.kind !== "EFFECT_GATE_OPENED" || typeof link.body.approvalRequestId !== "string") continue;
            if (typeof link.body.requestDigestSha256 !== "string") { problems.add(workspace); continue; }
            const notice = pending(workspace, agentId, link.body.approvalRequestId, true, link.body.requestDigestSha256);
            if (notice) notices.push(notice);
          }
        } catch { problems.add(workspace); }
      }
    });
    return notices;
  } finally { store.close(); }
}

function stopNotices(workspace: string): Notice[] {
  const { kills, ended, unverifiable } = killSwitchStatus(workspace, Number.MAX_SAFE_INTEGER);
  if (unverifiable.length) problems.add(workspace);
  const stops = [...kills.filter(row => row.signature !== "unsigned"), ...(ended ?? [])].filter(row => row.scope.kind === "workspace" && row.mode === "stop_all");
  if (!stops.length) return [];
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const events = ledger.db.prepare("SELECT id,meta_json,ts FROM evidence_events WHERE event_type='audit' AND session_id LIKE 'kill-switch-%'").all() as {id:string;meta_json:string;ts:number}[];
    return stops.flatMap(stop => {
      const event = events.find(e => {
        if (e.ts !== stop.issuedTs) return false;
        const meta = JSON.parse(e.meta_json) as Record<string,unknown>;
        return meta.auditType === "KILL_SWITCH_ACTIVATED" && !meta.unsigned && meta.killId === stop.killId;
      });
      if (!event || !verifyEvidenceEventIntegrity({ledger,eventId:event.id}).ok) { problems.add(workspace); return []; }
      return [{kind:"WORKSPACE_STOPPED" as const, id:stop.killId, since:stop.issuedTs, agentId:"workspace"}];
    });
  } finally { ledger.close(); }
}

export function isWorkspaceStopIncident(workspace: string, trigger: string): boolean {
  return trigger.startsWith("kill_switch:") && stopNotices(workspace).some(row => "kill_switch:" + row.id === trigger);
}

async function quietNotices(workspace: string): Promise<Notice[]> {
  const { buildFleetInventory } = await import("../fleet/inventory.js");
  const { readBudgetEvents } = await import("../budgets/nativeBudgetUsage.js");
  const { quietStatus } = await import("../fleet/quiet.js");
  const view = await buildFleetInventory(workspace, {light:true});
  if (!view.lastSeenKnown) { problems.add(workspace); return []; }
  if (view.agents.some(agent => !agent.quietKnown)) problems.add(workspace);
  const late = view.agents.filter(agent => agent.quietKnown && agent.quiet?.overdueSinceTs != null);
  if (late.length) readBudgetEvents(workspace);
  return late.flatMap(agent => {
    const current = quietStatus(workspace,agent.agentId,agent.quiet!.lastRecordTs,Date.now());
    if (!current.quietKnown || current.quiet?.overdueSinceTs !== agent.quiet!.overdueSinceTs) { problems.add(workspace); return []; }
    return [{kind:"AGENT_QUIET" as const, agentId:agent.agentId, since:agent.quiet!.overdueSinceTs!,
      id: JSON.stringify([agent.agentId, agent.quiet!.everyHours, agent.quiet!.overdueSinceTs])}];
  });
}

async function send(workspace: string, notices: Notice[]): Promise<void> {
  if (!notices.length) return;
  const { config, assertConnectorCurrent } = captureIntegrationConfiguration(workspace);
  const settings = config.integrations;
  const db = openIntegrationQueueDb(workspace);
  try {
    const seen = db.prepare("SELECT 1 FROM integration_notice_keys WHERE notice_key=?");
    for (const channel of settings.channels.filter(isConnectorChannel)) {
      if (!channel.enabled) continue;
      const groups = new Map<string, Notice[]>();
      for (const notice of notices) {
        if (!settings.routing[notice.kind]?.includes(channel.id)) continue;
        if (notice.step && settings.routing.APPROVAL_REQUEST_CREATED?.includes(channel.id)) continue;
        const since = settings.noticeSince?.[channel.id]?.[notice.kind] ?? 0;
        if (notice.since < since || (notice.until && notice.until <= Date.now())) continue;
        const group = JSON.stringify([channel.id, channel.url, since, notice.kind, notice.agentId]);
        const list = groups.get(group) ?? [];
        list.push(notice); groups.set(group,list);
      }
      for (const [group, rows] of groups) {
        const key = (id: string) => sha256Hex(JSON.stringify([group,id]));
        const batches = new Map<string, Notice[]>();
        for (const notice of rows.sort((a,b) => a.since - b.since)) {
          if (seen.get(key(notice.id))) continue;
          const bucket = notice.until ? String(Math.floor(notice.since / 60000)) : notice.id;
          const list = batches.get(bucket) ?? [];
          list.push(notice); batches.set(bucket,list);
        }
        for (const [bucket, items] of batches) {
          const first = items[0]!;
          const publish = async (row: Notice, keys: string[], count: number) => {
            assertConnectorCurrent();
            await enqueueConnectorIntegrationEvent({ workspace, eventName: row.kind, agentId: row.agentId, forceChannelId: channel.id,
              summary: "Open AMC.", details: row.status ? { sinceTs: row.since, status: row.status, eventId: row.eventId, chatId: row.chatId } : { sinceTs: row.since, untilTs: row.until ?? null, pendingCount: count,
                ...(row.kind === "APPROVAL_REQUEST_CREATED" && { approvalRequestId: row.id }) }, noticeKeys: keys });
          };
          const firstKey = key("first:" + bucket);
          if (!first.until) { await publish(first, [key(first.id)], 1); continue; }
          if (!seen.get(firstKey)) { await publish(first, [firstKey,key(first.id)], 1); items.shift(); }
          const minute = Math.floor(Date.now() / 60000);
          if (items.length && Number(bucket) < minute) {
            // A clock correction can put a new signed request in an already summarized minute.
            const summary = key("count:" + bucket);
            const batch = seen.get(summary) ? key("late:" + bucket + ":" + minute) : summary;
            if (!seen.get(batch)) await publish(items[0]!, [batch, ...items.map(item => key(item.id))], items.length);
          }
        }
      }
    }
  } finally { db.close(); }
}

const active = new Map<string, Promise<void>>();
export async function reconcileNotices(workspace: string, only?: "projects" | "requests" | "stops" | "people"): Promise<void> {
  if (!existsSync(join(workspace,".amc","integrations.yaml")) || process.env.AMC_NO_SIGN === "1") return;

  const run = async () => {
    if (!only) {
      for (const type of ["stops","requests","people","projects"] as const) await reconcileNotices(workspace,type);
    }
    const { integrations } = captureIntegrationConfiguration(workspace).config;
    const wants = (kind: Kind) => integrations.channels.some(c => c.enabled && isConnectorChannel(c) && integrations.routing[kind]?.includes(c.id));
    if (only === "stops" && wants("WORKSPACE_STOPPED")) await send(workspace,stopNotices(workspace));
    if (only === "requests" && (wants("APPROVAL_REQUEST_CREATED") || wants("PROJECT_WAITING"))) {
      const pendingRows: Notice[] = [];
      for (const agentId of new Set(["default", ...listAgents(workspace).map(row => row.id)])) {
        const inventory = inspectApprovalActivityInventory({workspace,agentId});
        if (!inventory.valid) { problems.add(workspace); continue; }
        for (const request of inventory.requests) {
          if (request.status !== "PENDING" || request.expiresTs <= Date.now() || !/^(?:apr_[a-f\d-]{36}|hook-[a-f\d]{64}|catalog-refresh-[a-f\d]{32})$/.test(request.intentId)) continue;
          const found = pending(workspace, agentId, request.approvalRequestId, request.intentId.startsWith("catalog-refresh-"));
          if (found) pendingRows.push(found);
        }
      }
      await send(workspace, pendingRows);
    }
    if (only === "people" && PERSON_NOTICES.some(wants)) await send(workspace, personNotices(workspace, wants));
    if (only === "projects" && wants("PROJECT_WAITING")) await send(workspace,await projectNotices(workspace));
    if (!only && wants("AGENT_QUIET")) await send(workspace,await quietNotices(workspace));
  };
  const key = workspace + "/" + (only ?? "all");
  const running = active.get(key);
  if (running) return running;
  if (!only) problems.delete(workspace);
  const work = run().catch(async () => {
    problems.add(workspace);
    await recordEnqueueFailure(workspace, !only ? "AGENT_QUIET" : only === "stops" ? "WORKSPACE_STOPPED" : only === "projects" ? "PROJECT_WAITING" : only === "people" ? "ANSWER_READY" : "APPROVAL_REQUEST_CREATED");
  }).finally(() => active.delete(key));
  active.set(key,work);
  return work;
}
