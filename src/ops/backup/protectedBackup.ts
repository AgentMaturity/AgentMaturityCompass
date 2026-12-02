import { readdirSync } from "node:fs";
import { join } from "node:path";
import { openLedger, verifyLedgerIntegrity } from "../../ledger/ledger.js";
import { hasProtectedLedgerMarker, PROTECTED_LEDGER_MARKER } from "../../ledger/encryption/protectedProfile.js";
import { openSealedMetadata } from "../../ledger/encryption/ledgerCipher.js";
import { readEventPayload } from "../../session/eventPayload.js";
import { loadBlobPlaintext, maybeBlobIdFromPayloadPath } from "../../storage/blobs/blobStore.js";
import { pathExists } from "../../utils/fs.js";
import type { TrustContext } from "../../trust/index.js";
import { readSessionStoreMarker } from "../../persistence/openSessionEventStore.js";
import { isLegacyLedgerBlob } from "../../ledger/encryption/legacyBlob.js";

export function assertProtectedBackupCopy(workspace: string, trust: TrustContext, options: { now?: number; localSource?: boolean } = {}): void {
  if (!hasProtectedLedgerMarker(workspace)) throw new Error(`protected backup requires ${PROTECTED_LEDGER_MARKER}`);
  const backend = readSessionStoreMarker(workspace);
  if (backend !== null && backend !== "sqlite") throw new Error("protected backup requires the SQLite session store");
  for (const path of [".amc/unsigned/evidence.sqlite", ".amc/guard_events.sqlite", ".amc/postgres-store.json"]) {
    if (pathExists(join(workspace, path))) throw new Error(`protected backup refuses unsupported evidence store: ${path}`);
  }
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const tables = ledger.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'a4_%' OR name LIKE 'action_%' OR name IN ('outcome_events', 'amc_guard_events'))").all() as { name: string }[];
    for (const { name } of tables) {
      if (ledger.db.prepare(`SELECT 1 FROM "${name.replaceAll('"', '""')}" LIMIT 1`).get()) {
        throw new Error(`protected backup refuses unsupported evidence stream: ${name}`);
      }
    }
    for (const event of ledger.getAllEvents()) {
      openSealedMetadata(workspace, event.id, event.meta_json);
      if (readEventPayload(workspace, event).status === "missing") {
        throw new Error(`protected backup cannot authenticate payload of event ${event.id}`);
      }
    }
  } finally {
    ledger.close();
  }
  const blobRoot = join(workspace, ".amc", "blobs");
  if (pathExists(blobRoot)) {
    for (const entry of readdirSync(blobRoot, { withFileTypes: true })) {
      const path = join(".amc", "blobs", entry.name);
      if (entry.isFile() && (maybeBlobIdFromPayloadPath(path) || isLegacyLedgerBlob(path))) loadBlobPlaintext(workspace, path);
      else if (!entry.isFile() || !["index.jsonl", "index.jsonl.sig"].includes(entry.name)) {
        throw new Error(`protected backup refuses unrecognized or legacy blob storage: ${path}`);
      }
    }
  }
  const verified = verifyLedgerIntegrity(workspace, { trust, now: options.now });
  if (!verified.ok || verified.payloadsNotEvaluated?.length) {
    throw new Error(`protected backup ledger verification failed: ${[...verified.errors, ...(verified.payloadsNotEvaluated ?? [])].join("; ")}`);
  }
  if (!verified.trustRoot.anchored && !(options.localSource && verified.trustRoot.monitorAdmission?.status === "admitted")) {
    throw new Error("protected backup ledger requires an admitted monitor trust root");
  }
}
