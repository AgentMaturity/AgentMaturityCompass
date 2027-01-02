/**
 * Workspaces with signed ledger checkpoints that need no OpenSSL and no network. The time authority configured here is
 * pinned by no trust list, so each checkpoint is signed with the monitor key and written, and stays pending. Tests that
 * use these helpers never skip.
 */
import Database from "better-sqlite3";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, vi } from "vitest";
import { openLedger } from "../../src/ledger/ledger.js";
import { closeAllSqlitePools } from "../../src/storage/sqlitePool.js";
import { checkpointLedger } from "../../src/time/checkpoint.js";
import { initWorkspace, loadAMCConfig, saveAMCConfig, signAmcConfig } from "../../src/workspace.js";

/** A fresh AMC home: this machine holds no record of where any evidence ended (an auditor, CI, a restored home). */
export function freshHome(roots: string[]): string {
  const home = mkdtempSync(join(tmpdir(), "amc-checkpoint-home-"));
  roots.push(home);
  vi.stubEnv("AMC_HOME", home);
  return home;
}

export function checkpointWorkspace(roots: string[], path = mkdtempSync(join(tmpdir(), "amc-checkpoint-ws-"))): string {
  roots.push(path);
  initWorkspace({ workspacePath: path, trustBoundaryMode: "isolated" });
  return path;
}

/** One sealed session with one event per line. Not `inline`: each line is a file of its own, locked with the keys of the folder. */
export function appendSession(root: string, sessionId: string, lines: readonly string[], inline = true): void {
  const ledger = openLedger(root);
  try {
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: "fixture" });
    for (const line of lines) ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "stdout", payload: line, inline });
    ledger.sealSession(sessionId);
  } finally { ledger.close(); closeAllSqlitePools(); }
}

/** A time authority no trust list pins: each checkpoint is signed with the monitor key, written, and stays pending. */
export function enableCheckpoints(root: string): void {
  const config = loadAMCConfig(root);
  config.time = { required: false, tsa: [{ name: "unpinned", url: "https://tsa.invalid/", anchorIds: ["unpinned-anchor"] }] } as typeof config.time;
  saveAMCConfig(root, config);
  signAmcConfig(root);
}

/** What a writer of the workspace files without a signing key can do: remove whole sessions from the ledger. */
export function removeSessions(root: string, sessionIds: readonly string[]): void {
  const db = new Database(join(root, ".amc", "evidence.sqlite"));
  try {
    for (const trigger of ["no_delete_evidence", "no_delete_sessions"]) db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
    for (const id of sessionIds) {
      db.prepare("DELETE FROM evidence_events WHERE session_id = ?").run(id);
      db.prepare("DELETE FROM sessions WHERE session_id = ?").run(id);
    }
  } finally { db.close(); }
}

/** Something unrelated to checkpoints breaks the chain: one session's row signatures no longer verify. */
export function breakRowSignatures(root: string, sessionId: string): void {
  const db = new Database(join(root, ".amc", "evidence.sqlite"));
  try {
    for (const trigger of ["no_update_evidence", "protect_evidence_immutable"]) db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
    db.prepare("UPDATE evidence_events SET writer_sig = 'invalid-fixture-signature' WHERE session_id = ?").run(sessionId);
  } finally { db.close(); }
}

/** The signed row a timestamped checkpoint leaves in the ledger, in its own sealed session. */
export function appendCheckpointRow(root: string, checkpointSequence: number): void {
  const ledger = openLedger(root);
  try {
    const meta = { checkpointSequence, checkpointSha256: "a".repeat(64), tokenSha256: "b".repeat(64) };
    const sessionId = `time-checkpoint-${checkpointSequence}`;
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "amc-time-checkpoint", binarySha256: "fixture" });
    ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "time/checkpoint", payload: JSON.stringify(meta), payloadExt: "json", inline: true, meta });
    ledger.sealSession(sessionId);
  } finally { ledger.close(); closeAllSqlitePools(); }
}

/** Two sealed sessions, checkpoint 1 over the second one's seal, then a third session after it. */
export async function checkpointedWorkspace(roots: string[], path?: string): Promise<string> {
  const root = checkpointWorkspace(roots, path);
  appendSession(root, "before", ["one", "two"]);
  appendSession(root, "covered", ["three"]);
  enableCheckpoints(root);
  expect(await checkpointLedger(root)).toMatchObject({ sequence: 1, status: "pending" });
  appendSession(root, "after", ["four"]);
  return root;
}
