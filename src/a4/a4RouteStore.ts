import { loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { readDataKeyFile, withLocalLedgerKeys } from "../ledger/encryption/dataKeys.js";
import { readSessionStoreMarker } from "../persistence/openSessionEventStore.js";
import { openLedger } from "../ledger/ledger.js";
import { residencyRefusalWords } from "../residency/admissionWords.js";
import { EgressBlocked } from "../residency/checkEgress.js";
import { loadA4State } from "./a4Gates.js";
import type { A4Member } from "./a4Schema.js";
import { A4StoreError, openA4Store, readA4Store, type A4StorageHold, type A4Store } from "./a4Store.js";
import { assembleSpecOf } from "./spec/assemble.js";

function storageHold(error: EgressBlocked, workspace: string): A4StorageHold {
  if (error.decision.detail === "active_policy_unverifiable") {
    try { loadActiveCompiledPolicy(workspace); }
    catch (cause) {
      if ((cause as { code?: string } | null)?.code === "ACTIVE_PLAN_LOCK_MISMATCH") return "ACTIVE_PLAN_LOCK_MISMATCH";
    }
  }
  return "AMC_RESIDENCY_EGRESS_BLOCKED";
}

export function withA4StoreAccess<T>(store: A4Store, read: () => T): T {
  return store.storageHold ? withLocalLedgerKeys(read) : read();
}

export function assertLocalDiagnostic(workspace: string, refusal: EgressBlocked): void {
  const selected = process.env.AMC_SESSION_STORE?.trim().toLowerCase();
  const marker = readSessionStoreMarker(workspace);
  if (selected === "postgres" || marker === "postgres") {
    // A stale local membership copy cannot authorize this read while remote parity is unknown.
    throw new A4StoreError(403, "AMC_RESIDENCY_EGRESS_BLOCKED", "Storage admission refused the request. Postgres mirror parity cannot be verified.",
      { reason: refusal.decision.reason, detail: refusal.decision.detail, mirrorParity: "unavailable" });
  }
  try {
    if ((selected && !["sqlite", "jsonl"].includes(selected)) || (!marker && lstatSync(join(workspace, ".amc", "session-store.json"), { throwIfNoEntry: false }))) throw refusal;
    if (readDataKeyFile(workspace, true)?.keys.some((key) => key.providerId !== "file")) throw refusal;
  } catch { throw refusal; }
}

/** A storage hold permits inspection of existing signed records. No producer runs on a read-only store. */
export function openA4RouteStore(workspace: string, method: string, project: RegExpExecArray | null,
  assertVisible: (members: readonly A4Member[]) => void, catalogReview = false): A4Store {
  try { return openA4Store(workspace); }
  catch (error) {
    if (!(error instanceof EgressBlocked)) throw error;
    const nativeBuild = method === "POST" && project?.[2] === "/stages/assemble/build";
    const diagnosticRead = method === "GET" && project !== null && [undefined, "/readiness", "/verify"].includes(project[2]);
    if (!diagnosticRead && !nativeBuild && !catalogReview) throw error;
    assertLocalDiagnostic(workspace, error);
    let store: A4Store;
    try { store = readA4Store(openLedger(workspace, { readonly: true }), undefined, storageHold(error, workspace)); }
    catch { throw error; } // A new workspace has no signed records to read yet.
    // Catalog review writes only the separate signed approval and activation journals.
    // Never give that route a writable ledger or remote storage under a hold.
    if (method === "GET" || catalogReview) return store;
    try {
      const state = withA4StoreAccess(store, () => loadA4State(store, project![1]!, Date.now()));
      assertVisible(state.members);
      if (state.project.stage !== "assemble" || assembleSpecOf(state).spec.path !== "native") throw error;
      const { reason, detail } = error.decision;
      throw new A4StoreError(409, "NATIVE_RESIDENCY_REFUSED", residencyRefusalWords(reason, detail), { reason, detail: detail ?? reason });
    } finally { store.close(); }
  }
}
