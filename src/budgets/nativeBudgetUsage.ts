import { isBridgeReceipt, measuredUsage, usageNumber } from "./measuredUsage.js";
export { measuredUsage } from "./measuredUsage.js";
import { realpathSync } from "node:fs";
import { connectFailureCode } from "../utils/connectFailure.js";
import { getPublicKeyHistory, verifyHexDigestAny } from "../crypto/keys.js";
import { evidenceWithOpenedMetadata, recomputeEventHash } from "../ledger/encryption/ledgerCipher.js";
import type { Ledger } from "../ledger/ledger.js";
import { noteCheckedRows, worthCheckingBeforeLock } from "../ledger/checkedRows.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import { openLedgerToRead } from "../ledger/readLedger.js";
import { openSessionEventStore, readSessionStoreMarker } from "../persistence/openSessionEventStore.js";
import { withContainedJsonlReads } from "../persistence/jsonl/containedJsonl.js";
import { readSessionRecords } from "../persistence/jsonl/sessionRecords.js";
import { isLegacyEmptySeal } from "../persistence/sessionRecordVerification.js";
import { hasCompleteJsonlRecords } from "../session/jsonlAppendBoundary.js";
import { liveSessionSealCutover, verifyLiveSessionSeal } from "../session/liveSessionSealVerification.js";
import { openHistoryReader } from "../session/sessionHistoryReader.js";
import { resolveSessionOrphanDispositions } from "../session/sessionOrphanDisposition.js";
import { isSessionEnvelope, SESSION_ENVELOPE_META_KEY, SESSION_GENESIS, type SessionEnvelope } from "../session/sessionTypes.js";
import type { ActionClass, EvidenceEvent, SessionRecord } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { operationalEvidenceProblems, type OperationalEvidenceOptions } from "../keys/operationalLedgerReader.js";
import { MOST_SEARCHES, WEB_AUDIT, searchFee } from "../llm/web/webLimits.js";
import { nativeUsdUnits } from "./nativeUsdAmount.js";

export const NATIVE_BUDGET_RESERVATION = "NATIVE_BUDGET_RESERVATION";
/** A call that another program runs itself after AMC's hooks let it go ahead (governor/agentDailyLimit.ts). Counts once for each kind it names. */
export const AGENT_ACTION_COUNTED = "AGENT_ACTION_COUNTED";
/** A signed llm reservation for the local stub route: its dispatch cannot reach a paid provider, so it carries no USD. */
export const LOCAL_STUB_USD_EXPOSURE = "none-local-stub";
export const actionClasses: readonly ActionClass[] = ["READ_ONLY", "WRITE_LOW", "WRITE_HIGH", "DEPLOY", "SECURITY", "FINANCIAL", "NETWORK_EXTERNAL", "DATA_EXPORT", "IDENTITY"];
export const toolCounts = (): Record<ActionClass, number> => Object.fromEntries(actionClasses.map(key => [key, 0])) as Record<ActionClass, number>;
/** One look asks for the metadata of each row many times. It is parsed once for each row that was read, and nobody may change it. */
const metadata = new WeakMap<EvidenceEvent, { readonly json: string; readonly meta: Record<string, unknown> }>();
export function budgetMeta(event: EvidenceEvent): Record<string, unknown> {
  const known = metadata.get(event);
  if (known?.json === event.meta_json) return known.meta;
  const parsed: unknown = JSON.parse(event.meta_json);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Budget evidence metadata is malformed");
  const meta = Object.freeze(parsed as Record<string, unknown>);
  metadata.set(event, { json: event.meta_json, meta });
  return meta;
}
function envelopeOf(row: EvidenceEvent): SessionEnvelope | null {
  try { const value = budgetMeta(row)[SESSION_ENVELOPE_META_KEY]; return isSessionEnvelope(value) ? value : null; } catch { return null; }
}

