import { lastChainCheck, type ChainCheck } from "./chainCheck.js";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { eventMeta, readerTrustFor } from "../claims/evidenceProvenance.js";
import { listApprovalDecisions } from "../approvals/approvalChainStore.js";
import { loadAgentConfig } from "../fleet/registry.js";
import type { Ledger } from "../ledger/ledger.js";
import { openedMetadataJson } from "../ledger/encryption/ledgerCipher.js";
import { resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import { readEventPayload } from "../session/eventPayload.js";
import { extractSpillRef } from "../session/spill/spillTypes.js";
import { excludeFromLiveTraffic } from "../budgets/measuredUsage.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { decisionTypes, strengthOf } from "./recordStrength.js";
import { changesInWords, ownerOf, settingNote } from "./settingNote.js";
import { accountEvent, agentActivity, kindOf, name, object, recordType, refusedStep, sentenceFor, subjectOf, whoOf, type Fields } from "./recordWords.js";

const number = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().nonnegative().safe());
export const recordQuery = z.object({
  since: number.optional(), until: number.optional(), agentId: z.string().min(1).max(200).optional(),
  kind: z.enum(["chat", "decision", "action", "change", "other", "refused"]).optional(),
  q: z.string().trim().max(200).optional(), limit: number.pipe(z.number().min(1).max(200)).default(50),
  cursor: z.string().max(180).optional()
}).strict().refine(q => q.since === undefined || q.until === undefined || q.since <= q.until);
type Query = z.infer<typeof recordQuery>;
export type Summary = Pick<EvidenceEvent, "id" | "event_type" | "ts" | "meta_json" | "session_id" | "runtime" | "payload_sha256" | "event_hash" | "writer_sig"> & { rowid: number };
export const columns = "rowid,id,ts,event_type,session_id,runtime,payload_sha256,event_hash,writer_sig,meta_json";
const windowSize = 5000;

export function opened(workspace: string, row: Summary): Summary {
  try { return { ...row, meta_json: openedMetadataJson(workspace, row, true) }; }
  catch {
    // An unreadable label cannot establish that AMC witnessed anything.
    const projection = eventMeta(row);
    return { ...row, meta_json: JSON.stringify({ source: "unreadable", auditType: projection.auditType, agentId: projection.agentId }) };
  }
}

export function typeOf(row: Summary): string {
  return recordType(row.event_type, eventMeta(row));
}

function act(row: Summary): string | null {
  const meta = eventMeta(row), type = typeOf(row);
  const agent = name(meta.agentId);
  const approval = name(meta.approvalRequestId);
  if (approval && decisionTypes.has(type)) return JSON.stringify([agent, approval, "decision", meta.decision]);
  if (approval && ["APPROVAL_REQUEST_CREATED", "APPROVAL_REQUESTED"].includes(type)) return JSON.stringify([agent, approval, "request"]);
  if (name(meta.killId) && type.startsWith("KILL_SWITCH_")) return JSON.stringify([type, meta.killId]);
  if (name(meta.packId) && ["POLICY_PACK_APPLIED", "HUMAN_POLICY_PACK_APPLY"].includes(type)) return JSON.stringify([agent, "pack", meta.packId]);
  const owner = object(meta.ownerStep);
  const turn = owner.turn ?? object(meta.amcSession).turn ?? meta.turn;
  const callId = name(meta.toolCallId) ?? name(meta.callId);
  if (callId && (type.startsWith("tool/") || type.startsWith("TOOL_CALL_"))) return JSON.stringify([row.session_id, turn, owner.step ?? meta.step, "tool", callId]);
  if (typeof turn === "number" && ["assistant/block", "turn/seal", "turn/end"].includes(type)) return JSON.stringify([row.session_id, turn, "answer"]);
  return null;
}

export function grouped(rows: Summary[]): Summary[][] {
  const groups: Summary[][] = [];
  const byAct = new Map<string, Summary[]>();
  for (const row of rows) {
    const key = act(row);
    const prior = key ? byAct.get(key) : undefined;
    // Two voters can record the same decision. A repeated writer starts another act.
    if (prior && (row.event_type === "assistant/block" || !prior.some(other => typeOf(other) === typeOf(row)))) prior.push(row);
    else {
      const group = [row];
      groups.push(group);
      if (key) byAct.set(key, group);
    }
  }
  return groups.map(group => group.reverse());
}

function agentOf(meta: Fields): string | null {
  const id = name(meta.agentId) ?? name(meta.agent_id);
  return id === "workspace" || id === "system" || id === "unknown" ? null : id;
}

