import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { openLedger } from "../src/ledger/ledger.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { beginStoredSessionMetadataVerification, verifyStoredSessionEvents } from "../src/persistence/sessionStoreVerification.js";
import { SessionService } from "../src/session/sessionService.js";
import { loadListableSessionHistory, loadScopedSessionEventHistory } from "../src/session/sessionEventHistory.js";
import { sha256Hex } from "../src/utils/hash.js";

const OPEN = { agentId: "default", harnessVersion: "test", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function workspace(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-history-verdicts-")));
  roots.push(root);
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  return root;
}

/** One opened and closed native session; returns its id. */
function closedSession(root: string): string {
  const service = new SessionService(root);
  service.open(OPEN);
  const sessionId = service.sessionId;
  service.close({ reason: "complete" });
  return sessionId;
}

function storedRows(root: string, sessionId: string) {
  const store = openSessionEventStore(root, undefined, { readOnly: true });
  try { return { events: store.readAllEvents(), record: store.readSessionRecord(sessionId)! }; } finally { store.close(); }
}

describe("streamed session metadata verification", () => {
  it("refuses events after lifecycle records and any use after it finished", () => {
    const root = workspace(), sessionId = closedSession(root), { events, record } = storedRows(root, sessionId);
    const verifier = beginStoredSessionMetadataVerification(root, {}, () => false);
    for (const event of events) expect(verifier.visitEvent(event)).toBe(true);
    expect(verifier.visitSessionRecord(record)).toBe(true);
    expect(() => verifier.visitEvent(events[0]!)).toThrow("Session events must precede lifecycle verification");
    expect(verifier.finish()).toMatchObject({ ok: true, errors: [] });
    expect(() => verifier.finish()).toThrow("Session snapshot verification has already finished");
    expect(() => verifier.visitSessionRecord(record)).toThrow("Session snapshot verification has already finished");
  });

  it("fails a verified history whose sessions have no lifecycle records", () => {
    const root = workspace(), sessionId = closedSession(root), { events } = storedRows(root, sessionId);
    const ledger = openLedger(root, { readonly: true });
    const records = (() => { try { return ledger.getAllSessions(); } finally { ledger.close(); } })();
    expect(verifyStoredSessionEvents(root, events, { sessionRecords: records }).ok).toBe(true);
    const missing = verifyStoredSessionEvents(root, events, { sessionRecords: [] });
    expect(missing.ok).toBe(false);
    // One finding per event whose session has no lifecycle record.
    expect(missing.errors).toEqual(events.map(event => `Event ${event.id} references missing session ${event.session_id}`));
  });

  it("stays inactive and fails when the local ledger key does not match the independent pin", () => {
    const root = workspace(), sessionId = closedSession(root), { events, record } = storedRows(root, sessionId);
    const verifier = beginStoredSessionMetadataVerification(root, { localAuthorityOnly: true, expectedMonitorFingerprint: "0".repeat(64) }, () => false);
    expect(verifier.visitEvent(events[0]!)).toBe(false);
    expect(verifier.visitSessionRecord(record)).toBe(false);
    const result = verifier.finish();
    expect(result.ok).toBe(false);
    expect(result.errors).toContain("The ledger key does not match the independent pin");
  });
});

describe("session history listings", () => {
  it("lists each session whose seal does not verify as unreadable instead of refusing the whole store", () => {
    const root = workspace(), good = closedSession(root), forged = [closedSession(root), closedSession(root)];
    const ledger = openLedger(root);
    try {
      // Corrupt only two seals in this disposable fixture; the event chain is untouched.
      ledger.db.exec("DROP TRIGGER protect_sessions_sealed_immutable");
      for (const sessionId of forged) {
        expect(ledger.db.prepare("UPDATE sessions SET session_seal_sig = ? WHERE session_id = ?")
          .run(Buffer.alloc(64).toString("base64"), sessionId).changes).toBe(1);
      }
    } finally { ledger.close(); }
    const { history, unreadable } = loadListableSessionHistory(root);
    expect(unreadable.map(entry => [entry.sessionId, entry.code]).sort()).toEqual(forged.map(id => [id, "TAMPERED"]).sort());
    const listed = history.sessions.map(record => record.session_id);
    expect(listed).toContain(good);
    for (const sessionId of forged) expect(listed).not.toContain(sessionId);
  });

  it("reports a session that is both unreadable and badly sealed once, as tampered", () => {
    const root = workspace(), good = closedSession(root), both = closedSession(root);
    const ledger = openLedger(root);
    try {
      for (const row of ledger.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'sessions'").all() as Array<{ name: string }>) {
        ledger.db.exec(`DROP TRIGGER ${row.name}`);
      }
      // The record no longer matches its signed opening, and its seal signature is forged.
      expect(ledger.db.prepare("UPDATE sessions SET binary_path = ?, session_seal_sig = ? WHERE session_id = ?")
        .run("someone-else", Buffer.alloc(64).toString("base64"), both).changes).toBe(1);
    } finally { ledger.close(); }
    const { history, unreadable } = loadListableSessionHistory(root);
    expect(unreadable.filter(entry => entry.sessionId === both).map(entry => entry.code)).toEqual(["TAMPERED"]);
    expect(history.sessions.map(record => record.session_id)).toContain(good);
  });

  it("refuses a scoped export without an exact target session", () => {
    const root = workspace();
    expect(() => loadScopedSessionEventHistory({ workspace: root }, "export")).toThrow("Scoped export requires an exact target session.");
    expect(() => loadScopedSessionEventHistory({ workspace: root, sessionId: "a" }, "export", "b"))
      .toThrow("Scoped export requires an exact target session.");
  });
});
