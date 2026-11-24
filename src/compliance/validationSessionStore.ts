import { closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLedger, type Ledger } from "../ledger/ledger.js";
import { jsonlEventsPath, jsonlSessionsPath, visitEventRows } from "../persistence/jsonl/jsonlEventLog.js";
import { readSelectedSessionRecords } from "../persistence/jsonl/sessionRecords.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { containedExists, readContainedOrNull, readContainedStream } from "../utils/containedFs.js";

const MAX_WINDOW_BYTES = 16 * 1024 * 1024;
const MAX_WINDOW_EVENTS = 4000;
const MAX_WINDOW_SESSIONS = 256;
const SQLITE = ".amc/evidence.sqlite";
const JSONL_EVENTS = jsonlEventsPath(".");
const JSONL_RECORDS = jsonlSessionsPath(".");
const SQLITE_FILES = [SQLITE, `${SQLITE}-wal`, `${SQLITE}-journal`] as const;
const BACKEND_MARKER = ".amc/session-store.json";

interface StoredRows {
  events: EvidenceEvent[];
  records: SessionRecord[];
}

export function selectedValidationBackend(workspace: string): "sqlite" | "jsonl" {
  const bytes = readContainedOrNull(workspace, BACKEND_MARKER, 4096);
  if (bytes === null) {
    if (containedExists(workspace, JSONL_EVENTS) || containedExists(workspace, JSONL_RECORDS)) throw new Error("Missing backend marker");
    return "sqlite";
  }
  const marker = JSON.parse(bytes.toString("utf8")) as { v?: unknown; backend?: unknown } | null;
  if (marker?.v !== 1 || (marker.backend !== "sqlite" && marker.backend !== "jsonl")) throw new Error("Unsupported backend marker");
  return marker.backend;
}

function assertStable(workspace: string, files: readonly string[]): () => void {
  const stamp = () => files.map(file => {
    if (!containedExists(workspace, file)) return null;
    const stat = lstatSync(join(workspace, file));
    return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs];
  });
  const initial = JSON.stringify(stamp());
  return () => {
    if (initial !== JSON.stringify(stamp())) throw new Error("Evidence inputs changed while being read");
  };
}

export function ensureValidationInputsStable(workspace: string): () => void {
  return assertStable(workspace, [BACKEND_MARKER, JSONL_EVENTS, JSONL_RECORDS, ...SQLITE_FILES]);
}

export class ValidationWindowLimitError extends Error {
  constructor(limit: string) {
    super(`The session evidence window exceeds its ${limit} limit. Use a narrower --since window.`);
  }
}

function copyLedgerFile(workspace: string, file: string, snapshot: string): void {
  readContainedStream(workspace, file, (source, opened) => {
    const destination = openSync(join(snapshot, file), "wx", 0o600);
    const buffer = Buffer.allocUnsafe(64 * 1024);
    try {
      for (let copied = 0; copied < opened.size;) {
        const bytes = readSync(source, buffer, 0, Math.min(buffer.length, opened.size - copied), null);
        if (bytes === 0) throw new Error("Evidence database shrank during its capture");
        for (let written = 0; written < bytes;) written += writeSync(destination, buffer, written, bytes - written);
        copied += bytes;
      }
    } finally {
      closeSync(destination);
    }
  });
}

/** SQLite opens only private copies of no-follow inputs. WAL is part of the same capture. */
export function openValidationLedgerSnapshot<T>(workspace: string, read: (ledger: Ledger) => T): T | null {
  if (!containedExists(workspace, SQLITE)) return null;
  const unchanged = assertStable(workspace, [BACKEND_MARKER, ...SQLITE_FILES]);
  const snapshot = mkdtempSync(join(tmpdir(), "amc-validation-ledger-"));
  try {
    mkdirSync(join(snapshot, ".amc"), { mode: 0o700 });
    for (const file of SQLITE_FILES) copyLedgerFile(workspace, file, snapshot);
    unchanged();
    const ledger = openLedger(snapshot, { readonly: true });
    try {
      return read(ledger);
    } finally {
      ledger.close();
    }
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
  }
}

type Window = { readonly since: number; readonly now: number };
type VisitRows = (visit: (row: EvidenceEvent, bytes?: number) => void) => void;

function boundedSessionIds(ids: Iterable<string>): Set<string> {
  const sessionIds = new Set<string>();
  for (const id of ids) {
    sessionIds.add(id);
    if (sessionIds.size > MAX_WINDOW_SESSIONS) throw new ValidationWindowLimitError(`${MAX_WINDOW_SESSIONS} sessions`);
  }
  return sessionIds;
}

function selectEvidenceRows(sessionIds: ReadonlySet<string>, visitRows: VisitRows): EvidenceEvent[] {
  const events: EvidenceEvent[] = [];
  let bytes = 0;
  if (sessionIds.size) visitRows((row, rowBytes) => {
    if (!sessionIds.has(row.session_id)) return;
    if (events.length >= MAX_WINDOW_EVENTS) throw new ValidationWindowLimitError(`${MAX_WINDOW_EVENTS} rows`);
    bytes += rowBytes ?? Buffer.byteLength(JSON.stringify(row));
    if (bytes > MAX_WINDOW_BYTES) throw new ValidationWindowLimitError("16 MiB of event rows");
    events.push(row);
  });
  return events;
}

function readJsonlWindow(workspace: string, window: Window): StoredRows {
  const ids = new Set<string>();
  visitEventRows(workspace, row => {
    if (!Number.isSafeInteger(row.ts) || row.ts < window.since || row.ts > window.now) return;
    ids.add(row.session_id);
    if (ids.size > MAX_WINDOW_SESSIONS) throw new ValidationWindowLimitError(`${MAX_WINDOW_SESSIONS} sessions`);
  });
  const events = selectEvidenceRows(ids, visit => visitEventRows(workspace, visit));
  return { events, records: ids.size ? [...readSelectedSessionRecords(workspace, ids).values()] : [] };
}

export function readValidationSessionRows(workspace: string, backend: "sqlite" | "jsonl", window: Window): StoredRows {
  if (backend === "jsonl") return readJsonlWindow(workspace, window);
  return openValidationLedgerSnapshot(workspace, ledger => {
    const selected = ledger.db.prepare("SELECT DISTINCT session_id FROM evidence_events WHERE ts BETWEEN ? AND ? LIMIT ?")
      .pluck().iterate(window.since, window.now, MAX_WINDOW_SESSIONS + 1) as IterableIterator<string>;
    const sessionIds = boundedSessionIds(selected);
    const visitRows: VisitRows = visit => {
      const placeholders = [...sessionIds].map(() => "?").join(", ");
      const selectedRows = ledger.db.prepare(`SELECT * FROM evidence_events WHERE session_id IN (${placeholders}) ORDER BY rowid`);
      for (const row of selectedRows.iterate(...sessionIds)) visit(row as EvidenceEvent);
    };
    const events = selectEvidenceRows(sessionIds, visitRows);
    const lookup = ledger.db.prepare("SELECT * FROM sessions WHERE session_id = ?");
    const records = [...sessionIds].flatMap(id => {
      const record = lookup.get(id) as SessionRecord | undefined;
      return record === undefined ? [] : [record];
    });
    return { events, records };
  }) ?? { events: [], records: [] };
}
