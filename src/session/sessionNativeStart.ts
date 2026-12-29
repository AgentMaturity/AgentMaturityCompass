import { realpathSync } from "node:fs";
import { openSessionEventStore } from "../persistence/openSessionEventStore.js";
import type { SessionEventStore, SessionStoreStartParams } from "../persistence/sessionEventStore.js";
import { SqliteSessionEventStore } from "../persistence/sqliteSessionEventStore.js";
import { sessionResumeNotice, type SessionOrphanFinding, type SessionResumeNotice } from "./sessionOrphanDisposition.js";
import { openSessionSealBoundary } from "./sessionSealBoundary.js";
import { workspaceSelfTrust, type TrustContext } from "../trust/trustContext.js";
import { TrustListError } from "../trust/trustList.js";
import { KEYS_CLOSED_FINDING } from "../ledger/sessionVerification.js";
import { worthCheckingBeforeLock } from "../ledger/checkedRows.js";
import { openLedger } from "../ledger/ledger.js";
import { verifyNativeSessionStart } from "../ledger/ledgerVerification.js";
import { loadCurrentBlobKey, readBlobKeyMaterial, VaultLockedError } from "../storage/blobs/blobKeys.js";
import { historyAuthenticationRefusal, recordStartRefusal, TRUST_LIST_NEXT_STEP } from "./startRefusal.js";
import { preLockAuthenticationHelps, verifySessionStartHistory } from "./sessionStartMark.js";

const START_REFUSED = "Native session start refused: existing history failed authentication.";

/** An AMC home trust list that cannot be used refuses the start under its own code, and says how to renew it. */
function startTrust(workspace: string): TrustContext {
  try { return workspaceSelfTrust(workspace); }
  catch (error) {
    if (!(error instanceof TrustListError)) throw error;
    throw new TrustListError(error.code, `${error.message.slice(error.code.length + 2)}. ${TRUST_LIST_NEXT_STEP}`);
  }
}

/**
 * Words that did not open only because the vault is closed say nothing about the evidence, and neither does the seal of a
 * session that still runs: AMC knows it by its words. A finding of another kind is told as it is.
 */
function startFindings(workspace: string, errors: readonly string[]): readonly string[] {
  const closed = errors.filter(error => /^Event \S+ payload authentication failed$/.test(error)).length;
  if (closed === 0 || errors.some(error => !/^(Event \S+ payload authentication failed|Session \S+ missing seal)$/.test(error))) return errors;
  try { readBlobKeyMaterial(workspace, loadCurrentBlobKey(workspace).keyVersion); return errors; }
  catch (error) { return error instanceof VaultLockedError ? [KEYS_CLOSED_FINDING] : errors; }
}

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
    const { chain, sessions } = verifySessionStartHistory(binding.workspace, startTrust(binding.workspace));
    if (!chain.ok) throw historyAuthenticationRefusal(START_REFUSED, startFindings(binding.workspace, chain.errors));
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
  // Recorded after the start's IMMEDIATE transaction has unwound.
  catch (error) { throw recordStartRefusal(store.workspace, params.sessionId, error); }
}

/** Incremental starts raise the mark before the lock. Full starts can warm the caches without publishing a mark. */
function authenticateBeforeLock(workspace: string, incremental: boolean): void {
  if (!incremental) {
    try {
      const ledger = openLedger(workspace, { readonly: true });
      try {
        if (worthCheckingBeforeLock(ledger)) verifyNativeSessionStart(workspace, { trust: startTrust(workspace) });
      } finally { ledger.close(); }
    } catch { /* The full check under the lock reports any failure. */ }
    return;
  }
  const { chain } = verifySessionStartHistory(workspace, startTrust(workspace));
  if (!chain.ok) throw historyAuthenticationRefusal(START_REFUSED, startFindings(workspace, chain.errors));
}

function startThroughNativeCheck(store: SessionEventStore, params: SessionStoreStartParams): void {
  const sqlite = store instanceof SqliteSessionEventStore && !store.readOnly;
  const incremental = sqlite && preLockAuthenticationHelps(store.workspace);
  if (sqlite && nativeStores.has(store)) authenticateBeforeLock(store.workspace, incremental);
  if (!sqlite || nativeStores.has(store) || openSessionSealBoundary(store.workspace, "sqlite").cutoverEventCount === null) {
    store.startSession(params);
    return;
  }
  authenticateBeforeLock(store.workspace, incremental);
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

