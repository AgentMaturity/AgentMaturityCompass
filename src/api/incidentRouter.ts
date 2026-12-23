/**
 * incidentRouter.ts — Incident API routes backed by SQLite incident store.
 */

import { requestContextOf } from "./requestContext.js";
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { bodyJson, apiSuccess, apiError, apiRequestError, pathParam, queryParam } from './apiHelpers.js';
import { openLedger } from '../ledger/ledger.js';
import { createIncidentStore, computeIncidentHash, incidentListLimit, withUnsignedIncidents } from '../incidents/incidentStore.js';
import type { Incident, IncidentSeverity, IncidentState } from '../incidents/incidentTypes.js';
import {
  IncidentInputError,
  clockListing,
  loadIncidentClocks,
  parseIsoTimestamp,
  parseStation,
  recordIncidentClockEvent
} from '../incidents/incidentClockEvents.js';
import { recordWorkspaceOversight, recordWorkspaceOversightAsync } from '../incidents/oversightRecord.js';
import { recordReportActor, reportActors, reportReviews } from '../incidents/reportPeople.js';
import { startIncidentClocks } from '../incidents/clockRuntime.js';
import { incidentNoticeDrafts } from '../incidents/noticeDraft.js';
import { signHexDigest, getSigningKey, getPublicKeyHistory } from '../crypto/keys.js';
import { sha256Hex } from '../utils/hash.js';
import { canonicalize } from '../utils/json.js';
import { KeyProviderError } from '../keys/provider.js';
import { ADMIN_TOKEN_REFUSED_CODE, ADMIN_TOKEN_STATEMENT_REFUSED } from '../approvals/adminTokenApproval.js';

function normalizeSeverity(raw: string | undefined): IncidentSeverity {
  if (!raw) return 'WARN';
  const upper = raw.toUpperCase();
  if (upper === 'INFO' || upper === 'LOW') return 'INFO';
  if (upper === 'WARN' || upper === 'MEDIUM') return 'WARN';
  if (upper === 'CRITICAL' || upper === 'HIGH') return 'CRITICAL';
  return 'WARN';
}

const CLOCK_ACTION_METHODS: Record<string, string> = { clocks: 'GET', 'clock-events': 'POST', oversight: 'POST' };

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

const TITLE_MAX = 500;
const WORDS_MAX = 20_000;
const absentOrText = (value: unknown, max: number): boolean => value === undefined || (typeof value === 'string' && value.length <= max);

/** The report is stored before its author. When the author cannot be stored, the report still stands, only without a name. */
function nameReport(...args: Parameters<typeof recordReportActor>): boolean {
  try { recordReportActor(...args); return true; } catch (error) {
    process.emitWarning(`report ${args[1].incidentId}: the name of the person could not be recorded (${String(error)})`, 'AmcReportWarning');
    return false;
  }
}

/**
 * GET /api/v1/incidents/:id/clocks?station=&now= (without station: P2-26's recorded clock run and notice drafts), POST /api/v1/incidents/:id/clock-events
 * and POST /api/v1/incidents/:id/oversight (P1-17). 400 on a bad station, trigger, clock,
 * decision or timestamp; 404 on an unknown incident.
 */