export function signed(row: Summary): boolean {
  return Boolean(row.writer_sig && row.writer_sig !== "unsigned");
}

export interface RecordDescription {
  id: string;
  at: number;
  type: string;
  kind: ReturnType<typeof kindOf>;
  sentence: string;
  who: string | null;
  agentId: string | null;
  agentName: string | null;
  strength: ReturnType<typeof strengthOf>;
  fingerprint: string;
  signed: boolean;
  subject: ReturnType<typeof subjectOf>;
  also: string[];
  activity: boolean;
  front: boolean;
}

export class RecordReader {
  private readonly agents = new Map<string, string>();
  private readonly sessions = new Map<string, Summary[]>();
  private readonly decisions = new Map<string, ReturnType<typeof listApprovalDecisions>>();
  private helpers: Set<string | null> | undefined;
  private readonly reader;
  readonly workspace: string;
  readonly owner: boolean;
  constructor(readonly ledger: Ledger, readonly roles: ReadonlySet<string>) {
    this.workspace = ledger.workspace;
    this.reader = readerTrustFor(this.workspace);
    this.owner = roles.has("OWNER");
  }

  canReadContent(type: string): boolean {
    return this.owner || (this.roles.has("AUDITOR") && !accountEvent(type));
  }

  private agentName(id: string | null): string | null {
    if (!id) return null;
    if (!this.agents.has(id)) {
      try { this.agents.set(id, loadAgentConfig(this.workspace, id).agentName); }
      catch { this.agents.set(id, id); }
    }
    return this.agents.get(id)!;
  }

  session(row: Summary): { agent: string | null; header: Fields } {
    if (row.runtime !== "amc" && !eventMeta(row).amcSession && !row.event_type.includes("/")) return { agent: null, header: {} };
    let rows = this.sessions.get(row.session_id);
    if (!rows) {
      rows = (this.ledger.db.prepare(`SELECT ${columns} FROM evidence_events WHERE session_id = ?
        AND event_type IN ('session/open','request/header','loop/inbox') ORDER BY rowid`).all(row.session_id) as Summary[])
        .map(item => opened(this.workspace, item));
      this.sessions.set(row.session_id, rows);
    }
    const start = rows.find(item => item.event_type === "session/open");
    const header = [...rows].reverse().find(item => item.event_type === "request/header" && item.rowid <= row.rowid)
      ?? rows.find(item => item.event_type === "request/header");
    return { agent: start ? agentOf(eventMeta(start)) : null, header: header ? eventMeta(header) : {} };
  }

  /**
   * AMC adds messages of its own to a chat: what it knows about the folder, a summary, another try. A person's message
   * first came in through the signed queue of the chat. In a helper chat the other agent wrote it.
   */
  private typed(row: Summary, meta: Fields): boolean {
    this.helpers ??= new Set((this.ledger.db.prepare(`SELECT ${columns} FROM evidence_events
      WHERE event_type='agent_delegation_started'`).all() as Summary[])
      .map(item => name(eventMeta(opened(this.workspace, item)).childSessionId)));
    // A long message stands in the encrypted store twice, for the queue and for the chat. Both references name the same words.
    const long = extractSpillRef(row.meta_json)?.contentSha256;
    const kept = long === undefined ? [] : (this.ledger.db.prepare(`SELECT ${columns} FROM evidence_events WHERE session_id = ?
      AND event_type = 'tool/spill-commitment' AND rowid < ?`).all(row.session_id, row.rowid) as Summary[])
      .map(item => opened(this.workspace, item)).filter(item => extractSpillRef(item.meta_json)?.contentSha256 === long).map(item => eventMeta(item).messageId);
    const queuedLong = (queued: Fields): boolean => Array.isArray(queued.messageIds) && queued.messageIds.some(id => kept.includes(id));
    return !this.helpers.has(row.session_id) && (this.sessions.get(row.session_id) ?? []).some(item => {
      const queued = eventMeta(item);
      return item.event_type === "loop/inbox" && queued.op === "insert" && (queued.origin === "followup" || queued.origin === "steer")
        && (item.id === meta.sourceInputEventId || item.payload_sha256 === row.payload_sha256 || queuedLong(queued)
          || (Array.isArray(queued.messageIds) && queued.messageIds.includes(meta.sourceSteeringMessageId)));
    });
  }

