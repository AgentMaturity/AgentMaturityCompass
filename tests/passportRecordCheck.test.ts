import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, test, vi } from "vitest";
import { verifyLedgerForIssuance } from "../src/ledger/issuanceVerification.js";
import { openLedger } from "../src/ledger/ledger.js";
import { capturePassportCollection } from "../src/passport/passportInputs.js";
import { defaultPassportPolicy } from "../src/passport/passportPolicySchema.js";
import { initWorkspace } from "../src/workspace.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

test("a passport checks the record once more at the end: new rows are fine, a changed row is not", () => {
  const workspace = mkdtempSync(join(tmpdir(), "amc-passport-record-"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "passport-record-fixture");
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    pinWorkspaceMonitor(workspace);
    expect(verifyLedgerForIssuance(workspace).errors).toEqual([]);
    const collection = capturePassportCollection({ workspace, scopeType: "WORKSPACE", scopeId: "workspace", policy: defaultPassportPolicy() }, Date.now());
    collection.assertCurrent();
    const ledger = openLedger(workspace);
    try {
      const sessionId = "passport-another-session";
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: "0".repeat(64) });
      ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "audit", payload: "{}", payloadExt: "json", inline: true, meta: { auditType: "FIXTURE" } });
      ledger.sealSession(sessionId);
    } finally { ledger.close(); }
    collection.checkRecordAgain();
    expect(() => collection.assertCurrent()).not.toThrow();
    const db = new Database(join(workspace, ".amc", "evidence.sqlite"));
    try {
      const guards = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").all() as Array<{ name: string; sql: string }>;
      for (const { name } of guards) db.exec(`DROP TRIGGER "${name}"`);
      db.prepare("UPDATE evidence_events SET writer_sig = '00' WHERE session_id = 'passport-another-session'").run();
      for (const { sql } of guards) db.exec(sql);
    } finally { db.close(); }
    collection.checkRecordAgain();
    expect(() => collection.assertCurrent()).toThrow("passport consumed collection changed while signing");
  } finally { vi.unstubAllEnvs(); rmSync(workspace, { recursive: true, force: true }); }
}, 60_000);