/**
 * The workspace evidence a budget is computed from failed verification (P0-27 F2). Not a budget refusal and not
 * provider quota: nothing was refused for spend, the signed chain could not be trusted. Names the first offending row
 * or session, and says when its signature is the literal "unsigned" that AMC_NO_SIGN=1 writes.
 */
export class BudgetEvidenceIntegrityError extends Error {
  constructor(message: string, at: string, signature?: string | null) {
    super(`${message} (${at}${signature === "unsigned" ? '; its signature is the literal "unsigned" that AMC_NO_SIGN=1 writes' : ""})`);
    this.name = "BudgetEvidenceIntegrityError";
  }
}

interface BudgetSessionSnapshot {
  readonly events: readonly EvidenceEvent[];
  readonly records: readonly SessionRecord[];
}

function readJsonlBudgetSnapshot(workspace: string): BudgetSessionSnapshot {
  try {
    const reader = openHistoryReader(workspace, realpathSync(workspace));
    try {
      if (reader.backend !== "jsonl" || !hasCompleteJsonlRecords(reader.workspace)) throw new Error("Incomplete budget evidence snapshot");
      const snapshot = withContainedJsonlReads(() => ({ events: reader.store.readAllEvents(), records: [...readSessionRecords(reader.workspace).values()] }));
      reader.assertUnchanged();
      return snapshot;
    } finally { reader.store.close(); }
  } catch {
    throw new BudgetEvidenceIntegrityError("Budget evidence JSONL history or lifecycle could not be read", "global evidence");
  }
}

/** Fill the row and signature caches without holding the write lock. Only the locked check decides admission. */
export function checkBudgetBeforeLock(workspace: string, ledger: Ledger): void {
  try {
    if (worthCheckingBeforeLock(ledger)) readBudgetEvents(workspace, ledger, { trust: workspaceSelfTrust(workspace) });
  } catch { /* A writer may have committed during this read. The locked check reports any failure in its snapshot. */ }
}

/** Reads both the native backend and legacy/journal rows, never a caller's event body. */
export function readBudgetEvents(workspace: string, existing?: Ledger, options: OperationalEvidenceOptions = {}): EvidenceEvent[] {
  const ledger = existing ?? openLedgerToRead(workspace);
  try {
    const sqlite = ledger.db.transaction(() => ({ events: ledger.getAllEvents(), records: ledger.getAllSessions() }))();
    const sources: (readonly EvidenceEvent[])[] = [sqlite.events];
    const marker = readSessionStoreMarker(workspace);
    const jsonl = marker === "jsonl" ? readJsonlBudgetSnapshot(workspace) : null;
    if (jsonl) sources.push(jsonl.events);
    if (marker === "postgres") {
      const store = openSessionEventStore(workspace, marker, { readOnly: true });
      try {
        sources.push(store.readAllEvents());
      } finally { store.close(); }
    }
    const keys = getPublicKeyHistory(workspace, "monitor");
    // Check each actual source selection against all global streams before projecting or deduplicating spend.
    for (const source of sources) {
      const delegated = operationalEvidenceProblems(workspace, source, { ...options, ledger });
      if (delegated.length) throw new BudgetEvidenceIntegrityError(`Budget evidence delegation is invalid: ${delegated.slice(0, 3).join("; ")}`, "global evidence");
    }
    const rows = new Map<string, EvidenceEvent>();
    for (const source of sources) {
      let previous = "GENESIS";
      const sessionHeads = new Map<string, { seq: number; hash: string }>();
      for (const stored of source) {
        if (stored.prev_event_hash !== previous) throw new BudgetEvidenceIntegrityError("Budget evidence chain is incomplete", `row ${stored.id}`);
        // Hash what the writer signed, including plaintext for a row encrypted by a later migration.
        // Only authenticated metadata can name a request, usage, or a prior reservation.
        const errors: string[] = [];
        if (recomputeEventHash(workspace, stored, errors) !== stored.event_hash || errors.length ||
            !verifyHexDigestAny(stored.event_hash, stored.writer_sig, keys))
          throw new BudgetEvidenceIntegrityError("Budget evidence signature or hash is invalid", `row ${stored.id}`, stored.writer_sig);
        let row: EvidenceEvent;
        try { row = evidenceWithOpenedMetadata(workspace, stored); }
        catch { throw new BudgetEvidenceIntegrityError("Budget evidence metadata did not authenticate", `row ${stored.id}`); }
        const envelope = envelopeOf(row);
        const head = sessionHeads.get(row.session_id);
        if (!envelope && (head || SESSION_ENVELOPE_META_KEY in budgetMeta(row))) throw new BudgetEvidenceIntegrityError("Budget evidence session envelope is missing or unsupported", `row ${row.id}`);
        if (envelope) {
          if (envelope.sessionId !== row.session_id || envelope.seq !== (head?.seq ?? 0) ||
              envelope.prevSessionEventHash !== (head?.hash ?? SESSION_GENESIS)) throw new BudgetEvidenceIntegrityError("Budget evidence session chain is incomplete", `row ${row.id}`);
          sessionHeads.set(row.session_id, { seq: envelope.seq + 1, hash: row.event_hash });
        }
        const duplicate = rows.get(row.id);
        if (duplicate && duplicate.event_hash !== row.event_hash) throw new BudgetEvidenceIntegrityError("Conflicting budget evidence ID", `row ${row.id}`);
        rows.set(row.id, row);
        previous = row.event_hash;
      }
    }
    verifyBudgetSessionSeals(workspace, sqlite, rows.values(), keys);
    if (jsonl) verifyJsonlBudgetSessionSeals(workspace, jsonl, keys);
    noteCheckedRows(ledger, sqlite.events.length);
    return [...rows.values()];
  } finally { if (!existing) ledger.close(); }
}