  describe(row: Summary, also: string[] = []): RecordDescription {
    const type = typeOf(row), raw = eventMeta(row);
    const session = this.session(row);
    // Project membership is not established by a workspace role. Only the two
    // roles with access across projects can read project details on this route.
    const hiddenProject = type === "A4_STATE" && !this.canReadContent(type);
    const agentId = hiddenProject ? null : agentOf(raw) ?? session.agent;
    const agentName = this.agentName(agentId);
    const typed = type !== "user/message" || this.typed(row, raw);
    const mark = strengthOf(row, this.reader, name(session.header.providerId));
    const strength = mark === "said" && !typed ? "seen" : mark;
    const kind = kindOf(type, raw);
    const meta = hiddenProject || (accountEvent(type) && !this.owner) ? {} : raw;
    let who = whoOf(type, meta, this.owner);
    // Who stopped an agent, or let it go on, stands in the text of the record.
    if (type === "FLEET_AGENT_FROZEN" || type === "FLEET_AGENT_FREEZE_LIFTED") {
      const full = this.ledger.db.prepare("SELECT * FROM evidence_events WHERE id=?").get(row.id) as EvidenceEvent;
      const payload = readEventPayload(this.workspace, full, { maxBytes: 65536 });
      if (payload.status === "ok") {
        try { who = whoOf(type, object(JSON.parse(payload.bytes.toString("utf8"))), this.owner); } catch { /* old text */ }
      }
    }
    // Which setting changed, and who did it, stands in the text too. Everybody who signed in may read these settings, but not who changed them.
    let detail: string | null = null;
    if (type === "SETTINGS_CHANGED") {
      const full = this.ledger.db.prepare("SELECT * FROM evidence_events WHERE id=?").get(row.id) as EvidenceEvent;
      const payload = readEventPayload(this.workspace, full, { maxBytes: 65536 });
      const note = payload.status === "ok" ? settingNote(payload.bytes.toString("utf8")) : null;
      if (note !== null) {
        if (this.canReadContent(type)) who = ownerOf(this.workspace, note);
        detail = `${who ?? "An owner"} changed ${changesInWords(note).map(change => `“${change.name}”`).join(", ")} for everybody here.`;
      }
    }
    if (type === "A4_STATE" && name(meta.projectId) && typeof meta.seq === "number") {
      const actor = this.ledger.db.prepare("SELECT actor_username FROM a4_transitions WHERE project_id=? AND seq=? AND evidence_event_id=?")
        .get(meta.projectId, meta.seq, row.id);
      who = name(object(actor).actor_username);
    }
    const approvalRequestId = name(meta.approvalRequestId);
    if (approvalRequestId && agentId && decisionTypes.has(type)) {
      // The signed reader scans the agent's directory even for one request.
      // Read once per agent so names are searchable without opening event texts.
      if (!this.decisions.has(agentId)) {
        try { this.decisions.set(agentId, listApprovalDecisions({ workspace: this.workspace, agentId, includeUncounted: true })); }
        catch { this.decisions.set(agentId, []); }
      }
      const matches = this.decisions.get(agentId)!.filter(d => d.approvalRequestId === approvalRequestId
        && d.decision === meta.decision && (!meta.reason || d.reason === meta.reason));
      if (matches.length === 1) who = matches[0]!.username;
    }
    return { id: row.id, at: row.ts, type, kind, sentence: detail ?? sentenceFor(typed ? type : "context", meta, who, strength), who, agentId, agentName,
      strength, fingerprint: row.event_hash, signed: signed(row), subject: subjectOf(type, meta, agentId), also,
      activity: !!agentActivity(row.event_type, raw),
      front: kind === "decision" || kind === "change" || type.endsWith("_DENIED") || type.endsWith("_REFUSED")
        || type === "ASSURANCE_RUN_COMPLETED" };
  }
}

function elsewhere(workspace: string): boolean {
  const sessions = join(workspace, ".amc", "sessions");
  return resolveSessionStoreBackend(workspace) !== "sqlite" || existsSync(join(workspace, ".amc/jsonl/events.jsonl"))
    || (existsSync(sessions) && readdirSync(sessions).some(file => file.endsWith(".jsonl")));
}

export class BadCursor extends Error {}

export interface RecordsPage {
  total: number;
  firstAgentRecordAt: number | null;
  searchedTo: number | null;
  nextCursor: string | null;
  elsewhere: boolean;
  chain: ChainCheck | null;
  records: RecordDescription[];
}

