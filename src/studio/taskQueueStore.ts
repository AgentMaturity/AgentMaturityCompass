/** The queue is an index over sealed, reserved audit sessions. A hint never authorizes a model or a tool. */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { permitRecord } from "../autonomy/workflowPermit.js";
import { MAX_REQUEST_SCAN_CHARS, protectedWalk } from "../dataflow/detectors.js";
import { verifyHexDigestAny } from "../crypto/keys.js";
import { createOperationalEvidenceVerifier, legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { evidenceWithOpenedMetadata, recomputeEventHash } from "../ledger/encryption/ledgerCipher.js";
import { fileSetup, fileProof, fileReview, verifyFileProof, inspectStoredFileProof, type FileVerdict } from "../attest/fileCheck.js";
import { checkReservation } from "../attest/replyCheckSchema.js";
import { checkKeys } from "../attest/replyLedger.js";
import { openLedger, type Ledger } from "../ledger/ledger.js";
import { claimTaskQueueSessionCapability, runImmediateTransaction, TASK_QUEUE_BINARY } from "../ledger/ledgerSessionTransactions.js";
import { verifySessionSealSignature } from "../persistence/sessionRecordVerification.js";
import { readEventPayload } from "../session/eventPayload.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { nativeTaskId, taskBodyHash } from "./nativeTaskDescriptors.js";
import { NATIVE_TASK_MAX_TEXT_BYTES, nativeTaskStartSchema } from "./nativeTaskInput.js";
import { STUDIO_QUEUE_STATES as states, NativeTaskServiceError, type NativeTaskStartRequest } from "./nativeTaskTypes.js";

const capability = claimTaskQueueSessionCapability();
export type QueueState = typeof states[number];
const outcomes: QueueState[] = ["VERIFIED", "NOT_VERIFIED", "NOT_CHECKABLE"];
const stops: QueueState[] = ["INTERRUPTED", "NEEDS_RECONCILE", "CANCELLING", "FAILED", "DEAD_LETTER"];
const progress: Partial<Record<QueueState, QueueState[]>> = {
  QUEUED: ["CLAIMED", "CANCELLING", "FAILED"],
  CLAIMED: ["RUNNING", ...stops, ...outcomes],
  RUNNING: ["QUEUED", "WAITING_APPROVAL", ...stops, ...outcomes],
  WAITING_APPROVAL: ["RUNNING", ...stops, ...outcomes],
  INTERRUPTED: ["CLAIMED", "NEEDS_RECONCILE", "CANCELLING", "DEAD_LETTER", "FAILED", ...outcomes],
  NEEDS_RECONCILE: ["CANCELLING", "FAILED"],
  CANCELLING: ["CANCELLED", "FAILED"]
};
export const queueTerminal = (state: QueueState): boolean => progress[state] === undefined;
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().nonnegative().safe();
const revision = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const draftAdmission = z.strictObject({
  role: z.enum(["parent", "first", "second"]), level: z.enum(["separate", "review-merge"]),
  reviewDigest: hex, policyDigest: hex, inputDigest: hex, children: z.tuple([hex, hex]).optional()
});
const draftStage = z.strictObject({ parent: z.string().min(1).max(4096).optional(), name: z.string().regex(/^amc-drafts-[a-zA-Z0-9]{6}$/), fingerprint: hex, mergeDigest: hex });
export interface DraftStop {
  sessionId: string | null;
  teardown: "sealed" | "released" | "not-started" | "unconfirmed";
  complete?: boolean;
}
const draftDelivery = z.strictObject({
  mergeDigest: hex, children: z.tuple([hex, hex]), replies: z.tuple([hex, hex]),
  combined: z.strictObject({ archiveSha256: hex, parentCommit: revision, commits: z.tuple([revision, revision]) }).optional()
});
export type DraftDelivery = z.infer<typeof draftDelivery>;
// A job stands in one signed row, so its words keep the size of a row.
const queuedStart = nativeTaskStartSchema.refine(input => Buffer.byteLength(input.prompt ?? "", "utf8") <= NATIVE_TASK_MAX_TEXT_BYTES);
const registration = z.strictObject({
  principalId: z.string().regex(/^session:LOCAL_USER:[^\s]{1,200}$/), input: queuedStart,
  parentTaskId: hex.nullable(), scheduleId: z.string().min(1).max(128).nullable(), occurrence: z.string().min(1).max(128).nullable(),
  draft: draftAdmission.optional(),
  workflow: z.strictObject({ definition: hex, configDigest: hex, ordinal: count.min(1).max(32), permit: permitRecord.optional(),
    followUpMs: count.min(60_000).max(12 * 3600_000).optional() }).optional()
});
const body = z.strictObject({
  format: z.literal("amc/task-queue/v1"), taskId: hex, workspaceId: z.string(), seq: count, previous: hex.nullable(),
  state: z.enum(states), attempt: count.max(3), ts: count, nextTs: count, claimId: z.string().uuid().nullable(),
  sessionId: z.string().min(1).max(200).nullable(), epoch: count.nullable(),
  reason: z.string().regex(/^[A-Z0-9_]{2,80}$/).nullable(),
  teardown: z.enum(["sealed", "released", "not-started", "unconfirmed"]).nullable(),
  admission: registration.optional(), stage: draftStage.optional(), delivery: draftDelivery.optional(), verifier: fileSetup.optional(), proof: fileProof.optional()
});
type Body = z.infer<typeof body>;
const queueAudit = (row: Body) => row.proof ? { auditType: "COMPLETION_VERDICT" } : { auditType: "NATIVE_TASK_QUEUE" };
type Admission = z.infer<typeof registration>;
export type QueueSource = Pick<Admission, "parentTaskId" | "scheduleId" | "occurrence" | "workflow">;
export interface QueueHead extends Omit<Body, "admission"> {
  readonly unlinked?: true;
  readonly admission: Admission;
  readonly acceptedId: string;
  readonly createdTs: number;
  readonly eventId: string;
  readonly digest: string;
}
type Update = Partial<Pick<Body, "reason" | "sessionId" | "epoch" | "nextTs" | "teardown" | "verifier" | "proof">>;
type VerdictView = Pick<FileVerdict, "role" | "scope" | "claimed" | "status" | "count"> & { fingerprint: string };
export type QueueView = Pick<Body, "state" | "attempt" | "reason" | "teardown" | "ts" | "epoch"> &
  { readonly eventId: string; readonly verdict?: VerdictView;
    /** A signed plan asked, and no person was there. */
    readonly plan?: true };
export function queueView({ state, attempt, reason, teardown, ts, epoch, eventId, verifier, proof, sessionId, unlinked }: QueueHead): QueueView {
  const view = { state, attempt, reason, teardown, ts, epoch, eventId };
  if (unlinked || !verifier || !proof || !sessionId) return view;
  const { role, scope, claimed, status, count } = verifyFileProof(verifier, proof, sessionId, ts);
  return { ...view, verdict: { role, scope, claimed, status, count, fingerprint: sha256Hex(verifier.verifierKeyPem) } };
}
function refuse(): never {
  throw new NativeTaskServiceError("QUEUE_EVIDENCE", 409, "Could not authenticate the task queue. Inspect the signed evidence before continuing.");
}
function assertFileCheck(workspace: string, old: QueueHead | null, row: Body, archived: boolean): boolean {
  if (row.verifier) {
    const setup = row.verifier;
    if (!old || old.state !== "CLAIMED" || old.verifier || !old.admission.input.validation || old.attempt !== 1 ||
        row.state !== "RUNNING" || setup.issuedAt < old.ts) refuse();
    checkKeys(workspace, setup);
    checkReservation(setup, sha256Hex(setup.verifierKeyPem), setup.artifactFingerprint, setup.monitorFingerprint,
      fileReview(row.taskId, old.acceptedId, row.claimId, old.admission.input.validation), row.ts);
  }
  if (row.state === "VERIFIED" && !row.proof) refuse();
  if (!row.proof) return false;
  if (!old?.verifier || !row.sessionId || row.attempt !== 1 || old.epoch !== row.epoch ||
      !["RUNNING", "WAITING_APPROVAL"].includes(old.state) || !["VERIFIED", "NOT_VERIFIED"].includes(row.state)) refuse();
  const check = archived ? inspectStoredFileProof : verifyFileProof;
  const report = check(old.verifier, row.proof, row.sessionId, row.ts);
  if (report.recordedAt < old.ts || (row.state === "VERIFIED") !== (report.status === "passed") ||
      report.count !== old.admission.input.validation?.checkIds.length) refuse();
  return !("actionEventIds" in report);
}

function assertChange(workspace: string, old: QueueHead | null, row: Body, archived = false): boolean {
  if (old === null) {
    const a = row.admission;
    if (a?.draft && (a.input.detached || a.input.tools !== "none" || a.input.maxSteps !== 1 || a.input.maxTokens !== 1024 ||
        a.workflow || a.scheduleId || a.occurrence || (a.draft.role === "parent") !== (a.parentTaskId === null) ||
        (!archived && (a.draft.role === "parent") !== !!a.draft.children))) refuse();
    if (!row.admission || (!a?.draft && !a?.input.detached) || row.seq || row.previous || row.state !== "QUEUED" || row.attempt || row.sessionId || row.claimId ||
      nativeTaskId(row.admission.principalId, row.admission.input.clientRequestId) !== row.taskId) refuse();
  } else {
    if (!progress[old.state]?.includes(row.state)) throw new NativeTaskServiceError("QUEUE_STATE", 409, "This queue transition is not allowed.");
    const claim = row.state === "CLAIMED";
    if (row.state === "QUEUED") {
      const workflow = old.admission.workflow;
      if (!workflow?.followUpMs || workflow.permit || workflow.ordinal !== 1 || !old.admission.scheduleId ||
        old.attempt !== 1 || !old.sessionId || old.admission.input.tools !== "none" || row.reason !== "FOLLOW_UP_AT" ||
        row.nextTs !== row.ts + workflow.followUpMs) refuse();
    }
    if (claim && row.ts < old.nextTs) refuse();
    if (row.admission || row.previous !== old.digest || row.seq !== old.seq + 1 || row.ts < old.ts ||
      row.attempt !== old.attempt + Number(claim) || (claim ? !row.claimId || row.claimId === old.claimId : row.claimId !== old.claimId) ||
      (old.sessionId && row.sessionId !== old.sessionId) || (old.epoch !== null && (row.epoch === null || row.epoch < old.epoch))) refuse();
  }
  const draft = old?.admission.draft;
  const isParent = draft?.role === "parent";
  if (row.stage && ((!archived && !row.stage.parent) || !isParent || !draft.children || draft.level !== "review-merge" || row.state !== "RUNNING" || old?.state !== "CLAIMED" ||
      row.sessionId || row.epoch)) refuse();
  if (draft && (old?.state === "QUEUED" ? row.state !== "CLAIMED" :
      !row.stage && row.state !== "FAILED" && row.state !== "NOT_CHECKABLE")) refuse();
  // The first preview sealed a delivery on the parent without a staging event. Only read
  // these old transitions after signature verification. They cannot authorize a new delivery.
  const historical = archived && isParent && !draft.children && old?.state === "CLAIMED" && !old.stage &&
    !row.stage && !row.sessionId && !row.epoch && (
      (row.teardown === "unconfirmed" && !row.delivery && row.state === "FAILED" && row.reason === "DRAFT_FAILED") ||
      (row.teardown === "sealed" && row.delivery && (
        (row.state === "FAILED" && row.reason === "MERGE_CONFLICT" && !row.delivery.combined) ||
        (row.state === "NOT_CHECKABLE" && row.reason === (row.delivery.combined ? "DRAFTS_COMBINED" : "DRAFTS_SEPARATE")))));
  if (isParent && (row.sessionId || (queueTerminal(row.state) && row.teardown !== "not-started" && !historical))) refuse();
  if (row.delivery && (!draft || draft.role !== "parent" || !queueTerminal(row.state) ||
      (row.delivery.combined && (draft.level !== "review-merge" || row.state !== "NOT_CHECKABLE" ||
        (!historical && old?.stage?.mergeDigest !== row.delivery.mergeDigest))))) refuse();
  const unlinked = assertFileCheck(workspace, old, row, archived);
  if (queueTerminal(row.state) !== (row.teardown !== null))
    throw new NativeTaskServiceError("QUEUE_TEARDOWN", 409, "A terminal task must record its teardown.");
  if (row.state === "RUNNING" && !row.stage && (!row.sessionId || !row.epoch) ||
      outcomes.includes(row.state) && !isParent && row.teardown !== "sealed") refuse();
  return unlinked;
}

function project(ledger: Ledger, head: QueueHead): void {
  const a = head.admission;
  ledger.db.prepare(`INSERT OR REPLACE INTO task_queue(task_id,session_id,agent_id,workspace_id,state,attempt_round,max_rounds,next_attempt_ts,
    claimed_epoch,parent_task_id,schedule_id,claim_id,acceptance_json,accepted_event_id,verdict_event_id,last_error,created_ts,updated_ts,
    head_seq,head_digest,head_event_id) VALUES(?,?,?,?,?,?,3,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(head.taskId, head.sessionId, a.input.agentId, head.workspaceId, head.state, head.attempt, head.nextTs, head.epoch, a.parentTaskId,
      a.scheduleId, a.occurrence ?? head.claimId, a.input.validation ? canonicalize(a.input.validation) : null, head.acceptedId,
      queueTerminal(head.state) ? head.eventId : null, head.reason, head.createdTs, head.ts, head.seq, head.digest, head.eventId);
}

const session = (taskId: string, seq: number | "*") => `task-queue-${taskId}-${seq}`;
function authenticate(ledger: Ledger, taskId: string, forAgent?: string,
    verifier?: ReturnType<typeof createOperationalEvidenceVerifier>): QueueHead | null {
  if (!hex.safeParse(taskId).success) refuse();
  const { workspace, db } = ledger, pattern = session(taskId, "*");
  // Count sessions too. Losing only an event (or only the index) must never rewind a task.
  const events = db.prepare("SELECT * FROM evidence_events WHERE session_id GLOB ? ORDER BY rowid LIMIT 257").all(pattern) as EvidenceEvent[];
  const count = db.prepare("SELECT count(*) n FROM sessions WHERE session_id GLOB ?").get(pattern) as { n: number };
  if (events.length !== count.n || events.length > 256) refuse();
  if (!events.length) return forAgent === undefined ? null : refuse();
  const keys = legacyLedgerRowKeys(workspace);
  if ((verifier ?? createOperationalEvidenceVerifier(workspace, { ledger }))(events).length) refuse();
  let head: QueueHead | null = null;
  for (const [seq, event] of events.entries()) {
    const id = session(taskId, seq), record = ledger.getSessionById(id);
    const errors: string[] = [];
    if (event.session_id !== id || event.event_type !== "audit" || record?.binary_path !== TASK_QUEUE_BINARY || record.ended_ts == null ||
      !record.session_seal_sig || record.session_final_event_hash !== event.event_hash ||
      !verifySessionSealSignature(id, event.event_hash, record.session_seal_sig, keys) ||
      recomputeEventHash(workspace, event, errors) !== event.event_hash || errors.length ||
      !verifyHexDigestAny(event.event_hash, event.writer_sig, keys)) refuse();
    const payload = readEventPayload(workspace, event, { maxBytes: 128 * 1024 });
    if (payload.status !== "ok" || sha256Hex(payload.bytes) !== event.payload_sha256) refuse();
    const bytes = payload.bytes.toString("utf8"), row = body.parse(JSON.parse(bytes));
    const meta = JSON.parse(evidenceWithOpenedMetadata(workspace, event).meta_json) as Record<string, unknown>;
    if (row.taskId !== taskId || row.workspaceId !== workspaceIdFromDirectory(workspace) || row.seq !== seq || row.ts !== event.ts ||
      meta.auditType !== queueAudit(row).auditType || meta.taskId !== taskId || meta.seq !== seq || meta.source !== TASK_QUEUE_BINARY ||
      meta.trustTier !== "SELF_REPORTED" || canonicalize(row) !== bytes) refuse();
    const unlinked = assertChange(workspace, head, row, true);
    // Scope a report by the signed admission, never by the mutable queue index.
    if (seq === 0 && forAgent !== undefined && row.admission?.input.agentId !== forAgent) return null;
    head = mergeHead(head, row, event);
    if (unlinked) head = { ...head, unlinked: true, state: "NOT_VERIFIED", reason: "UNLINKED_VERDICT" };
  }
  return head;
}

/** A null result here means the authenticated request was for a different agent. */
export function queueForReport(ledger: Ledger, taskId: string, agentId: string): QueueHead | null {
  return authenticate(ledger, taskId, agentId);
}

function mergeHead(prior: QueueHead | null, row: Body, event: EvidenceEvent): QueueHead {
  return { ...row, ...(prior?.verifier ? { verifier: prior.verifier } : {}), admission: row.admission ?? prior!.admission, eventId: event.id, digest: event.payload_sha256,
    acceptedId: prior?.acceptedId ?? event.id, createdTs: prior?.createdTs ?? row.ts };
}

function append(ledger: Ledger, old: QueueHead | null, row: Body): QueueHead {
  assertChange(ledger.workspace, old, row);
  const id = session(row.taskId, row.seq);
  ledger.startSession({ sessionId: id, runtime: "unknown", binaryPath: TASK_QUEUE_BINARY, binarySha256: TASK_QUEUE_BINARY, capability });
  ledger.appendEvidence({ sessionId: id, runtime: "unknown", eventType: "audit", ts: row.ts, payload: canonicalize(row), inline: true,
    meta: { source: TASK_QUEUE_BINARY, ...queueAudit(row), taskId: row.taskId, seq: row.seq,
      trustTier: "SELF_REPORTED", claimKind: "self_reported" } });
  ledger.sealSession(id);
  const current = authenticate(ledger, row.taskId);
  if (!current || current.seq !== row.seq) refuse();
  project(ledger, current);
  return current;
}

/** A durable instruction is committed before the session redactor can run. Reject detected private input before that write. */
export function assertQueueText(input: NativeTaskStartRequest): void {
  try {
    const walk = protectedWalk({ budget: MAX_REQUEST_SCAN_CHARS });
    walk.text(input.prompt ?? "");
    if (input.model) walk.text(input.model);
    if (!walk.findings.length && input.prompt && !input.input) return;
  } catch { /* Never return a detector error containing submitted text. */ }
  throw new NativeTaskServiceError("DETACHED_REFUSED", 403,
    "Use a short fictional example without secrets or personal details. Studio could not confirm that this text was suitable for the queue.");
}

export function taskQueue(workspace: string) {
  function using<T>(write: boolean, operation: (ledger: Ledger) => T): T {
    const ledger = openLedger(workspace, { readonly: !write });
    try {
      if (write && (process.env.AMC_NO_SIGN === "1" || process.env.AMC_EVALUATED_AGENT === "1" ||
        Number(ledger.db.pragma("synchronous", { simple: true })) < 2)) refuse();
      if (!write) return ledger.db.transaction(() => operation(ledger))();
      return runImmediateTransaction(ledger.db, () => {
        // A signed task prefix alone cannot rule out the loss of a later stop. Check the surrounding
        // chain under the same SQLite writer lock as every repair, claim and transition.
        if (ledger.db.prepare("SELECT 1 FROM (SELECT prev_event_hash, lag(event_hash,1,'GENESIS') OVER (ORDER BY rowid) AS predecessor FROM evidence_events) WHERE prev_event_hash IS NOT predecessor LIMIT 1").get()) refuse();
        return operation(ledger);
      });
    } catch (error) {
      if (error instanceof NativeTaskServiceError) throw error;
      refuse();
    } finally { ledger.close(); }
  }
  function admit(ledger: Ledger, principalId: string, input: NativeTaskStartRequest,
      source?: QueueSource & { draft?: z.infer<typeof draftAdmission> }): QueueHead {
    const admission = registration.parse({ principalId, input, parentTaskId: null, scheduleId: null, occurrence: null, ...source });
    const taskId = nativeTaskId(principalId, input.clientRequestId), old = authenticate(ledger, taskId);
    if (old) {
      if (taskBodyHash(old.admission) !== taskBodyHash(admission)) throw new NativeTaskServiceError("REQUEST_CONFLICT", 409, "This ID belongs to a different task.");
      return old;
    }
    const ts = Date.now();
    return append(ledger, null, body.parse({ format: "amc/task-queue/v1", taskId, workspaceId: workspaceIdFromDirectory(workspace),
      seq: 0, previous: null, state: "QUEUED", ts, nextTs: ts, claimId: null, attempt: 0, sessionId: null,
      epoch: null, reason: null, teardown: null, admission }));
  }
  function advance(ledger: Ledger, expected: QueueHead, state: QueueState, patch: Update & { delivery?: DraftDelivery; stage?: z.infer<typeof draftStage> } = {}): QueueHead {
    const old = authenticate(ledger, expected.taskId);
    if (!old || old.digest !== expected.digest) throw new NativeTaskServiceError("QUEUE_CHANGED", 409, "Task ownership or state changed. Refresh before continuing.");
    const ts = Math.max(Date.now(), old.ts), claim = state === "CLAIMED";
    return append(ledger, old, body.parse({ format: old.format, taskId: old.taskId, workspaceId: old.workspaceId,
      seq: old.seq + 1, previous: old.digest, state, ts, nextTs: ts, claimId: claim ? randomUUID() : old.claimId,
      attempt: old.attempt + Number(claim), sessionId: old.sessionId, epoch: old.epoch, reason: null, teardown: null, ...patch,
      ...(state === "QUEUED" ? { nextTs: ts + (old.admission.workflow?.followUpMs ?? 0) } : {}) }));
  }
  return {
    series(taskIds: readonly string[]): QueueHead[] {
      if (taskIds.length > 32) refuse();
      return using(false, ledger => {
        const verify = createOperationalEvidenceVerifier(workspace, { ledger });
        const heads: QueueHead[] = [];
        for (const id of taskIds) {
          const head = authenticate(ledger, id, undefined, verify);
          if (!head) break;
          heads.push(head);
        }
        return heads;
      });
    },
    /** The tasks that ended at `since` or later. The index only finds them; each one counts by its signed rows. */
    ended(since: number): QueueHead[] {
      return using(false, ledger => {
        const rows = (ledger.db.prepare("SELECT task_id, state FROM task_queue WHERE updated_ts >= ?").all(since) as { task_id: string; state: QueueState }[]).filter(row => queueTerminal(row.state));
        const verify = rows.length ? createOperationalEvidenceVerifier(workspace, { ledger }) : undefined;
        return rows.flatMap(row => authenticate(ledger, row.task_id, undefined, verify) ?? []).filter(head => queueTerminal(head.state) && head.ts >= since);
      });
    },
    read(taskId: string, repair = false): QueueHead | null {
      return using(repair, ledger => {
        const head = authenticate(ledger, taskId);
        if (repair && head) project(ledger, head);
        return head;
      });
    },
    accept(principalId: string, input: NativeTaskStartRequest, source?: QueueSource): QueueHead {
      assertQueueText(input);
      return using(true, ledger => admit(ledger, principalId, input, source));
    },
    advance(expected: QueueHead, state: QueueState, patch: Update = {}): QueueHead {
      if (expected.admission.draft) refuse();
      return using(true, ledger => advance(ledger, expected, state, patch));
    },
    /** Reserve the parent and both single-use child IDs under one writer lock. No detached worker owns these. */
    claimDrafts(principalId: string, inputs: readonly NativeTaskStartRequest[], approval: Pick<z.infer<typeof draftAdmission>, "reviewDigest" | "policyDigest" | "level">) {
      if (inputs.length !== 3 || inputs.some(input => input.agentId !== inputs[0]!.agentId)) refuse();
      // Keep only the commitment in this audit stream. Each native trial owns its one transcript.
      const records = inputs.map(({ clientRequestId, agentId, provider, model, tools, maxSteps, maxTokens }, index) => ({
        clientRequestId, agentId, provider, ...(model ? { model } : {}), tools, maxSteps, maxTokens,
        prompt: ["Two reviewed drafts.", "First reviewed example.", "Second reviewed example."][index]!
      }));
      records.forEach(assertQueueText);
      const [parent, ...children] = inputs.map(input => nativeTaskId(principalId, input.clientRequestId));
      if (!parent || new Set([parent, ...children]).size !== 3) refuse();
      return using(true, ledger => records.map((input, i) => {
        const role = (["parent", "first", "second"] as const)[i]!;
        const head = admit(ledger, principalId, input, { parentTaskId: i ? parent : null, scheduleId: null,
          occurrence: null, draft: { ...approval, role, inputDigest: taskBodyHash(inputs[i]),
            ...(i ? {} : { children: [children[0]!, children[1]!] }) } });
        if (head.seq !== 0) throw new NativeTaskServiceError("DRAFT_RESERVED", 409, "These drafts already started. Open their results.");
        return advance(ledger, head, "CLAIMED");
      }));
    },
    /** Rebuild missing or inconsistent draft entries once on startup. The index cannot tell
     * us which admissions survived. Reading sealed history also works with no task_queue rows. */
    repairDraftIndex(): void {
      const repair = using(false, ledger => {
        const ids = ledger.db.prepare("SELECT session_id FROM sessions WHERE session_id GLOB 'task-queue-*-0' AND binary_path=?")
          .all(TASK_QUEUE_BINARY) as { session_id: string }[];
        if (!ids.length) return [];
        const consistent = ledger.db.prepare(`SELECT 1 FROM task_queue WHERE task_id=? AND head_digest=? AND state=?
          AND parent_task_id IS ? AND session_id IS ? AND schedule_id IS NULL AND updated_ts=?`);
        const verify = createOperationalEvidenceVerifier(workspace, { ledger });
        const changes: string[] = [];
        for (const { session_id } of ids) {
          const id = session_id.slice("task-queue-".length, -2);
          const head = authenticate(ledger, id, undefined, verify);
          if (head?.admission.draft && !consistent.get(id, head.digest, head.state, head.admission.parentTaskId, head.sessionId, head.ts))
            changes.push(id);
        }
        return changes;
      });
      if (repair.length) using(true, ledger => {
        const verify = createOperationalEvidenceVerifier(workspace, { ledger });
        for (const id of repair) {
          const head = authenticate(ledger, id, undefined, verify);
          if (!head?.admission.draft) refuse();
          project(ledger, head);
        }
      });
    },
    /** The index only locates candidates. Read all three signed heads before cleanup. */
    oldDraftParents(before: number): string[] {
      return using(false, ledger => {
        const rows = ledger.db.prepare(`SELECT task_id FROM task_queue WHERE parent_task_id IS NULL AND session_id IS NULL
          AND schedule_id IS NULL AND state IN ('CLAIMED','RUNNING') AND updated_ts<=? ORDER BY updated_ts`).all(before) as { task_id: string }[];
        return rows.map(row => row.task_id);
      });
    },
    stageDrafts(parent: QueueHead, stage: z.infer<typeof draftStage>) {
      if (parent.admission.draft?.role !== "parent" || !parent.admission.draft.children) refuse();
      return using(true, ledger => advance(ledger, parent, "RUNNING", { stage }));
    },
    stopDrafts(heads: readonly QueueHead[], reason: "DRAFT_FAILED" | "REVIEW_EXPIRED", stops: readonly DraftStop[]) {
      assertDraftPair(heads);
      if (stops.length !== 2) refuse();
      return using(true, ledger => heads.map((head, i) => {
        if (!i) return advance(ledger, head, "FAILED", { reason, teardown: "not-started" });
        const { sessionId, teardown, complete } = stops[i - 1]!;
        if (complete && (!sessionId || teardown !== "sealed")) refuse();
        return advance(ledger, head, complete ? "NOT_CHECKABLE" : "FAILED", { sessionId, teardown,
          reason: complete ? "DRAFT_RECORDED" : teardown === "not-started" ? "DRAFT_NOT_STARTED" : "DRAFT_INTERRUPTED" });
      }));
    },
    /** Finish all three or none. The parent never runs a session. A conflict cannot invalidate a recorded reply. */
    finishDrafts(heads: readonly QueueHead[], outcome: "COMBINED" | "SEPARATE" | "MERGE_CONFLICT",
        evidence: { sessionIds: [string, string]; delivery: DraftDelivery }) {
      assertDraftPair(heads);
      if (!heads[0]!.admission.draft?.children) refuse();
      const { sessionIds, delivery } = evidence;
      const blocked = outcome === "MERGE_CONFLICT";
      if (delivery.children.some((id, i) => id !== heads[i + 1]!.taskId) || sessionIds[0] === sessionIds[1] ||
          !!delivery.combined !== (outcome === "COMBINED") ||
          (outcome === "SEPARATE" ? heads[0]!.stage : heads[0]!.stage?.mergeDigest !== delivery.mergeDigest)) refuse();
      return using(true, ledger => heads.map((head, index) => index
        ? advance(ledger, head, "NOT_CHECKABLE", { reason: "DRAFT_" + (blocked ? "SEPARATE" : outcome),
          teardown: "sealed", sessionId: sessionIds[index - 1]! })
        : advance(ledger, head, blocked ? "FAILED" : "NOT_CHECKABLE",
          { reason: blocked ? outcome : "DRAFTS_" + outcome, teardown: "not-started", delivery })));
    }
  };
}

export function draftChildId(parent: string, index: number) {
  const h = sha256Hex("amc/child-draft/v1/" + parent + "/" + index);
  return [h.slice(0, 8), h.slice(8, 12), "4" + h.slice(13, 16), "b" + h.slice(17, 20), h.slice(20, 32)].join("-");
}

/** Older draft requests derived the child IDs from the parent's signed request key. */
export function draftChildren(parent: QueueHead): string[] {
  const { draft, principalId, input } = parent.admission;
  if (draft?.role !== "parent") refuse();
  return draft.children ?? [0, 1].map(i => nativeTaskId(principalId, draftChildId(input.clientRequestId, i)));
}

export function assertDraftPair(heads: readonly QueueHead[]) {
  const parent = heads[0], approval = parent?.admission.draft;
  if (!parent || !approval || heads.length !== 3) refuse();
  const children = draftChildren(parent);
  if (heads.some((h, i) =>
      h.state !== (!i && h.stage ? "RUNNING" : "CLAIMED") || h.admission.draft?.role !== ["parent", "first", "second"][i] ||
      h.admission.draft?.reviewDigest !== approval.reviewDigest || h.admission.principalId !== parent.admission.principalId ||
      h.admission.draft.policyDigest !== approval.policyDigest || h.admission.draft.level !== approval.level ||
      h.admission.input.agentId !== parent.admission.input.agentId ||
      h.admission.parentTaskId !== (i ? parent.taskId : null) || (i > 0 && children[i - 1] !== h.taskId))) refuse();
}
