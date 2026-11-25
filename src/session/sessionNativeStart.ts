import { realpathSync } from "node:fs";
import { verifyNativeSessionStart } from "../ledger/ledgerVerification.js";
import { openSessionEventStore } from "../persistence/openSessionEventStore.js";
import type { SessionEventStore, SessionStoreStartParams } from "../persistence/sessionEventStore.js";
import { SqliteSessionEventStore } from "../persistence/sqliteSessionEventStore.js";
import { sessionResumeNotice, type SessionOrphanFinding, type SessionResumeNotice } from "./sessionOrphanDisposition.js";
import { openSessionSealBoundary } from "./sessionSealBoundary.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import { LlmError } from "../llm/llmFailure.js";
import { appendOpsAuditEvent } from "../ops/audit.js";

/** The in-session integrity refusal's code (LlmRuntime budget admission), so guidance and projections read one class. */
const EVIDENCE_INTEGRITY = "AMC_EVIDENCE_INTEGRITY";
const START_REFUSED = "Native session start refused: existing history failed authentication.";

/** Names the first finding, which carries the row id when a row failed, and where to see the rest. */
function startRefusal(errors: readonly string[]): LlmError {
  const first = errors[0] ?? "no finding was reported";
  const more = errors.length > 1 ? ` (and ${errors.length - 1} more)` : "";
  return new LlmError(`${START_REFUSED} First failure: ${first}${more}. Run amc verify (or amc agent-loop verify <session-id>) `
    + "to see every finding, and restore the original evidence before starting a session.", EVIDENCE_INTEGRITY);
}
const refusalFailures = new WeakMap<LlmError, string>();

interface NativeStart {
  readonly workspace: string;
  readonly backend: "sqlite" | "jsonl";
  readonly sessionId: string;
  notice?: SessionResumeNotice;
}

// Only the native-start factory can bind an exact identity to a store preflight.
const preflights = new WeakMap<() => void, NativeStart>();
const nativeStores = new WeakSet<SessionEventStore>();

export function openNativeStartStore(workspace: string, backend: NativeStart["backend"], sessionId: string) {
  const binding: NativeStart = { workspace: realpathSync(workspace), backend, sessionId };
  const beforeWriterOpen = () => {
    // JSONL checks the authenticated snapshot passed by its writer under lock.
    if (backend !== "sqlite") return;
    // The writer's own admission, like the JSONL writer's: this workspace's key history, a bound provider key included.
    const { chain, sessions } = verifyNativeSessionStart(binding.workspace, { trust: workspaceSelfTrust(binding.workspace) });
    if (!chain.ok) {
      const refusal = startRefusal(chain.errors);
      refusalFailures.set(refusal, chain.errors[0] ?? "");
      throw refusal;
    }
    const notice = sessionResumeNotice(sessions.orphans ?? []);
    if (notice !== undefined) binding.notice = notice;
  };
  preflights.set(beforeWriterOpen, binding);
  const store = openSessionEventStore(workspace, backend, { beforeWriterOpen });
  nativeStores.add(store);
  return { store, readNotice: () => binding.notice };
}

/** Use the SQLite adapter's fenced start when generic service callers can check for a downgrade. */
export function startSessionServiceStore(store: SessionEventStore, params: SessionStoreStartParams): void {
  try { startThroughNativeCheck(store, params); }
  catch (error) { throw recordStartRefusal(store.workspace, params.sessionId, error); }
}

/**
 * No session exists to hold a request/failure row, so the refusal is an ops audit row, written after the start's
 * IMMEDIATE transaction has unwound. A failed write is named on the refusal, never put in its place.
 */
function recordStartRefusal(workspace: string, sessionId: string, error: unknown): unknown {
  const firstFailure = error instanceof LlmError ? refusalFailures.get(error) : undefined;
  if (firstFailure === undefined) return error;
  try {
    appendOpsAuditEvent({ workspace, auditType: "SESSION_START_REFUSED", severity: "HIGH", payload: { sessionId, code: EVIDENCE_INTEGRITY, firstFailure } });
    return error;
  } catch (cause) {
    return new LlmError(`${(error as LlmError).message} The refusal could not be recorded: ${cause instanceof Error ? cause.message : String(cause)}`,
      EVIDENCE_INTEGRITY, { cause: error });
  }
}

function startThroughNativeCheck(store: SessionEventStore, params: SessionStoreStartParams): void {
  if (!(store instanceof SqliteSessionEventStore) || store.readOnly || nativeStores.has(store)
    || openSessionSealBoundary(store.workspace, "sqlite").cutoverEventCount === null) {
    store.startSession(params);
    return;
  }
  // The native adapter takes an IMMEDIATE lock before authenticating its prefix and inserting this exact start.
  const { store: starter } = openNativeStartStore(store.workspace, "sqlite", params.sessionId);
  try { starter.startSession(params); }
  finally { starter.close(); }
}

function preflightFor(workspace: string, backend: NativeStart["backend"], callback: (() => void) | undefined): NativeStart | undefined {
  const binding = callback === undefined ? undefined : preflights.get(callback);
  if (binding && (binding.backend !== backend || realpathSync(workspace) !== binding.workspace)) {
    throw new Error("The native session start preflight belongs to a different workspace store.");
  }
  return binding;
}

export function nativeStartTarget(workspace: string, backend: NativeStart["backend"], callback: (() => void) | undefined): string | undefined {
  return preflightFor(workspace, backend, callback)?.sessionId;
}

export function reportJsonlNativeStart(workspace: string, callback: (() => void) | undefined,
  findings: readonly SessionOrphanFinding[]): void {
  const binding = preflightFor(workspace, "jsonl", callback);
  if (binding === undefined) return;
  const notice = sessionResumeNotice(findings);
  if (notice !== undefined) binding.notice = notice;
}

