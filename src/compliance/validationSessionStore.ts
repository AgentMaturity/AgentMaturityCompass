import { closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLedger, type Ledger } from "../ledger/ledger.js";
import { jsonlEventsPath, jsonlSessionsPath, visitEventRows } from "../persistence/jsonl/jsonlEventLog.js";
import { readSelectedSessionRecords } from "../persistence/jsonl/sessionRecords.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { containedExists, readContainedOrNull, readContainedStream } from "../utils/containedFs.js";
import { oneLineText } from "../utils/terminalEscape.js";

const MAX_WINDOW_BYTES = 16 * 1024 * 1024;
const MAX_WINDOW_EVENTS = 4000;
const MAX_WINDOW_SESSIONS = 256;
const MAX_SQLITE_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const SQLITE = ".amc/evidence.sqlite";
const JSONL_EVENTS = jsonlEventsPath(".");
const JSONL_RECORDS = jsonlSessionsPath(".");
const SQLITE_FILES = [SQLITE, `${SQLITE}-wal`, `${SQLITE}-journal`] as const;
const BACKEND_MARKER = ".amc/session-store.json";

interface StoredRows {
  events: EvidenceEvent[];
  records: SessionRecord[];
  boundaries: ReadonlyMap<string, SessionBoundary>;
  unlinked: ReadonlySet<string>;
}
type SessionBoundary = { first: EvidenceEvent; last: EvidenceEvent };
type Window = { readonly since: number; readonly now: number };

interface ValidationLedgerSnapshot {
  readonly ledger: Ledger;
  close(): void;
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
  constructor(limit: string, sessionId?: string) {
    const where = sessionId === undefined ? "The evidence window" : `The evidence window including session "${oneLineText(sessionId)}"`;
    super(`${where} exceeds its ${limit} limit. Use a narrower --since window or exclude that activity.`);
  }
}

export class ValidationSnapshotLimitError extends Error {
  constructor() {
    super("The SQLite ledger and its sidecars exceed the 64 MiB snapshot limit. Use a smaller signed workspace ledger.");
  }
}

function copyLedgerFile(workspace: string, file: string, snapshot: string, remaining: number): number {
  return readContainedStream(workspace, file, (source, opened) => {
    if (opened.size > remaining) throw new ValidationSnapshotLimitError();
    const destination = openSync(join(snapshot, file), "wx", 0o600);
    const buffer = Buffer.allocUnsafe(64 * 1024);
    try {
      for (let copied = 0; copied < opened.size;) {
        const bytes = readSync(source, buffer, 0, Math.min(buffer.length, opened.size - copied), null);
        if (bytes === 0) throw new Error("Evidence database shrank during its capture");
        for (let written = 0; written < bytes;) {
          const count = writeSync(destination, buffer, written, bytes - written);
          if (count === 0) throw new Error("Evidence database capture write made no progress");
          written += count;
        }
        copied += bytes;
      }
    } finally {
      closeSync(destination);
    }
    return opened.size;
  }) ?? 0;
}

/** SQLite opens only private copies of no-follow inputs. WAL is part of the same capture. */
export function captureValidationLedgerSnapshot(workspace: string): ValidationLedgerSnapshot | null {
  if (!containedExists(workspace, SQLITE)) return null;
  const unchanged = assertStable(workspace, [BACKEND_MARKER, ...SQLITE_FILES]);
  const snapshot = mkdtempSync(join(tmpdir(), "amc-validation-ledger-"));
  const discard = () => rmSync(snapshot, { recursive: true, force: true });
  try {
    mkdirSync(join(snapshot, ".amc"), { mode: 0o700 });
    let remaining = MAX_SQLITE_SNAPSHOT_BYTES;
    for (const file of SQLITE_FILES) remaining -= copyLedgerFile(workspace, file, snapshot, remaining);
    unchanged();
    const ledger = openLedger(snapshot, { readonly: true });
    return { ledger, close() { try { ledger.close(); } finally { discard(); } } };
  } catch (error) {
    discard();
    throw error;
  }
}