/** A retained reservation seal also witnesses a missing final row. An external pin can detect removal of both. */
function verifyBudgetSessionSeals(workspace: string, snapshot: BudgetSessionSnapshot, rows: Iterable<EvidenceEvent>, keys: readonly string[]): void {
  const journalSessions = new Set([...rows].filter(row => budgetMeta(row).auditType === NATIVE_BUDGET_RESERVATION).map(row => row.session_id));
  const finalHashes = new Map(snapshot.events.map(row => [row.session_id, row.event_hash]));
  const cutover = liveSessionSealCutover(workspace, "sqlite", snapshot.events, snapshot.records);
  for (const session of snapshot.records) {
    const journal = journalSessions.has(session.session_id) || session.session_id.startsWith("native-budget-") || session.binary_path === "amc-native-budget-admission";
    if (!journal && !session.session_seal_sig && !session.session_final_event_hash) continue;
    const tail = finalHashes.get(session.session_id);
    const finalHash = tail ?? (journal ? null : sha256Hex("EMPTY_SESSION"));
    if (!session.session_seal_sig || !session.session_final_event_hash || session.session_final_event_hash !== finalHash
      || !verifyLiveSessionSeal(session, tail, keys, { workspace, backend: "sqlite", cutover })) {
      throw new BudgetEvidenceIntegrityError("Budget evidence session seal is missing or does not match its final event", `session ${session.session_id}`, session.session_seal_sig);
    }
    journalSessions.delete(session.session_id);
  }
  if (journalSessions.size) throw new BudgetEvidenceIntegrityError("Budget evidence reservation has no sealed journal session", `session ${[...journalSessions][0]}`);
}

