import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, constants, fstatSync, fsyncSync, openSync } from "node:fs";
import { signHexDigestWith } from "../../src/crypto/keys.js";
import { cachedSigningKey } from "../../src/keys/cachedSigningKey.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { jsonlEventsPath, jsonlSessionsPath, serializeEventRow } from "../../src/persistence/jsonl/jsonlEventLog.js";
import type { SessionLifecycleLine } from "../../src/persistence/jsonl/sessionRecords.js";
import { openSessionSealBoundary } from "../../src/session/sessionSealBoundary.js";
import { openSessionEventStore } from "../../src/persistence/openSessionEventStore.js";
import { assertAdmittedSessionRow, buildSessionEventRow, GLOBAL_GENESIS } from "../../src/persistence/sessionEventRows.js";
import type { SessionStoreAppendInput } from "../../src/persistence/sessionEventStore.js";
import { inCheckPass } from "../../src/utils/checkPass.js";
import { sha256Hex } from "../../src/utils/hash.js";

const EVENTS_PER_SESSION = 10;
const SESSIONS_PER_SQLITE_BATCH = 100;
const binarySha256 = sha256Hex("fixture");
const runtime = "unknown" as const;
const emptyPayload = { path: null, sha: sha256Hex(""), blobRef: null };

function scaleRows(index: number, sessionId: string, sessions: number, marker: string): SessionStoreAppendInput[] {
  return Array.from({ length: EVENTS_PER_SESSION }, (_, sequence) => ({
    sessionId,
    runtime,
    eventType: "audit",
    meta: { note: index === sessions - 1 && sequence === EVENTS_PER_SESSION - 1 ? marker : "scale fixture note" }
  }));
}

async function seedSqlite(workspace: string, sessions: number, marker: string): Promise<string> {
  const ledger = openLedger(workspace);
  let lastId = "";
  try {
    for (let start = 0; start < sessions; start += SESSIONS_PER_SQLITE_BATCH) {
      // These metadata-only fixture transactions cannot change the signing key set.
      ledger.db.transaction(inCheckPass(() => {
        const end = Math.min(start + SESSIONS_PER_SQLITE_BATCH, sessions);
        const ids = Array.from({ length: end - start }, (_, offset) => `scale-session-${start + offset}`);
        for (const sessionId of ids) ledger.startSession({ sessionId, runtime, binaryPath: "fixture", binarySha256 });
        const rows = ids.flatMap((sessionId, offset) => scaleRows(start + offset, sessionId, sessions, marker));
        lastId = ledger.appendEvidenceBatch(rows, { autoLink: false }).at(-1)!.id;
        for (const sessionId of ids) ledger.sealSession(sessionId);
      }))();
      // Nested seals publish on the next microtask, after the outer transaction commits.
      await Promise.resolve();
      if (start === 0 && openSessionSealBoundary(workspace, "sqlite").cutoverEventCount === null)
        throw new Error("The first committed batch did not record a SQLite session seal checkpoint.");
    }
  } finally {
    ledger.close();
  }
  return lastId;
}

// The test owns both empty files. Use the production wire format and signer,
// with one flush per file since writer crash durability is outside this fixture.
function withEmptyFixtureFile<T>(path: string, write: (fd: number) => T): T {
  const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size !== 0) throw new Error("scale fixture requires an empty JSONL store");
    const result = write(fd);
    fsyncSync(fd);
    return result;
  } finally {
    closeSync(fd);
  }
}

function seedJsonl(workspace: string, sessions: number, marker: string): string {
  const key = cachedSigningKey(workspace, "ledger-row")();
  const sign = (digest: string) => signHexDigestWith(key, digest);
  let head = GLOBAL_GENESIS;
  let lastId = "";
  return withEmptyFixtureFile(jsonlEventsPath(workspace), eventFile =>
    withEmptyFixtureFile(jsonlSessionsPath(workspace), lifecycleFile => {
      for (let index = 0; index < sessions; index++) {
        const sessionId = `scale-session-${index}`;
        const ts = Date.now();
        const start: SessionLifecycleLine = {
          op: "start", session_id: sessionId, started_ts: ts, runtime, binary_path: "fixture", binary_sha256: binarySha256
        };
        const eventLines = scaleRows(index, sessionId, sessions, marker).map(input => {
          assertAdmittedSessionRow(input);
          lastId = randomUUID();
          const row = buildSessionEventRow({ id: lastId, ts, input, metaJson: JSON.stringify(input.meta),
            stored: emptyPayload, prevHash: head, sign });
          head = row.event_hash;
          return serializeEventRow(row);
        });
        const seal: SessionLifecycleLine = {
          op: "seal", session_id: sessionId, ended_ts: ts, session_final_event_hash: head, session_seal_sig: sign(head)
        };
        appendFileSync(eventFile, `${eventLines.join("\n")}\n`);
        appendFileSync(lifecycleFile, `${JSON.stringify(start)}\n${JSON.stringify(seal)}\n`);
      }
      return lastId;
    })
  );
}

export async function seedSubjectSearchScale(workspace: string, backend: "sqlite" | "jsonl", sessions: number, marker: string): Promise<string> {
  openSessionEventStore(workspace, backend).close();
  return backend === "sqlite" ? seedSqlite(workspace, sessions, marker) : seedJsonl(workspace, sessions, marker);
}
