import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { exportEvidenceBundle } from "../src/bundles/bundle.js";
import { exportBenchmarkArtifact } from "../src/benchmarks/benchExport.js";
import { generateTrustCertificate } from "../src/cert/trustCertificate.js";
import { runDiagnostic } from "../src/diagnostic/runner.js";
import { MONITOR_PIN_STEP } from "../src/ledger/ledgerIssuanceVerdict.js";
import { SessionService } from "../src/session/sessionService.js";
import { anchorSessionRoot } from "../src/transparency/sessionAnchor.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

/** M2-4/M2-5: issuers that publish or sign about the live ledger refuse an unpinned or broken one, naming why. */
let root = "", workspace = "", runId = "", sessionId = "", fingerprint = "";
const pinStep = MONITOR_PIN_STEP.slice(0, 60);

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "amc-issuer-refusals-"));
  workspace = join(root, "ws");
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "issuer-refusals-fixture");
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  vi.stubEnv("AMC_NO_SIGN", undefined);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  fingerprint = pinWorkspaceMonitor(workspace);
  const session = new SessionService(workspace);
  session.open({ agentId: "default", harnessVersion: "1", compositionDigest: "c", policyDigest: "p" });
  session.startTurn({ trigger: "user" });
  session.recordUserMessage("hello");
  session.endTurn({ reason: "complete" });
  session.close({ reason: "completed" });
  sessionId = session.sessionId;
  runId = (await runDiagnostic({ workspace, window: "14d", targetName: "default", claimMode: "auto" })).runId;
}, 120_000);
afterAll(() => {
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("unpinned: the issuer refuses and names the pin step", () => {
  it("amc session anchor", () => {
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
    expect(() => anchorSessionRoot({ workspace, sessionId })).toThrow(pinStep);
  });
  it("amc bundle export", () => {
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
    expect(() => exportEvidenceBundle({ workspace, runId, outFile: join(root, "unpinned.amcbundle") })).toThrow(pinStep);
  });
  it("amc benchmark export: its stored integrity index is re-checked when signed", () => {
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
    expect(() => exportBenchmarkArtifact({ workspace, runId, outFile: join(root, "unpinned.amcbench") })).toThrow(`A benchmark export is refused: the evidence ledger is not clean enough to rely on now: Not clean enough to rely on (monitor-key-not-pinned)`);
  });
  it("amc cert generate (trust certificate)", () => {
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
    expect(() => generateTrustCertificate({ workspace, agentId: "default", outputPath: join(root, "unpinned.json") })).toThrow(pinStep);
  });
});

describe("pinned: the same issuers issue", () => {
  it("anchor, export and certificate succeed", () => {
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", fingerprint);
    expect(anchorSessionRoot({ workspace, sessionId }).descriptorSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(exportEvidenceBundle({ workspace, runId, outFile: join(root, "pinned.amcbundle") }).eventCount).toBeGreaterThan(0);
    expect(generateTrustCertificate({ workspace, agentId: "default", outputPath: join(root, "pinned.json") }).outputPath).toBe(join(root, "pinned.json"));
    expect(exportBenchmarkArtifact({ workspace, runId, outFile: join(root, "pinned.amcbench") }).outFile).toBe(join(root, "pinned.amcbench"));
  });
});

describe("a broken link refuses the trust certificate even when pinned (M2-4)", () => {
  it("names the broken link", () => {
    vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", fingerprint);
    const db = new Database(join(workspace, ".amc", "evidence.sqlite"));
    try {
      db.exec("DROP TRIGGER IF EXISTS evidence_events_no_update");
      for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'evidence_events'").all() as Array<{ name: string }>) db.exec(`DROP TRIGGER "${name}"`);
      db.prepare("UPDATE evidence_events SET prev_event_hash = 'broken' WHERE rowid = (SELECT MAX(rowid) FROM evidence_events)").run();
    } finally { db.close(); }
    expect(() => generateTrustCertificate({ workspace, agentId: "default", outputPath: join(root, "broken.json") })).toThrow("broken link");
  });
});