function verifyJsonlBudgetSessionSeals(workspace: string, { events, records }: BudgetSessionSnapshot, keys: readonly string[]): void {
  const tails = new Map(events.map(row => [row.session_id, row.event_hash]));
  const isolated = records.some(record => !tails.has(record.session_id) && isLegacyEmptySeal(record))
    ? new Set(resolveSessionOrphanDispositions({ workspace, backend: "jsonl", events, sessionRecords: records, scope: "strict" }).findings
      .filter(finding => finding.reasonCode === "legacy-empty-seal").map(finding => finding.sessionId)) : null;
  const cutover = liveSessionSealCutover(workspace, "jsonl", events, records);
  for (const record of records) {
    if (record.session_seal_sig === null || isolated?.has(record.session_id)) continue;
    if (!verifyLiveSessionSeal(record, tails.get(record.session_id), keys, { workspace, backend: "jsonl", cutover })) {
      throw new BudgetEvidenceIntegrityError("Budget evidence session seal is missing or does not match its final event", `session ${record.session_id}`, record.session_seal_sig);
    }
  }
}

export function budgetSessionAgent(rows: readonly EvidenceEvent[], sessionId: string): string {
  const opens = rows.filter(row => row.session_id === sessionId && row.event_type === "session/open");
  if (opens.length !== 1) throw new Error("Native budget identity requires one signed session/open");
  const agentId = budgetMeta(opens[0]!).agentId;
  if (typeof agentId !== "string" || agentId.length === 0) throw new Error("Native budget identity is missing");
  return agentId;
}

/** A projection can visit thousands of chats. Validate each signed opening once. */
export function budgetSessionOwners(rows: readonly EvidenceEvent[]): Map<string, string> {
  const owners = new Map<string, string>();
  for (const row of rows) {
    if (row.event_type !== "session/open") continue;
    if (owners.has(row.session_id)) throw new Error("Native budget identity requires one signed session/open");
    owners.set(row.session_id, budgetSessionAgent([row], row.session_id));
  }
  return owners;
}

function completeNativeCost(header: EvidenceEvent, settled: EvidenceEvent | undefined): boolean {
  const meta = settled ? budgetMeta(settled) : {};
  const values = meta.usage as Record<string, unknown> | undefined;
  return settled?.event_type === "request/response" && meta.outcome === "completed" && meta.dispatchAttempted === true
    && values?.reported === true && values.complete === true && measuredUsage(values, true).costKnown && budgetMeta(header).providerId !== "stub";
}

export interface BudgetPeriodUsage {
  llmRequests: number;
  llmPreparedRequests: number;
  /** Known subtotal. Completeness flags must accompany any total-spend claim. */
  llmTokens: number;
  llmCostUsd: number;
  unknownLlmTokenRequests: number;
  /** Excludes explicit 401/403/429 protocol refusals, whose usage remains unknown. */
  blockingUnknownLlmTokenRequests: number;
  unknownLlmCostRequests: number;
  llmTokenUsageComplete: boolean;
  llmCostUsageComplete: boolean;
}
export interface BudgetUsage {
  daily: BudgetPeriodUsage & { toolExecutes: Record<ActionClass, number>; toolDenied: Record<ActionClass, number>; toolPending: Record<ActionClass, number>; llmPendingRequests: number;
    /** Outstanding signed ceilings, including unresolved exposure from earlier days. Never measured spend. */
    llmReservedCostUsd: number; llmBudgetCostUsd: number; llmBudgetCostUnits: string; llmUnreservedCostRequests: number };
  minute: BudgetPeriodUsage;
}
const period = (): BudgetPeriodUsage => ({ llmRequests: 0, llmPreparedRequests: 0, llmTokens: 0, llmCostUsd: 0,
  unknownLlmTokenRequests: 0, blockingUnknownLlmTokenRequests: 0, unknownLlmCostRequests: 0, llmTokenUsageComplete: true, llmCostUsageComplete: true });

/** Start of the local calendar day containing `ts`: the day boundary budgets and `amc usage` share. */
export function localDayStart(ts: number): number {
  const date = new Date(ts); date.setHours(0, 0, 0, 0);
  return date.getTime();
}

