import Database from "better-sqlite3";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { getPrivateKeyPem, signHexDigest } from "../src/crypto/keys.js";
import { jsonlEventsPath, jsonlSessionsPath, serializeEventRow } from "../src/persistence/jsonl/jsonlEventLog.js";
import type { SessionLifecycleLine } from "../src/persistence/jsonl/sessionRecords.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { buildSessionEventRow } from "../src/persistence/sessionEventRows.js";
import { searchSessionSubjects } from "../src/session/sessionSubjectSearch.js";
import { SESSION_SEAL_V2_PREFIX, sessionSealDigest } from "../src/trust/sessionSealFormat.js";
import type { EvidenceEvent } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

type Backend = "sqlite" | "jsonl";
const sessionId = "duplicate-search-fixture";
const marker = "synthetic-subject-for-duplicate-search";
let workspace: string;

beforeEach(() => {
  for (const name of [...AGENT_ENV_MARKERS, "AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_NO_SIGN"]) vi.stubEnv(name, undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-duplicate-search-fixture");
  vi.stubGlobal("process", Object.create(process, { stdin: { value: { isTTY: true } } }));
  workspace = mkdtempSync(join(tmpdir(), "amc-subject-search-duplicates-"));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated", witnessing: false });
});

afterEach(() => {
  lockVault(workspace);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

function seed(backend: Backend): readonly EvidenceEvent[] {
  const store = openSessionEventStore(workspace, backend);
  try {
    const params = { sessionId, runtime: "unknown" as const, binaryPath: "fixture", binarySha256: sha256Hex("fixture") };
    const checkpointSession = "before-duplicate-fixture";
    // Set the seal cutover before the rows under test so the synthetic change does not also break the checkpoint.
    store.startSession({ ...params, sessionId: checkpointSession });
    store.sealSession(checkpointSession);
    store.startSession(params);
    store.appendSessionEvent({ sessionId, runtime: "unknown", eventType: "audit", meta: { note: marker } });
    store.appendSessionEvent({ sessionId, runtime: "unknown", eventType: "audit", meta: { note: "unrelated fixture note" } });
    store.sealSession(sessionId);
    return store.readSessionEvents(sessionId);
  } finally { store.close(); }
}

function replaceSqliteTail(originalId: string, duplicate: EvidenceEvent, seal: string): void {
  const db = new Database(join(workspace, ".amc", "evidence.sqlite"));
  try {
    // The normal schema prohibits duplicate IDs. The reader must also refuse a replaced table with valid signatures.
    db.pragma("foreign_keys = OFF");
    db.transaction(() => {
      db.exec(`CREATE TABLE duplicate_fixture_events AS SELECT * FROM evidence_events ORDER BY rowid;
        DROP TABLE evidence_events;
        ALTER TABLE duplicate_fixture_events RENAME TO evidence_events;
        DROP TRIGGER protect_sessions_sealed_immutable`);
      db.prepare("UPDATE evidence_events SET id = ?, event_hash = ?, writer_sig = ? WHERE id = ?")
        .run(duplicate.id, duplicate.event_hash, duplicate.writer_sig, originalId);
      db.prepare("UPDATE sessions SET session_final_event_hash = ?, session_seal_sig = ? WHERE session_id = ?")
        .run(duplicate.event_hash, seal, sessionId);
    })();
  } finally { db.close(); }
}

function replaceJsonlTail(first: EvidenceEvent, duplicate: EvidenceEvent, seal: string): void {
  writeFileSync(jsonlEventsPath(workspace), `${[first, duplicate].map(serializeEventRow).join("\n")}\n`);
  const path = jsonlSessionsPath(workspace);
  const records = readFileSync(path, "utf8").trimEnd().split("\n").map(line => JSON.parse(line) as SessionLifecycleLine);
  const lines = records.map(record => JSON.stringify(record.op === "seal" && record.session_id === sessionId
    ? { ...record, session_final_event_hash: duplicate.event_hash, session_seal_sig: seal }
    : record));
  writeFileSync(path, `${lines.join("\n")}\n`);
}

test.each(["sqlite", "jsonl"] as const)("subject search refuses a re-signed duplicate event ID in %s", backend => {
  const [first, tail] = seed(backend);
  if (!first || !tail) throw new Error("Duplicate fixture needs two signed events.");
  expect(searchSessionSubjects(workspace, [marker])).toMatchObject({ complete: true,
    hits: [{ eventId: first.id, sessionId, field: "metadata" }] });

  const key = getPrivateKeyPem(workspace, "ledger-row");
  const sign = (digest: string) => signHexDigest(digest, key);
  const duplicate = buildSessionEventRow({
    id: first.id, ts: tail.ts,
    input: { sessionId, runtime: tail.runtime, eventType: tail.event_type, meta: JSON.parse(tail.meta_json) },
    metaJson: tail.meta_json, stored: { path: null, sha: tail.payload_sha256, blobRef: null },
    prevHash: tail.prev_event_hash, sign
  });
  const seal = SESSION_SEAL_V2_PREFIX + sign(sessionSealDigest(sessionId, duplicate.event_hash));
  if (backend === "sqlite") replaceSqliteTail(tail.id, duplicate, seal);
  else replaceJsonlTail(first, duplicate, seal);

  expect(searchSessionSubjects(workspace, [marker])).toMatchObject({ complete: false, hits: [], rowsChecked: 2,
    rowsScanned: 1, trustRoot: null, coverageFailures: ["history-unverified"], contentOmissions: [] });
});