export function openValidationLedgerSnapshot<T>(workspace: string, read: (ledger: Ledger) => T): T | null {
  const snapshot = captureValidationLedgerSnapshot(workspace);
  if (!snapshot) return null;
  try {
    return read(snapshot.ledger);
  } finally {
    snapshot.close();
  }
}

function windowCapture(window: Window) {
  const events: EvidenceEvent[] = [], ids = new Set<string>(), unlinked = new Set<string>();
  let bytes = 0;
  const add = (row: EvidenceEvent, previous: string, size?: number) => {
    if (!Number.isSafeInteger(row.ts) || row.ts < window.since || row.ts > window.now) return;
    ids.add(row.session_id);
    if (ids.size > MAX_WINDOW_SESSIONS) throw new ValidationWindowLimitError(`${MAX_WINDOW_SESSIONS} sessions`, row.session_id);
    if (events.length >= MAX_WINDOW_EVENTS) throw new ValidationWindowLimitError(`${MAX_WINDOW_EVENTS} rows`, row.session_id);
    bytes += size ?? Buffer.byteLength(JSON.stringify(row));
    if (bytes > MAX_WINDOW_BYTES) throw new ValidationWindowLimitError("16 MiB of event rows", row.session_id);
    if (row.prev_event_hash !== previous) unlinked.add(row.id);
    events.push(row);
  };
  return { events, ids, unlinked, add };
}

function readJsonlWindow(workspace: string, window: Window): StoredRows {
  const captured = windowCapture(window);
  let previous = "GENESIS";
  visitEventRows(workspace, (row, bytes) => {
    captured.add(row, previous, bytes);
    previous = row.event_hash;
  });
  const boundaries = new Map<string, SessionBoundary>();
  if (captured.ids.size) visitEventRows(workspace, row => {
    if (!captured.ids.has(row.session_id)) return;
    const first = boundaries.get(row.session_id)?.first ?? row;
    boundaries.set(row.session_id, { first, last: row });
  });
  return { events: captured.events, boundaries, unlinked: captured.unlinked,
    records: [...readSelectedSessionRecords(workspace, captured.ids).values()] };
}

function readSqliteWindow(ledger: Ledger, window: Window): StoredRows {
  const captured = windowCapture(window);
  const windowRows = ledger.db.prepare(`SELECT e.*,
    (SELECT p.event_hash FROM evidence_events p WHERE p.rowid < e.rowid ORDER BY p.rowid DESC LIMIT 1) AS previous
    FROM evidence_events e WHERE e.ts BETWEEN ? AND ? ORDER BY e.rowid`);
  for (const result of windowRows.iterate(window.since, window.now)) {
    const { previous, ...row } = result as EvidenceEvent & { previous: string | null };
    captured.add(row, previous ?? "GENESIS");
  }
  const boundaries = new Map<string, SessionBoundary>(), records: SessionRecord[] = [];
  const first = ledger.db.prepare("SELECT * FROM evidence_events WHERE session_id = ? ORDER BY rowid LIMIT 1");
  const last = ledger.db.prepare("SELECT * FROM evidence_events WHERE session_id = ? ORDER BY rowid DESC LIMIT 1");
  const session = ledger.db.prepare("SELECT * FROM sessions WHERE session_id = ?");
  for (const id of captured.ids) {
    const start = first.get(id) as EvidenceEvent;
    const end = last.get(id) as EvidenceEvent;
    boundaries.set(id, { first: start, last: end });
    const record = session.get(id) as SessionRecord | undefined;
    if (record) records.push(record);
  }
  return { events: captured.events, records, boundaries, unlinked: captured.unlinked };
}

export function readValidationSessionRows(workspace: string, backend: "sqlite" | "jsonl", window: Window, ledger?: Ledger | null): StoredRows {
  if (backend === "jsonl") return readJsonlWindow(workspace, window);
  const observed = ledger === undefined ? openValidationLedgerSnapshot(workspace, captured => readSqliteWindow(captured, window))
    : ledger === null ? null : readSqliteWindow(ledger, window);
  return observed ?? { events: [], records: [], boundaries: new Map(), unlinked: new Set() };
}