export interface BudgetProjectionOptions {
  /** From the signed budget (`acceptUnknownUsageBefore`): unknown usage recorded before this time no longer blocks. */
  readonly acceptUnknownBefore?: number;
  /** Whether a name in the records means this agent. Without it, only exactly the same name does. */
  readonly sameAgent?: (name: unknown) => boolean;
}

/** Only the gateway owns the charge. The Bridge signs copies before and after the exchange. */
export function isBridgeCopy(row: EvidenceEvent): boolean {
  return isBridgeReceipt(row, budgetMeta(row));
}

export function gatewayRequestKey(row: EvidenceEvent): string {
  const meta = budgetMeta(row);
  return JSON.stringify([row.session_id, meta.request_id ?? meta.requestId ?? row.id]);
}

/** The signed failure often lacks an agent ID. Match it within its session before scoping to the agent. */
export function confirmedConnectionFailures(rows: readonly EvidenceEvent[], asOf: number): Set<string> {
  const keys = new Set<string>();
  for (const row of rows) {
    if (row.event_type !== "gateway" || !["gateway", "amc"].includes(row.runtime) || row.ts > asOf) continue;
    const meta = budgetMeta(row);
    if (meta.stage === "request_error" && typeof meta.request_id === "string" && meta.request_id &&
        connectFailureCode({ code: meta.connectFailed })) keys.add(gatewayRequestKey(row));
  }
  return keys;
}