async function handleIncidentClockRoute(
  incidentId: string,
  action: string,
  req: IncomingMessage,
  res: ServerResponse,
  workspace: string,
  principal: string | undefined,
  revalidateAuthority?: () => boolean,
  adminToken = false,
): Promise<boolean> {
  const ledger = openLedger(workspace);
  let closed = false;
  try {
    const store = createIncidentStore(ledger.db);
    store.initTables();
    const incident = store.getIncident(incidentId);
    if (!incident) { apiError(res, 404, 'Incident not found'); return true; }

    if (action === 'clocks') {
      const url = req.url ?? '';
      const now = queryParam(url, 'now');
      const nowTs = now === undefined ? Date.now() : parseIsoTimestamp(now, 'now');
      // P2-26: without ?station=, the clocks the incident's recorded run decided, with notice drafts for people to file.
      if (queryParam(url, 'station') === undefined) {
        const { runtime, drafts } = incidentNoticeDrafts({ workspace, db: ledger.db, incidentId, nowTs });
        apiSuccess(res, { incidentId, now: new Date(nowTs).toISOString(), ...runtime, noticeDrafts: drafts.map((draft) => draft.json) });
        return true;
      }
      const station = parseStation(queryParam(url, 'station') ?? '');
      const loaded = loadIncidentClocks(store, incidentId, station, nowTs, getPublicKeyHistory(workspace, 'monitor'));
      apiSuccess(res, clockListing(loaded, station, nowTs));
      return true;
    }

    const body = await bodyJson<Record<string, unknown>>(req);
    if (action === 'clock-events') {
      const station = parseStation(text(body.station));
      const trigger = body.trigger === undefined ? undefined : text(body.trigger);
      const notified = body.notified === undefined ? undefined : text(body.notified);
      if ((trigger === undefined) === (notified === undefined)) {
        throw new IncidentInputError('give exactly one of trigger or notified');
      }
      const event = recordIncidentClockEvent(store, {
        incidentId,
        station,
        kind: trigger === undefined ? 'NOTIFIED' : 'TRIGGER',
        triggerOrClockId: trigger ?? notified ?? '',
        ts: parseIsoTimestamp(text(body.at), 'at'),
        recordedBy: principal ? `api:${principal}` : 'api',
        privateKeyPem: getSigningKey(workspace, 'ledger-row'),
        publicKeys: getPublicKeyHistory(workspace, 'monitor'),
      });
      apiSuccess(res, event, 201);
      return true;
    }

    // The record names its reviewer and is signed with the auditor key, so the reviewer is the authenticated
    // caller (ApiRouteContext.principal), never a body field. A body reviewerId must match it.
    if (!principal) {
      apiError(res, 403, 'oversight records need an authenticated reviewer; this request has no principal');
      return true;
    }
    if (adminToken) {
      apiError(res, 403, ADMIN_TOKEN_STATEMENT_REFUSED, ADMIN_TOKEN_REFUSED_CODE);
      return true;
    }
    if (body.reviewerId !== undefined && text(body.reviewerId) !== principal) {
      apiError(res, 403, 'reviewerId must be the authenticated caller');
      return true;
    }
    const clockIds = body.clockIds ?? [];
    if (!Array.isArray(clockIds) || clockIds.some((id) => typeof id !== 'string')) {
      throw new IncidentInputError('clockIds must be an array of clock ids');
    }
    const input = { workspace, incident, reviewerId: principal, decision: text(body.decision), rationale: text(body.rationale),
      clockIds: clockIds as string[], reviewedTs: Date.now() };
    let record: ReturnType<typeof recordWorkspaceOversight>;
    if (revalidateAuthority) {
      if (!revalidateAuthority()) { if (!res.headersSent) apiError(res, 403, 'authenticated authority changed while signing'); return true; }
      ledger.close(); closed = true;
      record = await recordWorkspaceOversightAsync({ ...input, beforePublish: () => {
        if (!revalidateAuthority()) {
          if (!res.headersSent) apiError(res, 403, 'authenticated authority changed while signing');
          throw new Error('authenticated authority changed while signing');
        }
      } });
    } else {
      record = recordWorkspaceOversight({ ...input, privateKeyPem: getSigningKey(workspace, 'artifact-seal'), publicKeys: getPublicKeyHistory(workspace, 'auditor') });
    }
    if (res.headersSent) return true;
    requestContextOf(res)?.emitOrgEvent?.("INCIDENT_UPDATED");
    apiSuccess(res, record, 201);
    return true;
  } catch (err) {
    if (res.headersSent) return true;
    if (action === 'oversight' && revalidateAuthority && err instanceof KeyProviderError) apiError(res, err.status, err.code);
    else if (err instanceof IncidentInputError) apiError(res, 400, err.message);
    else apiRequestError(res, err, 'Could not process incident clocks', 500);
    return true;
  } finally {
    if (!closed) ledger.close();
  }
}