export function listRecords(reader: RecordReader, query: Query): RecordsPage {
  const { db } = reader.ledger;
  const total = db.prepare("SELECT count(*) FROM evidence_events").pluck().get() as number;
  const first = db.prepare(`SELECT ts FROM evidence_events WHERE event_type IN ('session/open','user/message','assistant/block','agent_process_started')
    OR CASE WHEN json_valid(meta_json) THEN coalesce(json_extract(meta_json,'$.agentId'),json_extract(meta_json,'$.agent_id'))
       NOT IN ('system','workspace','unknown','') END ORDER BY rowid LIMIT 1`).pluck().get() as number | undefined;
  const { cursor, limit, ...filters } = query;
  const tag = sha256Hex(JSON.stringify([reader.workspace, reader.owner, reader.roles.has("AUDITOR"), filters])).slice(0, 24);
  let top = Number.MAX_SAFE_INTEGER, resume = Number.MAX_SAFE_INTEGER;
  if (cursor !== undefined) {
    const match = /^(\d+)\.(\d+)\.([a-f0-9]{24})$/.exec(cursor);
    if (!match || match[3] !== tag) throw new BadCursor();
    top = Number(match[1]); resume = Number(match[2]);
    if (!Number.isSafeInteger(top) || !Number.isSafeInteger(resume) || resume > top || resume < 1) throw new BadCursor();
  }
  const bounds = (query.since !== undefined ? " AND ts>=@since" : "") + (query.until !== undefined ? " AND ts<=@until" : "");
  const scan = db.prepare(`SELECT ${columns} FROM evidence_events WHERE rowid<=@top${bounds}
      ORDER BY rowid DESC LIMIT ${windowSize}`);
  const begun = db.prepare(`SELECT ${columns} FROM evidence_events WHERE session_id=? AND event_type='session/open' LIMIT 1`), sessions = new Map<string, "chat" | "test" | "none">();
  /** The same steps that the numbers of refusals count: a test is none of them. */
  const wasRefused = (row: Summary): boolean => {
    const type = typeOf(row), meta = eventMeta(row);
    if (!refusedStep(type, meta, false) || excludeFromLiveTraffic(row, meta)) return false;
    let session = sessions.get(row.session_id);
    if (session === undefined) {
      const first = begun.get(row.session_id) as Summary | undefined, open = first && opened(reader.workspace, first);
      session = open === undefined ? "none" : excludeFromLiveTraffic(open, eventMeta(open)) ? "test" : "chat";
      sessions.set(row.session_id, session);
    }
    return session !== "test" && refusedStep(type, meta, session === "chat");
  };
  const fits = (row: Summary): boolean => !query.kind || (query.kind === "refused" ? wasRefused(row) : kindOf(typeOf(row), eventMeta(row)) === query.kind);
  const rows: Summary[] = [];
  let single = !query.agentId && !query.q && resume === top;
  let matches = 0;
  for (const item of scan.iterate({ top, ...filters })) {
    const row = opened(reader.workspace, item as Summary);
    rows.push(row);
    if (act(row)) single = false;
    if (single && fits(row)) {
      if (++matches > limit) break;
    }
  }
  const records: RecordsPage["records"] = [];
  const needle = query.q?.toLowerCase();
  const time = needle !== undefined && /\d/.test(needle);
  const oldest = rows.at(-1);
  let searchedTo = oldest?.ts ?? null;
  let nextCursor = oldest && rows.length === windowSize && oldest.rowid > 1 ? `${oldest.rowid - 1}.${oldest.rowid - 1}.${tag}` : null;
  for (const group of grouped(rows)) {
    // Resume inside the same window so interleaved rows of a single act cannot appear on two pages.
    const position = group.at(-1)!.rowid;
    if (position > resume) continue;
    // A refusal stands for its whole act. Without one, the first row does.
    const row = group.find(item => typeOf(item).endsWith("_DENIED")) ?? group[0]!;
    const refused = group.some(wasRefused);
    if (query.kind === "refused" ? !refused : !fits(row)) continue;
    const also = group.filter(item => item !== row).map(item => item.id);
    const told = reader.describe(row, also), record = refused && told.type === "tool/call" ? { ...told, sentence: `${told.sentence} It was refused.` } : told;
    if (query.agentId && record.agentId !== query.agentId) continue;
    if (needle && ![record.sentence, record.who, record.agentName, record.agentId, record.id, ...also,
      ...(time ? [new Date(row.ts).toString().slice(0, 24), new Date(row.ts).toJSON()] : [])].some(field => field?.toLowerCase().includes(needle))) continue;
    if (records.length === limit) {
      searchedTo = records.at(-1)!.at;
      nextCursor = `${single ? position : rows[0]!.rowid}.${position}.${tag}`;
      break;
    }
    records.push(record);
  }
  return { total, firstAgentRecordAt: first ?? null, nextCursor, searchedTo,
    chain: lastChainCheck(reader.workspace), elsewhere: elsewhere(reader.workspace), records };
}
