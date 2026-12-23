import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger, openLedger, verifyLedgerIntegrity } from "../src/ledger/ledger.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";
import { lockVault } from "../src/vault/vault.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";
import { describe, test, expect, vi } from "vitest";
import { artifactEvidenceRefSchema, signArtifactOutput, verifyArtifactProvenance } from "../src/artifact/artifactProvenance.js";

describe("artifact provenance schemas", () => {
  test("artifactEvidenceRefSchema validates correct input", () => {
    const valid = artifactEvidenceRefSchema.parse({
      eventId: "evt-123",
      eventHash: "a".repeat(64),
      note: "test evidence ref",
    });
    expect(valid.eventId).toBe("evt-123");
  });

  test("artifactEvidenceRefSchema allows null hash and note", () => {
    const valid = artifactEvidenceRefSchema.parse({
      eventId: "evt-456",
      eventHash: null,
      note: null,
    });
    expect(valid.eventId).toBe("evt-456");
    expect(valid.eventHash).toBeNull();
  });

  test("artifactEvidenceRefSchema rejects missing eventId", () => {
    expect(() => artifactEvidenceRefSchema.parse({ eventHash: null, note: null })).toThrow();
  });

  test("artifactEvidenceRefSchema rejects empty eventId", () => {
    expect(() => artifactEvidenceRefSchema.parse({ eventId: "", eventHash: null, note: null })).toThrow();
  });
});

test("a signed artifact and its sealed session still verify with the original producer name", () => {
  const workspace = mkdtempSync(join(tmpdir(), "artifact-legacy-"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    pinWorkspaceMonitor(workspace);
    const ledger = openLedger(workspace);
    const sessionId = randomUUID();
    let eventId: string;
    try {
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: sha256Hex("fixture") });
      eventId = ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "stdout", payload: "report" });
      ledger.sealSession(sessionId);
    } finally { ledger.close(); }

    // Reproduce the pre-41d188be9 writer before sealing. All signatures and reads are real.
    const binaryPath = "amc artifact sign";
    const start = Ledger.prototype.startSession;
    const legacy = vi.spyOn(Ledger.prototype, "startSession").mockImplementationOnce(function (this: Ledger, input) {
      start.call(this, { ...input, binaryPath, binarySha256: sha256Hex(binaryPath) });
    });
    const file = join(workspace, "report.txt");
    const signed = signArtifactOutput({ workspace, file, output: "report", agentId: "default",
      modelId: "stub", promptText: "Write a report", evidenceEventIds: [eventId] });
    const producer = legacy.mock.calls[0]![0].sessionId;
    legacy.mockRestore();
    const reader = openLedger(workspace, { readonly: true });
    try {
      expect(reader.getSessionById(producer)).toMatchObject({ binary_path: binaryPath, binary_sha256: sha256Hex(binaryPath) });
    } finally { reader.close(); }
    expect(verifyLedgerIntegrity(workspace)).toMatchObject({ ok: true, errors: [] });
    expect(verifyArtifactProvenance({ workspace, file })).toMatchObject({ ok: true, issues: [], manifest: signed.manifest });
    writeFileSync(file, "changed");
    expect(verifyArtifactProvenance({ workspace, file })).toMatchObject({ ok: false, tampered: true });
  } finally {
    vi.restoreAllMocks();
    lockVault(workspace);
    vi.unstubAllEnvs();
  }
});
