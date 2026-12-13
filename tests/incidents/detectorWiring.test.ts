/** P2-26 slice A: detectors run from the ledger append path and open each incident once, with its clock run. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getPublicKeyHistory, verifyHexDigestAny } from "../../src/crypto/keys.js";
import { runDoctorCli } from "../../src/doctor/doctorCli.js";
import { readClockRun } from "../../src/incidents/clockRuntime.js";
import { createIncidentStore, verifyIncidentSignature } from "../../src/incidents/incidentStore.js";
import { openLedger, verifyLedgerIntegrity, type Ledger } from "../../src/ledger/ledger.js";
import { initWorkspace } from "../../src/workspace.js";

vi.setConfig({ testTimeout: 60_000 });
let workspace: string;
let ledger: Ledger;

function audit(meta: Record<string, unknown>): string {
  return ledger.appendEvidence({ sessionId: "p226-detectors", runtime: "unknown", eventType: "audit", payload: JSON.stringify(meta), inline: true,
    meta: { agentId: "default", ...meta } });
}
const incidents = () => createIncidentStore(ledger.db).getOpenIncidents("default");

beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-p226-detectors-")));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  ledger = openLedger(workspace);
  ledger.startSession({ sessionId: "p226-detectors", runtime: "unknown", binaryPath: "fixture", binarySha256: "fixture" });
});
afterEach(() => {
  ledger.close();
  rmSync(workspace, { recursive: true, force: true });
});

describe("detector wiring", () => {
  test("a detector failure preserves the trigger, records a signed audit and fails doctor", async () => {
    createIncidentStore(ledger.db).initTables();
    ledger.db.exec(`CREATE TEMP TRIGGER fail_detector BEFORE INSERT ON incidents
      BEGIN SELECT RAISE(ABORT, 'private fixture detail'); END`);
    const eventId = ledger.db.transaction(() => audit({ auditType: "DRIFT_REGRESSION_DETECTED", driftAdvisoryId: "drift-failure" }))();
    ledger.sealSession("p226-detectors");
    const events = ledger.getAllEvents();
    expect(events.some(row => row.id === eventId)).toBe(true);
    const failures = events.filter(row => JSON.parse(row.meta_json).auditType === "INCIDENT_DETECTOR_FAILED");
    expect(failures).toHaveLength(1);
    const failure = failures[0]!;
    expect(failure.event_type).toBe("audit");
    expect(JSON.parse(failure.meta_json)).toMatchObject({ agentId: "default", subjectId: eventId, severity: "HIGH" });
    expect(JSON.stringify(failure)).not.toContain("private fixture detail");
    expect(verifyHexDigestAny(failure.event_hash, failure.writer_sig, getPublicKeyHistory(workspace, "monitor"))).toBe(true);
    expect(verifyLedgerIntegrity(workspace).chain).toMatchObject({ ok: true });

    const report = await runDoctorCli(workspace);
    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({ id: "incident-detectors", status: "FAIL" }));
    expect(report.text).toContain(failure.id);
    expect(report.text).toContain(eventId);
    expect(report.text).toContain("agent default");
    expect(report.text).not.toContain("private fixture detail");
  });

  test("a failure in the reporting path warns without leaking the error or leaving a partial session", () => {
    createIncidentStore(ledger.db).initTables();
    ledger.db.exec(`CREATE TEMP TRIGGER fail_detector BEFORE INSERT ON incidents
      BEGIN SELECT RAISE(ABORT, 'private detector error'); END;
      CREATE TEMP TRIGGER fail_audit BEFORE INSERT ON evidence_events WHEN NEW.session_id LIKE 'ops-incident_detector_failed-%'
      BEGIN SELECT RAISE(ABORT, 'private audit error'); END`);
    const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    try {
      const id = audit({ auditType: "BREAK_GLASS_ACTION", breakGlassId: "bg-failure" });
      expect(warning).toHaveBeenCalledWith(expect.stringContaining(id), "AmcIncidentDetectorWarning");
      expect(JSON.stringify(warning.mock.calls)).toContain("could not record the failure audit");
      expect(JSON.stringify(warning.mock.calls)).not.toContain("private");
      expect(ledger.getAllEvents().at(-1)?.id).toBe(id);
      expect(ledger.getAllSessions().some(row => row.session_id.startsWith("ops-incident_detector_failed-"))).toBe(false);
    } finally { warning.mockRestore(); }
  });

  test("only an explicitly linked and closed incident acknowledges a failure", async () => {
    createIncidentStore(ledger.db).initTables();
    ledger.db.exec(`CREATE TEMP TRIGGER fail_detector BEFORE INSERT ON incidents
      BEGIN SELECT RAISE(ABORT, 'unavailable'); END`);
    audit({ auditType: "BREAK_GLASS_ACTION", breakGlassId: "bg-closed" });
    ledger.sealSession("p226-detectors");
    const failureId = ledger.getAllEvents().at(-1)!.id;
    const incident = (...args: string[]) => execFileSync(process.execPath, [join(process.cwd(), "dist/cli.js"), "incident", ...args],
      { cwd: workspace, encoding: "utf8" });
    const created = incident("create", "--severity", "high", "--title", "Investigate detection");
    const id = created.match(/incident_[a-f0-9]+/)![0];
    incident("link", id, "--evidence", failureId);
    const status = async () => (await runDoctorCli(workspace)).checks.find(row => row.id === "incident-detectors")?.status;
    expect(await status()).toBe("FAIL");
    incident("close", id, "--resolution", "Reviewed missed event and clock.");
    expect(await status()).toBe("INFO");
    const resolved = (await runDoctorCli(workspace)).checks.find(row => row.id === "incident-detectors");
    expect(resolved?.message).toContain("does not verify the person's role");
    // Simulate a damaged copy of the local evidence store. Ordinary updates are refused.
    ledger.db.exec("DROP TRIGGER protect_causal_edges_immutable");
    ledger.db.prepare("UPDATE causal_edges SET signature = 'invalid' WHERE from_event_id = ?").run(failureId);
    expect(await status()).toBe("FAIL");
  });

  test("a drift audit event opens a verifiable incident with a recorded clock run", () => {
    audit({ auditType: "DRIFT_REGRESSION_DETECTED", driftAdvisoryId: "drift-1", metric: "overall", severity: "CRITICAL" });
    const [incident, ...rest] = incidents();
    expect(rest).toEqual([]);
    expect(incident).toMatchObject({ triggerType: "DRIFT", triggerId: "drift-1" });
    expect(verifyIncidentSignature(workspace, incident!, getPublicKeyHistory(workspace, "monitor"))).toBe(true);
    // No active compiled plan in this workspace: clocks are recorded as not evaluated, never silently absent.
    expect(readClockRun(ledger.db, incident!.incidentId, getPublicKeyHistory(workspace, "monitor"))).toMatchObject({ status: "not_evaluated" });
  });

  test("an outcome_unknown action opens an incident", () => {
    audit({ auditType: "ACTION_STATE", executionId: "exec-1", state: "outcome_unknown", seq: 2 });
    audit({ auditType: "ACTION_STATE", executionId: "exec-2", state: "completed", seq: 2 });
    expect(incidents().map((i) => i.triggerId)).toEqual(["outcome_unknown:exec-1"]);
  });

  test("a duplicate trigger opens one incident", () => {
    audit({ auditType: "DRIFT_REGRESSION_DETECTED", driftAdvisoryId: "drift-dup" });
    audit({ auditType: "DRIFT_REGRESSION_DETECTED", driftAdvisoryId: "drift-dup" });
    audit({ auditType: "BREAK_GLASS_ACTION", breakGlassId: "bg-1" });
    audit({ auditType: "BREAK_GLASS_ACTION", breakGlassId: "bg-1" });
    expect(incidents().map((i) => i.triggerId).sort()).toEqual(["break_glass:bg-1", "drift-dup"]);
  });

  test("other audit rows open nothing", () => {
    audit({ auditType: "TELEMETRY_DROPPED" });
    expect(incidents()).toEqual([]);
  });
});
