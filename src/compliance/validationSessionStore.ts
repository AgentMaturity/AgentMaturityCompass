import { lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLedger, type Ledger } from "../ledger/ledger.js";
import { readEventRows } from "../persistence/jsonl/jsonlEventLog.js";
import { readSessionRecords } from "../persistence/jsonl/sessionRecords.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { containedExists, readContainedOrNull } from "../utils/containedFs.js";

const MAX_LEDGER_BYTES = 64 * 1024 * 1024;
const MAX_SESSION_BYTES = 16 * 1024 * 1024;
const MAX_EVENTS = 100_000;
const MAX_SESSIONS = 25_000;
const SQLITE = ".amc/evidence.sqlite";
const JSONL_EVENTS = ".amc/jsonl/events.jsonl";
const JSONL_RECORDS = ".amc/jsonl/sessions.jsonl";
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

function checkLimits(rows: StoredRows): StoredRows {
  if (rows.events.length > MAX_EVENTS || rows.records.length > MAX_SESSIONS) throw new Error("Session evidence exceeds its row limit");
  return rows;
}

function readJsonlRows(workspace: string): StoredRows {
  const unchanged = assertStable(workspace, [BACKEND_MARKER, JSONL_EVENTS, JSONL_RECORDS]);
  const events = readEventRows(workspace, MAX_LEDGER_BYTES);
  const records = [...readSessionRecords(workspace, MAX_SESSION_BYTES).values()];
  unchanged();
  return checkLimits({ events, records });
}

/** SQLite opens only private copies of bounded no-follow inputs. WAL is part of the same capture. */
export function openValidationLedgerSnapshot<T>(workspace: string, read: (ledger: Ledger) => T): T | null {
  if (!containedExists(workspace, SQLITE)) return null;
  const unchanged = assertStable(workspace, [BACKEND_MARKER, ...SQLITE_FILES]);
  const snapshot = mkdtempSync(join(tmpdir(), "amc-validation-ledger-"));
  try {
    mkdirSync(join(snapshot, ".amc"), { mode: 0o700 });
    let remaining = MAX_LEDGER_BYTES;
    for (const file of SQLITE_FILES) {
      const bytes = readContainedOrNull(workspace, file, remaining);
      if (bytes === null) continue;
      remaining -= bytes.length;
      writeFileSync(join(snapshot, file), bytes, { mode: 0o600, flag: "wx" });
    }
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

export function readValidationSessionRows(workspace: string, backend: "sqlite" | "jsonl"): StoredRows {
  if (backend === "jsonl") return readJsonlRows(workspace);
  return openValidationLedgerSnapshot(workspace, ledger => {
    const events = ledger.db.prepare("SELECT * FROM evidence_events ORDER BY rowid LIMIT ?").all(MAX_EVENTS + 1) as EvidenceEvent[];
    const records = ledger.db.prepare("SELECT * FROM sessions LIMIT ?").all(MAX_SESSIONS + 1) as SessionRecord[];
    return checkLimits({ events, records });
  }) ?? { events: [], records: [] };
}
