import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { expect, test } from "vitest";
import { trustTierByEventIdFromBundle } from "../../src/bundles/bundleEvidence.js";

test("the certificate and bundle reader recognizes both historical bridge report shapes", () => {
  const root = mkdtempSync(join(tmpdir(), "amc-report-bundle-"));
  try {
    const folder = join(root, "evidence");
    mkdirSync(folder);
    const db = new Database(join(folder, "evidence.sqlite"));
    try {
      db.exec("CREATE TABLE evidence_events (id TEXT, runtime TEXT, event_type TEXT, meta_json TEXT)");
      const insert = db.prepare("INSERT INTO evidence_events VALUES (?, 'any', ?, ?)");
      const old = { agentId: "default", trustTier: "OBSERVED" };
      insert.run("report", "agent_process_started", JSON.stringify(old));
      insert.run("log", "agent_stdout", JSON.stringify({ ...old, provider: null, runId: "demo", correlationId: null }));
      insert.run("supervised", "agent_process_started", JSON.stringify({ ...old, adapterId: "generic-cli" }));
      const sealed = { ...old, __amcProtectedMetaV1: "unopened" };
      insert.run("opaque", "agent_stdout", JSON.stringify(sealed));
      insert.run("known", "agent_stdout", JSON.stringify({ ...sealed, source: "adapters" }));
      insert.run("gateway", "llm_request", JSON.stringify(old));
    } finally { db.close(); }
    expect(Object.fromEntries(trustTierByEventIdFromBundle(root))).toEqual({
      report: "SELF_REPORTED", log: "SELF_REPORTED", opaque: "SELF_REPORTED", known: "OBSERVED", supervised: "OBSERVED", gateway: "OBSERVED"
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