export function projectBudgetUsage(rows: readonly EvidenceEvent[], agentId: string, now: number, options: BudgetProjectionOptions = {}): BudgetUsage {
  const dayStart = localDayStart(now);
  const result: BudgetUsage = { daily: { ...period(), toolExecutes: toolCounts(), toolDenied: toolCounts(), toolPending: toolCounts(), llmPendingRequests: 0,
    llmReservedCostUsd: 0, llmBudgetCostUsd: 0, llmBudgetCostUnits: "0", llmUnreservedCostRequests: 0 }, minute: period() };
  let budgetCostUnits = 0n, reservedCostUnits = 0n;
  const owners = budgetSessionOwners(rows);
  const owner = (row: EvidenceEvent): unknown => owners.get(row.session_id) ?? budgetMeta(row).agentId ?? "default";
  const theirs = options.sameAgent ?? ((name: unknown): boolean => name === agentId);
  const periods = (ts: number): BudgetPeriodUsage[] => ts > now ? [] : [
    ...(ts >= dayStart ? [result.daily] : []), ...(ts >= now - 60_000 ? [result.minute] : [])
  ];
  const headers = new Map<string, EvidenceEvent>();
  const settlements = new Map<string, EvidenceEvent>();
  const reservations = new Map<string, EvidenceEvent>();
  const searches = new Map<string, EvidenceEvent>();
  const tools = new Map<string, EvidenceEvent>();
  const toolKey = (row: EvidenceEvent, meta: Record<string, unknown>) => `${row.session_id}:${String(meta.toolToken ?? meta.callId ?? row.id)}`;
  for (const row of rows) {
    if (row.ts > now || !theirs(owner(row))) continue;
    const meta = budgetMeta(row);
    if (row.event_type === "request/header") {
      headers.set(row.id, row);
      for (const part of periods(row.ts)) part.llmPreparedRequests++;
    }
    if (row.event_type === "request/response" || row.event_type === "request/failure") {
      if (typeof meta.headerEventId !== "string") throw new Error("Native budget settlement has no request header");
      if (settlements.has(meta.headerEventId)) throw new Error("Duplicate native budget settlement");
      settlements.set(meta.headerEventId, row);
    }
    if (row.event_type === "audit" && meta.auditType === WEB_AUDIT && typeof meta.headerEventId === "string") {
      if (searches.has(meta.headerEventId)) throw new Error("Duplicate search record");
      searches.set(meta.headerEventId, row);
    }
    if (row.event_type === "audit" && meta.auditType === NATIVE_BUDGET_RESERVATION) {
      if (typeof meta.reservationKey !== "string" || reservations.has(meta.reservationKey)) throw new Error("Invalid or duplicate native budget reservation");
      reservations.set(meta.reservationKey, row);
    }
    if (row.event_type === "audit" && ["TOOL_CALL_ALLOWED", "TOOL_CALL_FAILED", "TOOL_CALL_DENIED"].includes(String(meta.auditType))) {
      const key = toolKey(row, meta);
      if (tools.has(key)) throw new Error("Duplicate native tool budget outcome");
      tools.set(key, row);
    }
  }
  /**
   * `free`: provably no byte reached a paid provider (the stub, or a connection that never opened), so usage is zero.
   * `ceiling`: the reservation's upper estimate, counted in place of unknown usage so the token caps still apply.
   * `nonBlocking`: unknown usage that does not stop the next request (a 401/403/429 refusal, or an owner's signed acceptance).
   */
  const recordRequest = (ts: number, usage: unknown, native: boolean, how: { nonBlocking?: boolean; free?: boolean; ceiling?: number | null } = {}) => {
    const measured = measuredUsage(usage, native);
    const known = measured.tokensKnown || how.free === true;
    const bounded = !known && how.ceiling !== undefined && how.ceiling !== null;
    const tokens = bounded ? Math.max(measured.tokens, how.ceiling!) : measured.tokens;
    if (ts >= dayStart && ts <= now) budgetCostUnits += nativeUsdUnits(measured.cost);
    for (const part of periods(ts)) {
      part.llmRequests++; part.llmTokens += tokens; part.llmCostUsd += measured.cost;
      if (!known) { part.unknownLlmTokenRequests++; if (!how.nonBlocking && !bounded) part.blockingUnknownLlmTokenRequests++; }
      if (!measured.costKnown && how.free !== true) part.unknownLlmCostRequests++;
    }
  };
  const accepted = (ts: number) => options.acceptUnknownBefore !== undefined && ts < options.acceptUnknownBefore;
  const refusedStatus = (status: unknown) => [401, 403, 429].includes(Number(status));
  const handledHeaders = new Set<string>();
  for (const reservation of reservations.values()) {
    const meta = budgetMeta(reservation);
    if (meta.kind === "llm") {
      const headerId = String(meta.headerEventId);
      const header = headers.get(headerId);
      if (!header || header.session_id !== meta.nativeSessionId) throw new Error("Native budget reservation has no matching header");
      const settled = settlements.get(headerId);
      const settledMeta = settled ? budgetMeta(settled) : {};
      const failed = settled?.event_type === "request/failure";
      // Recorded by the runtime itself: refused before the transport, or the connection never opened.
      const neverSent = failed && (settledMeta.dispatchAttempted === false || typeof settledMeta.connectFailed === "string");
      // Only a signed search report and a matching successful settlement can release the unused searches.
      if (meta.maxSearches !== undefined && !neverSent) {
        const maximum = usageNumber(meta.maxSearches), report = searches.get(headerId);
        const reported = report && !failed && settled && report.session_id === header.session_id ? usageNumber(budgetMeta(report).counted) : null;
        if (!maximum || maximum > MOST_SEARCHES || !Number.isSafeInteger(maximum)) throw new Error("Invalid search reservation");
        const n = reported !== null && Number.isSafeInteger(reported) && reported <= maximum ? reported : maximum;
        if (reservation.ts >= dayStart) {
          if (settled) result.daily.toolExecutes.NETWORK_EXTERNAL += n;
          else result.daily.toolPending.NETWORK_EXTERNAL += n;
          budgetCostUnits += nativeUsdUnits(searchFee(n));
        }
        for (const part of periods(reservation.ts)) part.llmCostUsd += searchFee(n);
      }
      const stub = meta.usdExposure === LOCAL_STUB_USD_EXPOSURE;
      recordRequest(reservation.ts, settledMeta.usage, true, { free: neverSent || stub, ceiling: usageNumber(meta.tokenCeiling),
        nonBlocking: (failed && refusedStatus(settledMeta.httpStatus)) || accepted(reservation.ts) });
      const measured = measuredUsage(settledMeta.usage, true);
      const completeCost = completeNativeCost(header, settled);
      const reserved = usageNumber(meta.reservedCostUsd);
      if (meta.reservedCostUsd !== undefined && (reserved === null || reserved === 0)) throw new Error("Native USD reservation amount is invalid");
      if (neverSent && !stub) { /* Nothing reached the provider: the USD ceiling is released and nothing is unpriced. */ }
      else if (reserved !== null && !completeCost) {
        // An incomplete observation cannot release the ceiling. Preserve exposure over day boundaries.
        reservedCostUnits += nativeUsdUnits(Math.max(reserved, measured.cost));
        if (reservation.ts >= dayStart) budgetCostUnits -= nativeUsdUnits(measured.cost);
      } else if (meta.usdExposure === LOCAL_STUB_USD_EXPOSURE) {
        if (reserved !== null || budgetMeta(header).providerId !== "stub") throw new Error("Native local-stub reservation does not match a stub request");
      } else if (!completeCost) result.daily.llmUnreservedCostRequests++;
      if (!settled) result.daily.llmPendingRequests++;
      handledHeaders.add(headerId);
    } else if (meta.kind === "tool") {
      const key = `${String(meta.nativeSessionId)}:${String(meta.toolToken)}`;
      const action = meta.actionClass as ActionClass;
      if (!actionClasses.includes(action)) throw new Error("Native budget reservation has an unknown action class");
      const outcome = tools.get(key);
      if (!outcome) result.daily.toolPending[action]++;
      else {
        const disposition = budgetMeta(outcome);
        if (disposition.callId !== meta.callId || disposition.actionClass !== action || disposition.effectiveMode !== "EXECUTE" ||
            disposition.agentId !== meta.agentId || owner(outcome) !== meta.agentId) throw new Error("Native tool budget outcome differs from its signed reservation");
      }
    } else throw new Error("Unknown native budget reservation kind");
  }
  // Older native streams had no dispatch reservation. A response confirms a
  // dispatch; missing-credential/header-only records do not. Failed transport
  // attempts are conservative admissions with unknown usage.
  for (const [headerId, settled] of settlements) {
    const header = headers.get(headerId);
    if (!header || header.session_id !== settled.session_id) throw new Error("Native budget settlement has no matching header");
    const meta = budgetMeta(settled);
    if (meta.requestDigest !== budgetMeta(header).requestDigest || meta.providerId !== budgetMeta(header).providerId) throw new Error("Native budget settlement request digest or provider differs from its header");
    const failure = meta.failure as Record<string, unknown> | undefined;
    const historicalAttempt = meta.dispatchAttempted === undefined && (meta.httpStatus !== null || ["TRANSPORT", "ABORTED"].includes(String(failure?.code)));
    if (!handledHeaders.has(headerId) && (settled.event_type === "request/response" || meta.dispatchAttempted === true || historicalAttempt)) {
      recordRequest(header.ts, meta.usage, true, { nonBlocking: (settled.event_type === "request/failure" && refusedStatus(meta.httpStatus)) || accepted(header.ts) });
      if (!completeNativeCost(header, settled)) result.daily.llmUnreservedCostRequests++;
    }
  }
  for (const row of tools.values()) {
    if (row.ts < dayStart) continue;
    const meta = budgetMeta(row); const action = meta.actionClass as ActionClass;
    if (meta.effectiveMode !== "EXECUTE" || !actionClasses.includes(action)) continue;
    if (meta.auditType === "TOOL_CALL_DENIED") result.daily.toolDenied[action]++;
    else result.daily.toolExecutes[action]++;
  }
  const nativeToolCallIds = new Set([...tools.values()].map(row => `${row.session_id}:${String(budgetMeta(row).callId)}`));
  const legacyResponses = new Set(rows.filter(row => row.event_type === "llm_response" &&
    row.ts <= now && !isBridgeCopy(row)).map(gatewayRequestKey));
  const gatewayNeverSent = confirmedConnectionFailures(rows, now);
  // A gateway request carries the client's own body, so no estimate is taken from it: an unanswered one, or one
  // answered without usage, blocks (only a native reservation, whose body AMC wrote, counts at an estimate).
  for (const row of rows) {
    if (row.ts > now || !theirs(owner(row))) continue;
    const meta = budgetMeta(row);
    if (isBridgeReceipt(row, meta)) continue;
    if (row.event_type === "audit" && meta.auditType === AGENT_ACTION_COUNTED && row.ts >= dayStart && Array.isArray(meta.actionClasses)) {
      for (const action of actionClasses) if (meta.actionClasses.includes(action)) result.daily.toolExecutes[action]++;
    }
    const requestKey = row.event_type === "llm_request" ? gatewayRequestKey(row) : null;
    const unanswered = requestKey !== null && !legacyResponses.has(requestKey) && !gatewayNeverSent.has(requestKey);
    if (unanswered) result.daily.llmUnreservedCostRequests++;
    if (row.event_type === "llm_request") for (const part of periods(row.ts)) {
      part.llmRequests++;
      if (unanswered) {
        part.unknownLlmTokenRequests++; part.unknownLlmCostRequests++;
        if (!accepted(row.ts)) part.blockingUnknownLlmTokenRequests++;
      }
    }
    if (row.event_type === "llm_response") {
      const measured = measuredUsage(meta.usage, false);
      const provenance = meta.usage as Record<string, unknown> | undefined;
      const costComplete = measured.costKnown && provenance?.reported !== false && provenance?.complete !== false;
      if (row.ts >= dayStart) budgetCostUnits += nativeUsdUnits(measured.cost);
      if (!costComplete) result.daily.llmUnreservedCostRequests++;
      for (const part of periods(row.ts)) {
        part.llmTokens += measured.tokens; part.llmCostUsd += measured.cost;
        if (!measured.tokensKnown) {
          part.unknownLlmTokenRequests++;
          if (!refusedStatus(meta.statusCode) && !accepted(row.ts)) part.blockingUnknownLlmTokenRequests++;
        }
        if (!costComplete) part.unknownLlmCostRequests++;
      }
    }
    if (row.event_type === "tool_action" && row.ts >= dayStart && !tools.has(toolKey(row, meta)) &&
        !(typeof meta.callId === "string" && nativeToolCallIds.has(`${row.session_id}:${meta.callId}`))) {
      // Legacy inline payload is signed into the canonical row; native
      // accounting uses only type metadata, never an unsigned tool body.
      const inline = row.canonical_payload_inline ?? row.payload_inline;
      const payload = inline ? JSON.parse(inline) as Record<string, unknown> : {};
      const action = (payload.actionClass ?? meta.actionClass) as ActionClass;
      if ((payload.effectiveMode ?? meta.effectiveMode) === "EXECUTE" && actionClasses.includes(action)) result.daily.toolExecutes[action]++;
    }
  }
  for (const part of [result.daily, result.minute]) {
    part.llmCostUsd = Number(part.llmCostUsd.toFixed(6));
    part.llmTokenUsageComplete = part.unknownLlmTokenRequests === 0;
    part.llmCostUsageComplete = part.unknownLlmCostRequests === 0;
  }
  result.daily.llmBudgetCostUnits = (budgetCostUnits + reservedCostUnits).toString();
  result.daily.llmBudgetCostUsd = Number(budgetCostUnits + reservedCostUnits) / 1e12;
  result.daily.llmReservedCostUsd = Number(reservedCostUnits) / 1e12;
  if (!Number.isFinite(result.daily.llmBudgetCostUsd)) throw new Error("Native USD budget exposure overflow");
  return result;
}
