import { loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { readDataKeyFile, withLocalLedgerKeys } from "../ledger/encryption/dataKeys.js";
import { readSessionStoreMarker, resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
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

/** A local declaration cannot silently substitute a different store or use nonlocal evidence keys. */
export function verifiedLocalBackend(workspace: string) {
  const marker = readSessionStoreMarker(workspace);
  const selected = process.env.AMC_SESSION_STORE?.trim().toLowerCase();
  const backend = resolveSessionStoreBackend(workspace);
  const entry = lstatSync(join(workspace, ".amc", "session-store.json"), { throwIfNoEntry: false });
  if (backend === "postgres" || (selected && selected !== backend) || (marker && marker !== backend) ||
      (entry && (!entry.isFile() || !marker)) || readDataKeyFile(workspace, true)?.keys.some(key => key.providerId !== "file")) {
    throw new Error("A consistent local evidence store and local signing keys are required");
  }
  return backend;
}

function assertLocalDiagnostic(workspace: string, refusal: EgressBlocked): void {
  const selected = process.env.AMC_SESSION_STORE?.trim().toLowerCase();
  const marker = readSessionStoreMarker(workspace);
  if (selected === "postgres" || marker === "postgres") {
    // A stale local membership copy cannot authorize this read while remote parity is unknown.
    throw new A4StoreError(403, "AMC_RESIDENCY_EGRESS_BLOCKED", "Storage admission refused the request. Postgres mirror parity cannot be verified.",
      { reason: refusal.decision.reason, detail: refusal.decision.detail, mirrorParity: "unavailable" });
  }
  try { verifiedLocalBackend(workspace); } catch { throw refusal; }
}

/** Never simulate a refused write to detect recovery. Refused writes can emit evidence themselves. */
export function localCatalogHold(workspace: string): boolean {
  try { loadActiveCompiledPolicy(workspace); }
  catch (error) {
    if ((error as { code?: string } | null)?.code !== "ACTIVE_PLAN_LOCK_MISMATCH") return false;
    verifiedLocalBackend(workspace);
    return true;
  }
  return false;
}

/** A storage hold permits inspection of existing signed records. No producer runs on a read-only store. */
export function openA4RouteStore(workspace: string, method: string, project: RegExpExecArray | null,
  assertVisible: (members: readonly A4Member[]) => void, catalogReview = false): A4Store {
  const diagnosticRead = method === "GET" && project !== null && [undefined, "/readiness", "/verify"].includes(project[2]);
  if (catalogReview || method === "GET") {
    try {
      if (localCatalogHold(workspace)) {
        if (catalogReview || diagnosticRead) return readA4Store(openLedger(workspace, { readonly: true }), undefined, "ACTIVE_PLAN_LOCK_MISMATCH");
        throw new A4StoreError(403, "AMC_RESIDENCY_EGRESS_BLOCKED", "Storage is paused until the owner reviews the catalog update.",
          { reason: "registry_unverifiable", detail: "active_policy_unverifiable" });
      }
    } catch (error) {
      if (error instanceof A4StoreError) throw error;
      throw new A4StoreError(403, "AMC_RESIDENCY_EGRESS_BLOCKED", "A local ledger and verified local keys are required for this review.");
    }
    if (catalogReview) throw new A4StoreError(409, "CATALOG_REFRESH_UNAVAILABLE", "This workspace has no eligible local catalog update.");
  }
  try { return openA4Store(workspace); }
  catch (error) {
    if (!(error instanceof EgressBlocked)) throw error;
    const nativeBuild = method === "POST" && project?.[2] === "/stages/assemble/build";
    if (!diagnosticRead && !nativeBuild) throw error;
    assertLocalDiagnostic(workspace, error);
    let store: A4Store;
    try { store = readA4Store(openLedger(workspace, { readonly: true }), undefined, storageHold(error, workspace)); }
    catch { throw error; } // A new workspace has no signed records to read yet.
    if (method === "GET") return store;
    try {
      const state = withA4StoreAccess(store, () => loadA4State(store, project![1]!, Date.now()));
      assertVisible(state.members);
      if (state.project.stage !== "assemble" || assembleSpecOf(state).spec.path !== "native") throw error;
      const { reason, detail } = error.decision;
      throw new A4StoreError(409, "NATIVE_RESIDENCY_REFUSED", residencyRefusalWords(reason, detail), { reason, detail: detail ?? reason });
    } finally { store.close(); }
  }
}