export async function handleIncidentRoute(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  workspace = process.cwd(),
  principal?: string,
  revalidateAuthority?: () => boolean,
  adminToken = false,
): Promise<boolean> {
  if (!pathname.startsWith('/api/v1/incidents')) return false;

  // GET /api/v1/incidents — list incidents
  if (pathname === '/api/v1/incidents' && method === 'GET') {
    const ledger = openLedger(workspace);
    try {
      const store = createIncidentStore(ledger.db);
      store.initTables();

      const agentId = queryParam(req.url ?? '', 'agent') ?? 'default';
      const status = queryParam(req.url ?? '', 'status');
      const limit = incidentListLimit(queryParam(req.url ?? '', 'limit')) ?? 50;

      // Always fetch all incidents for this agent, then resolve latest state from transitions. No-sign incidents are listed
      // apart, labelled, under their own cap: an unsigned row never takes a signed row's place. OPEN CRITICAL ones pass the limit.
      const incidents = store.getIncidentsByAgent(agentId);
      const latestStates = store.getLatestIncidentStates(incidents.map(i => i.incidentId));
      const listed = withUnsignedIncidents(workspace, agentId, incidents.map(i => ({ ...i, state: latestStates.get(i.incidentId) ?? i.state })),
        (i) => status === 'closed' ? i.state === 'RESOLVED' : status === 'open' ? i.state === 'OPEN' : true, limit);
      const summary = <R extends Incident>(i: R) => ({ incidentId: i.incidentId, agentId: i.agentId, severity: i.severity, state: i.state,
        triggerType: i.triggerType, triggerId: i.triggerId, title: i.title, createdTs: i.createdTs, ...('unsigned' in i ? { unsigned: true } : {}) });
      apiSuccess(res, { count: listed.signed.length, incidents: listed.signed.map(summary), pinnedPastLimit: listed.pinnedSigned,
        unsigned: { count: listed.unsigned.length, incidents: listed.unsigned.map(summary), pinnedPastLimit: listed.pinnedUnsigned,
          rejected: listed.unsignedRejected, unreadable: listed.unsignedUnreadable },
        ...(listed.warnings.length > 0 ? { warnings: listed.warnings } : {}) });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Could not list incidents');
    } finally {
      ledger.close();
    }
    return true;
  }

  // POST /api/v1/incidents — create incident
  if (pathname === '/api/v1/incidents' && method === 'POST') {
    const ledger = openLedger(workspace);
    try {
      const store = createIncidentStore(ledger.db);
      store.initTables();

      const body = await bodyJson<{
        agentId?: string;
        title: string;
        severity?: string;
        description?: string;
      }>(req);

      if (!text(body?.title).trim()) { apiError(res, 400, 'title required'); return true; }
      if (!absentOrText(body.title, TITLE_MAX) || !absentOrText(body.description, WORDS_MAX) || !absentOrText(body.severity, 40)
        || !absentOrText(body.agentId, 128) || (body.agentId !== undefined && !body.agentId.trim())) {
        apiError(res, 400, `Give the report a title of up to ${TITLE_MAX} characters, a text of up to ${WORDS_MAX} and the name of an agent.`, 'INCIDENT_INVALID');
        return true;
      }

      const agentId = body.agentId ?? 'default';
      const incidentId = `incident_${randomUUID().replace(/-/g, '')}`;
      const now = Date.now();
      const severity = normalizeSeverity(body.severity);
      if (revalidateAuthority && !revalidateAuthority()) return true;
      const prevHash = store.getLastIncidentHash(agentId);

      const partial: Omit<Incident, 'incident_hash' | 'signature'> = {
        incidentId,
        agentId,
        severity,
        state: 'OPEN',
        title: body.title,
        description: body.description ?? body.title,
        triggerType: 'MANUAL',
        triggerId: 'manual',
        rootCauseClaimIds: [],
        affectedQuestionIds: [],
        causalEdges: [],
        timelineEventIds: [],
        createdTs: now,
        updatedTs: now,
        resolvedTs: null,
        postmortemRef: null,
        prev_incident_hash: prevHash,
      };

      const incident_hash = computeIncidentHash(partial);
      const privateKey = getSigningKey(workspace, 'ledger-row');
      // Sign the same full payload as automatically assembled incidents.
      const signature = signHexDigest(sha256Hex(canonicalize({ ...partial, incident_hash })), privateKey);

      const incident: Incident = {
        ...partial,
        incident_hash,
        signature,
      };

      store.insertIncident(incident);
      requestContextOf(res)?.emitOrgEvent?.("INCIDENT_CREATED");
      const named = principal !== undefined && !adminToken && nameReport(ledger, incident, principal);
      const clockRun = startIncidentClocks({ workspace, db: ledger.db, incidentId, nowTs: now });

      apiSuccess(res, {
        incidentId,
        agentId,
        state: 'OPEN',
        ...(named ? { openedBy: principal } : {}),
        clocks: { status: clockRun.status, recorded: clockRun.decisions.length },
      }, 201);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Could not create incident');
    } finally {
      ledger.close();
    }
    return true;
  }

  const clockParams = pathParam(pathname, '/api/v1/incidents/:id/:action');
  if (clockParams?.id && clockParams.action && CLOCK_ACTION_METHODS[clockParams.action] === method) {
    return handleIncidentClockRoute(clockParams.id, clockParams.action, req, res, workspace, principal, revalidateAuthority, adminToken);
  }

  // Match /:id routes
  const incParams = pathParam(pathname, '/api/v1/incidents/:id');
  if (!incParams || !incParams.id) return false;

  const incidentId: string = incParams.id;

  // GET /api/v1/incidents/:id — get incident details
  if (method === 'GET') {
    const ledger = openLedger(workspace);
    try {
      const store = createIncidentStore(ledger.db);
      store.initTables();

      const incident = store.getIncident(incidentId);
      if (!incident) { apiError(res, 404, 'Incident not found'); return true; }

      const transitions = store.getIncidentTransitions(incidentId);
      const causalEdges = store.getCausalEdges(incidentId);

      // Determine current state from transitions
      const currentState = transitions.length > 0
        ? transitions[transitions.length - 1]!.toState
        : incident.state;

      apiSuccess(res, {
        incidentId: incident.incidentId,
        agentId: incident.agentId,
        severity: incident.severity,
        state: currentState,
        triggerType: incident.triggerType,
        triggerId: incident.triggerId,
        ...reportActors(ledger, incident, transitions.at(-1)),
        ...reportReviews(workspace, incident),
        title: incident.title,
        description: incident.description,
        createdTs: incident.createdTs,
        transitions: transitions.map(t => ({
          transitionId: t.transitionId,
          fromState: t.fromState,
          toState: t.toState,
          reason: t.reason,
          ts: t.ts,
        })),
        causalEdges: causalEdges.map(e => ({
          edgeId: e.edgeId,
          fromEventId: e.fromEventId,
          toEventId: e.toEventId,
          relationship: e.relationship,
          confidence: e.confidence,
        })),
      });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Could not load incident');
    } finally {
      ledger.close();
    }
    return true;
  }

  // PATCH /api/v1/incidents/:id — update incident
  if (method === 'PATCH') {
    const ledger = openLedger(workspace);
    try {
      const store = createIncidentStore(ledger.db);
      store.initTables();

      const incident = store.getIncident(incidentId);
      if (!incident) { apiError(res, 404, 'Incident not found'); return true; }

      const body = await bodyJson<{
        resolution?: string;
        evidenceId?: string;
      }>(req);

      if ((body?.resolution !== undefined || !body?.evidenceId) && !text(body?.resolution).trim()) {
        apiError(res, 400, 'Write down what you found before closing the report.', 'INCIDENT_RESOLUTION_REQUIRED');
        return true;
      }
      if (!absentOrText(body.resolution, WORDS_MAX) || !absentOrText(body.evidenceId, TITLE_MAX)) {
        apiError(res, 400, `Write what you found in up to ${WORDS_MAX} characters. The evidence is the ID of one record.`, 'INCIDENT_INVALID');
        return true;
      }
      if (revalidateAuthority && !revalidateAuthority()) return true;
      const privateKey = getSigningKey(workspace, 'ledger-row');
      const now = Date.now();

      // Handle resolution → close incident
      if (body.resolution) {
        // Determine current state from transitions
        const existingTransitions = store.getIncidentTransitions(incidentId);
        const currentState: IncidentState = existingTransitions.length > 0
          ? existingTransitions[existingTransitions.length - 1]!.toState
          : incident.state;

        if (currentState === 'RESOLVED' || currentState === 'POSTMORTEM') {
          apiError(res, 409, 'This report is already closed. Load it again to see what was found.', 'INCIDENT_ALREADY_CLOSED');
          return true;
        }
        const transitionId = `tr_${randomUUID().replace(/-/g, '')}`;
        const transitionPayload = canonicalize({
          transition_id: transitionId,
          incident_id: incidentId,
          from_state: currentState,
          to_state: 'RESOLVED',
          reason: body.resolution,
          ts: now,
        });
        const transitionSig = signHexDigest(sha256Hex(transitionPayload), privateKey);

        const transition = {
          transitionId,
          incidentId,
          fromState: currentState,
          toState: 'RESOLVED' as const,
          reason: body.resolution,
          ts: now,
          signature: transitionSig,
        };
        store.insertIncidentTransition(transition);
        requestContextOf(res)?.emitOrgEvent?.("INCIDENT_UPDATED");
        if (principal && !adminToken) nameReport(ledger, incident, principal, transition);
      }

      // Handle evidenceId → add causal edge
      if (body.evidenceId) {
        const edgeId = `edge_${randomUUID().replace(/-/g, '')}`;
        const edgePayload = canonicalize({
          edge_id: edgeId,
          from_event_id: body.evidenceId,
          to_event_id: incidentId,
          relationship: 'CORRELATED',
          confidence: 0.8,
          evidence: [body.evidenceId],
          added_ts: now,
          added_by: 'OWNER',
        });
        const edgeSig = signHexDigest(sha256Hex(edgePayload), privateKey);

        store.insertCausalEdge(incidentId, {
          edgeId,
          fromEventId: body.evidenceId,
          toEventId: incidentId,
          relationship: 'CORRELATED',
          confidence: 0.8,
          evidence: [body.evidenceId],
          addedTs: now,
          addedBy: 'OWNER',
          signature: edgeSig,
        });
      }

      // Return updated state
      const transitions = store.getIncidentTransitions(incidentId);
      const causalEdges = store.getCausalEdges(incidentId);
      const currentState: IncidentState = transitions.length > 0
        ? transitions[transitions.length - 1]!.toState
        : incident.state;

      apiSuccess(res, {
        incidentId: incident.incidentId,
        state: currentState,
        transitions: transitions.map(t => ({
          transitionId: t.transitionId,
          fromState: t.fromState,
          toState: t.toState,
          reason: t.reason,
          ts: t.ts,
        })),
        causalEdges: causalEdges.map(e => ({
          edgeId: e.edgeId,
          fromEventId: e.fromEventId,
          toEventId: e.toEventId,
          relationship: e.relationship,
          confidence: e.confidence,
        })),
      });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Could not update incident');
    } finally {
      ledger.close();
    }
    return true;
  }

  return false;
}
