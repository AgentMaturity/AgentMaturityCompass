import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import type Database from "better-sqlite3";
import { verifyHexDigest, verifyHexDigestAny } from "../crypto/keys.js";
import type { IncidentStoreInstance } from "../incidents/incidentStore.js";
import type { Incident, IncidentTransition } from "../incidents/incidentTypes.js";
import { getPurposeKeyHistory, getSigningPublicKeyPem } from "../keys/signingKeys.js";
import { recomputeEventHash } from "../ledger/encryption/ledgerCipher.js";
import type { AppendEvidenceResult, Ledger } from "../ledger/ledger.js";
import { verifyLiveSessionSeal } from "../session/liveSessionSealVerification.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

type NativeEvent = "GUARD_DENIED" | "VERIFICATION_FAILED" | "UPDATE_POLICY_REFUSED";
type IncidentEvent = "INCIDENT_CREATED" | "INCIDENT_CLOSED";
const passportFailure = "PASSPORT_VERIFICATION_FAILED";
type SourceEvent = NativeEvent | IncidentEvent | typeof passportFailure;

function configured(workspace: string): boolean {
  return existsSync(join(workspace, ".amc", "integrations.yaml"));
}

/** Record in its own signed session. The original native turn or incident remains untouched. */
export async function recordEnqueueFailure(workspace: string, eventName: SourceEvent | "APPROVAL_REQUEST_CREATED" | "PROJECT_WAITING" | "WORKSPACE_STOPPED" | "AGENT_QUIET" | "ANSWER_READY"): Promise<void> {
  try {
    const { openLedger } = await import("../ledger/ledger.js");
    if (process.env.AMC_NO_SIGN === "1") throw new Error("Signed connector evidence is unavailable.");
    const ledger = openLedger(workspace);
    try {
      const sessionId = `connector-publication-${randomUUID()}`;
      ledger.startSession({ sessionId, runtime: "amc", binaryPath: "amc-integrations", binarySha256: sha256Hex("amc-integrations") });
      ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "audit", inline: true, payload: "",
        meta: { kind: "integration-enqueue-failed", eventName, trustTier: "OBSERVED" } });
      ledger.sealSession(sessionId);
    } finally {
      ledger.close();
    }
  } catch {
    process.emitWarning("The connector enqueue failure could not be written to signed evidence.", "AmcConnectorEvidenceWarning");
  }
  process.emitWarning(`Could not queue the connector notification for ${eventName}.`, "AmcConnectorPublicationWarning");
}

const queueing = new Set<Promise<void>>();

function handOver(message: Promise<void>): void {
  const queued: Promise<void> = message.finally(() => queueing.delete(queued));
  queueing.add(queued);
}

/** Ends when every message handed over so far is in the queue, or its failure is recorded. A command that exits by itself waits for it. */
export async function connectorMessagesQueued(): Promise<void> {
  await Promise.all(queueing);
}

function publish(workspace: string, agentId: string, eventName: SourceEvent, details: Record<string, unknown>, trigger?: string): void {
  if (process.env.AMC_NO_SIGN === "1" || !configured(workspace)) return;
  handOver(import("./integrationDispatcher.js")
    .then(async ({ enqueueConnectorIntegrationEvent }) => {
      const stopIncident = trigger?.startsWith("kill_switch:") &&
        (await import("./connectionNotices.js")).isWorkspaceStopIncident(workspace, trigger);
      await enqueueConnectorIntegrationEvent({ workspace, agentId, eventName, stopIncident: !!stopIncident,
        summary: "AMC signed a source event.", details });
    })
    .catch(() => recordEnqueueFailure(workspace, eventName)));
}

/** Slack and plain webhooks hear only what is sent to them; the connectors hear of a signed incident by themselves (above). */
export function tellWebhooks(workspace: string, agentId: string, eventName: IncidentEvent, summary: string, incidentId: string): void {
  if (!configured(workspace)) return;
  handOver(import("./integrationDispatcher.js")
    .then(async ({ dispatchIntegrationEvent }) => { await dispatchIntegrationEvent({ workspace, agentId, eventName, summary, details: { incidentId } }); })
    .catch(() => undefined)); // The queue keeps what could not be sent, and publish() records a file of channels that is refused.
}

/** The original writer's return value and error behavior are preserved. */
export function publishNativeConnectorEvidence<T>(
  workspace: string, agentId: string, eventName: NativeEvent | null, committed: T,
  details: { status: "DENIED" | "FAILED" | "REFUSED"; actionClass?: string | null }
): T {
  if (eventName === null || typeof committed !== "object" || committed === null) return committed;
  const ref = committed as { eventId?: unknown; id?: unknown; eventHash?: unknown; writerSig?: unknown };
  const eventId = ref.eventId ?? ref.id;
  if (ref.writerSig === "unsigned" || typeof eventId !== "string" || typeof ref.eventHash !== "string") return committed;
  publish(workspace, agentId, eventName, { eventId, eventHash: ref.eventHash, ...details });
  return committed;
}

