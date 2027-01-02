import { listApprovalDecisions, loadApprovalRequestRecord } from "../approvals/approvalChainStore.js";
import { isApprovalInitiator } from "../approvals/approvalQuorum.js";
import { eventMeta } from "../claims/evidenceProvenance.js";
import { loadOpsPolicy } from "../ops/policy.js";
import { killSwitchStatus } from "../runtime/killSwitch.js";
import { readEventPayload } from "../session/eventPayload.js";
import { readPersonWords } from "../session/spill/spillInput.js";
import type { EvidenceEvent } from "../types.js";
import { opened, type RecordReader } from "./recordList.js";
import { changesInWords, settingNote } from "./settingNote.js";
import { name, object, accountEvent, type Fields } from "./recordWords.js";
import { verifyHexDigest } from "../crypto/keys.js";
import { localLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { sha256Hex } from "../utils/hash.js";

type StoredRow = EvidenceEvent & { rowid: number };
export interface RecordWindow {
  row: StoredRow;
  before?: StoredRow;
  after?: StoredRow;
}

export function recordWindow(reader: RecordReader, id: string): RecordWindow | null {
  const db = reader.ledger.db;
  const row = db.prepare("SELECT rowid,* FROM evidence_events WHERE id=?").get(id) as StoredRow | undefined;
  if (!row) return null;
  return { row,
    before: db.prepare("SELECT rowid,* FROM evidence_events WHERE rowid<? ORDER BY rowid DESC LIMIT 1").get(row.rowid) as StoredRow | undefined,
    after: db.prepare("SELECT rowid,* FROM evidence_events WHERE rowid>? ORDER BY rowid LIMIT 1").get(row.rowid) as StoredRow | undefined };
}

type Description = ReturnType<RecordReader["describe"]>;
type Neighbour = Pick<Description, "id" | "at" | "strength" | "sentence">;
interface RecordDetail {
  record: Description;
  facts: { name: string; value: string }[];
  before: Neighbour | null;
  after: Neighbour | null;
  signed: boolean;
  signingKey: string | null;
  stored: Pick<EvidenceEvent, "id" | "ts" | "event_type" | "payload_sha256" | "prev_event_hash" | "event_hash" | "writer_sig">;
  text: "kept" | "removed" | "locked" | "missing" | "changed";
  words?: string;
  metadata?: Fields;
}

function factsFor(reader: RecordReader, row: StoredRow, record: Description, meta: Fields, content: Fields, words: string): RecordDetail["facts"] {
  const facts: RecordDetail["facts"] = [];
  function add(label: string, value: unknown) {
    const text = typeof value === "number" ? String(value) : name(value);
    if (text) facts.push({ name: label, value: text });
  }
  add("Who", record.who);
  add("Agent", record.agentName);
  const type = record.type;
  if (type === "SETTINGS_CHANGED") {
    const note = settingNote(words);
    if (note === null) return facts;
    facts.push(...changesInWords(note));
    if (reader.canReadContent(type)) add("Where", note.through === "terminal" ? "In a terminal" : "In the browser");
    add("File", note.file);
    return facts;
  }
  if (accountEvent(type)) {
    if (reader.owner) { add("Account", meta.username); add("Change", meta.action); add("Stage", meta.stage); }
    return facts;
  }
  if (record.kind === "decision" || record.kind === "action") {
    add("Tool", meta.toolName);
    add("Action", meta.actionClass);
    add("Result", meta.outcome);
    add("Decision", meta.decision ?? meta.answer);
    add("Mode", meta.effectiveMode ?? meta.mode);
    add("Request", meta.approvalRequestId);
    add("Rule", meta.denialGuard);
    add("Ran without a question", meta.signedRule);
    add("Refused at", meta.denialStage);
    const approvalRequestId = name(meta.approvalRequestId);
    if (approvalRequestId && record.agentId) {
      try {
        const request = loadApprovalRequestRecord({ workspace: reader.workspace, agentId: record.agentId, approvalRequestId });
        add("Who can decide", request.rolesAllowed.join(", "));
        add("Approvals needed", request.requiredApprovals);
        add("Expires", new Date(request.expiresTs).toJSON());
        if (!meta.actionClass) add("Action", request.actionClass);
        const yes = listApprovalDecisions({ workspace: reader.workspace, agentId: record.agentId, approvalRequestId }).filter(({ decision }) => decision !== "DENY");
        if (yes.some((decision) => isApprovalInitiator(request, decision))) add("Asked by", "The same person asked and said yes.");
      } catch { /* A missing or unsigned request supplies no facts. */ }
    }
  }
  if (type === "tool/result" || type === "tool/call") {
    const others = reader.ledger.db.prepare(`SELECT id,meta_json FROM evidence_events WHERE session_id=?
      AND event_type=? ORDER BY rowid`).iterate(row.session_id, type === "tool/result" ? "tool/call" : "tool/result");
    for (const candidate of others) {
      const pair = eventMeta(opened(reader.workspace, candidate as StoredRow));
      if (!meta.toolCallId || pair.toolCallId !== meta.toolCallId || pair.turn !== meta.turn || pair.step !== meta.step) continue;
      if (type === "tool/result") add("Tool", pair.toolName);
      else add("Result", pair.outcome);
      break;
    }
  }
  if (type === "A4_STATE" && reader.canReadContent(type)) {
    add("Project", meta.projectId);
    add("Step", meta.a4Kind);
    add("Stage", meta.stage);
    add("Revision", meta.revisionNo);
  }
  if (type === "FLEET_AGENT_FROZEN" || type === "FLEET_AGENT_FREEZE_LIFTED") {
    add("Reason", content.reason);
    add("Report", content.incidentId);
  }
  if (type === "KILL_SWITCH_ACTIVATED" || type === "KILL_SWITCH_RELEASED") {
    add("Stop", meta.killId);
    add("Report", meta.incidentId);
    let activation = meta;
    if (type === "KILL_SWITCH_RELEASED" && name(meta.killId)) {
      const candidates = reader.ledger.db.prepare(`SELECT id,meta_json FROM evidence_events
        WHERE event_type='audit' AND json_valid(meta_json) AND json_extract(meta_json,'$.auditType')='KILL_SWITCH_ACTIVATED'
        AND rowid<? ORDER BY rowid DESC`).iterate(row.rowid);
      for (const candidate of candidates) {
        const earlier = eventMeta(opened(reader.workspace, candidate as StoredRow));
        if (earlier.killId === meta.killId) { activation = earlier; break; }
      }
    }
    add("Scope", object(activation.scope).kind);
    add("Applies to", object(activation.scope).id);
    add("Mode", activation.mode);
    if (type === "KILL_SWITCH_ACTIVATED") {
      const stop = killSwitchStatus(reader.workspace).kills.find(k => k.killId === meta.killId);
      add("Reason", stop?.reason);
    }
  }
  if (type === "PRACTICE_V1") add("Step", meta.phase);
  if (type === "ASSURANCE_RUN_COMPLETED") { add("Run", meta.runId); add("Result", meta.status); add("Score", meta.score); }
  if (type === "REASONING_MEMORY_REVIEW") add("Memory", meta.subjectId);
  if (type === "POLICY_PACK_APPLIED" || type === "HUMAN_POLICY_PACK_APPLY") add("Rules", meta.packId);
  const { header } = reader.session(row);
  if (header.providerId === "stub") add("AI", "None. No AI ran.");
  else { add("AI company", header.providerId); add("Model", header.model); }
  add("Turn", object(meta.amcSession).turn ?? meta.turn);
  add("Step number", object(meta.amcSession).step ?? meta.step);
  return facts;
}

/** The fingerprint of the key that signed this record. Null when no key of this workspace did. */
function signerOf(workspace: string, row: StoredRow): string | null {
  try {
    const signer = localLedgerRowKeys(workspace).find(key => verifyHexDigest(row.event_hash, row.writer_sig, key));
    return signer === undefined ? null : sha256Hex(signer);
  } catch { return null; }
}

export function describeRecord(reader: RecordReader, window: RecordWindow): RecordDetail {
  const { row } = window;
  const { id, ts, event_type, payload_sha256, prev_event_hash, event_hash, writer_sig } = row;
  const neighbour = (other?: StoredRow): Neighbour | null => {
    if (!other) return null;
    const item = reader.describe(opened(reader.workspace, other));
    return { id: item.id, at: item.at, sentence: item.sentence, strength: item.strength };
  };
  const openedRow = opened(reader.workspace, row);
  const record = reader.describe(openedRow);
  const meta = eventMeta(openedRow);
  const read = readEventPayload(reader.workspace, row, { maxBytes: loadOpsPolicy(reader.workspace).opsPolicy.retention.maxBlobBytes });
  const tooLong = read.status === "missing" && read.reason === "payload-too-large";
  const text = read.status === "ok" || tooLong ? "kept" : read.status === "pruned" ? "removed"
    : read.status === "tampered" ? "changed" : read.reason === "payload-key-unavailable" ? "locked" : "missing";
  const allowed = reader.canReadContent(record.type);
  const whole = read.status === "ok" && record.type === "user/message" ? readPersonWords(reader.workspace, row, undefined, read) : read;
  const words = whole.status === "ok" && whole.bytes.length ? whole.bytes.toString("utf8") : undefined;
  let content: Fields = {};
  if ((record.type === "FLEET_AGENT_FROZEN" || record.type === "FLEET_AGENT_FREEZE_LIFTED") && words) {
    try { content = object(JSON.parse(words)); } catch { /* old text */ }
  }
  const facts = factsFor(reader, row, record, meta, content, words ?? "");
  if (tooLong) facts.push({ name: "Text", value: "The text is too long to show here." });
  return { record, facts, before: neighbour(window.before), after: neighbour(window.after), signed: record.signed,
    signingKey: signerOf(reader.workspace, row), text,
    stored: { id, ts, event_type, payload_sha256, prev_event_hash, event_hash, writer_sig },
    ...(allowed && words !== undefined ? { words } : {}), ...(allowed && meta.source !== "unreadable" ? { metadata: meta } : {}) };
}