/** Authenticate the sealed Studio audit before using its classification. */
export function publishStudioPassportFailure(ledger: Ledger, sessionId: string, committed: AppendEvidenceResult): void {
  const { workspace } = ledger;
  if (committed.writerSig === "unsigned" || ledger.db.inTransaction || !configured(workspace)) return;
  try {
    const row = ledger.getEventById(committed.id);
    const session = ledger.getSessionById(sessionId);
    const errors: string[] = [];
    if (row?.event_type !== "audit" || row.session_id !== sessionId || row.event_hash !== committed.eventHash
        || row.payload_sha256 !== committed.payloadSha256 || row.writer_sig !== committed.writerSig
        || session?.session_id !== sessionId || session.session_final_event_hash !== row.event_hash || !session.session_seal_sig
        || recomputeEventHash(null, row, errors) !== row.event_hash || errors.length !== 0) {
      throw new Error("Studio passport audit commitment does not match the sealed record.");
    }
    const key = getSigningPublicKeyPem(workspace, "ledger-row");
    if (!verifyHexDigest(row.event_hash, row.writer_sig, key) ||
        !verifyLiveSessionSeal(session, row.event_hash, [key], { workspace, backend: "sqlite" })) {
      throw new Error("Studio passport audit signature refused.");
    }
    const meta = JSON.parse(row.meta_json);
    if (meta.auditType !== passportFailure || meta.ok !== false) return;
    const agentId = typeof meta.agentId === "string" ? meta.agentId : "system";
    publish(workspace, agentId, passportFailure, { eventId: row.id, eventHash: row.event_hash, status: "FAILED" });
  } catch {
    void recordEnqueueFailure(workspace, passportFailure);
  }
}

/** The actual signed SQLite writer. An unsigned, in-memory or snapshot store never queues an incident. */
function incidentWorkspace(db: Database.Database): string | null {
  if (process.env.AMC_NO_SIGN === "1" || db.inTransaction || !isAbsolute(db.name)
      || basename(db.name) !== "evidence.sqlite" || basename(dirname(db.name)) !== ".amc") return null;
  const workspace = dirname(dirname(db.name));
  const physicalWorkspace = realpathSync(workspace);
  return realpathSync(db.name) === join(physicalWorkspace, ".amc", "evidence.sqlite") ? physicalWorkspace : null;
}

function afterIncidentWrite(db: Database.Database, eventName: IncidentEvent,
  build: (workspace: string) => { agentId: string; trigger?: string; details: Record<string, unknown> } | null): void {
  let workspace: string | null = null;
  try {
    workspace = incidentWorkspace(db);
    if (workspace === null || !configured(workspace)) return;
    const metadata = build(workspace);
    if (metadata !== null) publish(workspace, metadata.agentId, eventName, metadata.details, metadata.trigger);
  } catch {
    if (workspace !== null) void recordEnqueueFailure(workspace, eventName);
    else process.emitWarning("Could not identify the signed incident store for its connector notification.", "AmcConnectorPublicationWarning");
  }
}

type IncidentHasher = (incident: Incident) => string;
type IncidentVerifier = (workspace: string, incident: Incident, keys: string[]) => boolean;

function authenticIncident(workspace: string, incident: Incident, hash: IncidentHasher, verify: IncidentVerifier, keys: string[]): boolean {
  return incident.incident_hash === hash(incident)
    && (verify(workspace, incident, keys) || verifyHexDigestAny(incident.incident_hash, incident.signature, keys));
}

export function incidentTransitionDigest(transition: IncidentTransition): string {
  return sha256Hex(canonicalize({ transition_id: transition.transitionId, incident_id: transition.incidentId,
    from_state: transition.fromState, to_state: transition.toState, reason: transition.reason, ts: transition.ts }));
}

/** All signed SQLite incident writes use this store. Only successful open and close writes notify. */
export function withIncidentConnectorPublication(db: Database.Database, store: IncidentStoreInstance,
  hash: IncidentHasher, verify: IncidentVerifier): IncidentStoreInstance {
  return { ...store,
    insertIncident(incident) {
      store.insertIncident(incident);
      if (incident.state !== "OPEN") return;
      afterIncidentWrite(db, "INCIDENT_CREATED", workspace => {
        const keys = getPurposeKeyHistory(workspace, "ledger-row");
        if (!authenticIncident(workspace, incident, hash, verify, keys)) throw new Error("Incident signature refused.");
        return { agentId: incident.agentId, trigger: incident.triggerId, details: { incidentId: incident.incidentId, incidentHash: incident.incident_hash,
          status: incident.state, severity: incident.severity } };
      });
    },
    insertIncidentTransition(transition) {
      store.insertIncidentTransition(transition);
      if (transition.toState !== "RESOLVED" || transition.fromState === "RESOLVED" || transition.fromState === "POSTMORTEM") return;
      afterIncidentWrite(db, "INCIDENT_CLOSED", workspace => {
        const incident = store.getIncident(transition.incidentId);
        const eventHash = incidentTransitionDigest(transition);
        const keys = getPurposeKeyHistory(workspace, "ledger-row");
        if (incident === null || !authenticIncident(workspace, incident, hash, verify, keys)
          || !verifyHexDigestAny(eventHash, transition.signature, keys)) throw new Error("Incident transition signature refused.");
        return { agentId: incident.agentId, details: { eventId: transition.transitionId, eventHash, incidentId: transition.incidentId,
          status: transition.toState, severity: incident.severity } };
      });
    }
  };
}
