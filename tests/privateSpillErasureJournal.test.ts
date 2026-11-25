import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openLedger } from "../src/ledger/ledger.js";
import { appendOpsAuditEvent } from "../src/ops/audit.js";
import { findPrivateSpillErasureProof } from "../src/session/privateSpillErasureJournal.js";
import * as liveSeals from "../src/session/liveSessionSealVerification.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

const requestId = "4db75a36-1f67-4b28-b78d-cdaeb1744877";
const expected = {
  requestId,
  selectionSha256: sha256Hex("fixture selection"),
  eventIds: ["reviewed-row"],
  sessionHashes: [sha256Hex("reviewed session")]
};
let workspace: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "amc-private-spill-journal-"));
  vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated", witnessing: false });
});

afterEach(() => {
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

function appendIntent(selection = expected) {
  return appendOpsAuditEvent({
    workspace, auditType: "SESSION_SPILL_ERASURE_INTENDED", subjectId: requestId,
    payload: { ...selection, scope: "local-referenced-spill-objects-only", verifiedPresent: true }
  }).eventId;
}

test("rejects an invalid journal writer signature even with the original signed session seal and intact payload", () => {
  const intentionId = appendIntent();
  expect(findPrivateSpillErasureProof({ workspace, ...expected })).toEqual({ intentionId });
  const sealCheck = vi.spyOn(liveSeals, "verifyLiveSessionSeal").mockReturnValue(false);
  try {
    expect(() => findPrivateSpillErasureProof({ workspace, ...expected })).toThrow("The signed spill erasure journal could not be verified.");
    expect(sealCheck).toHaveBeenCalledWith(expect.any(Object), expect.any(String), expect.any(Array), { workspace, backend: "sqlite" });
  } finally { sealCheck.mockRestore(); }
  const ledger = openLedger(workspace);
  try {
    // Simulate damaged bytes in this disposable database while leaving the session seal and payload intact.
    ledger.db.exec("DROP TRIGGER protect_evidence_immutable");
    expect(ledger.db.prepare("UPDATE evidence_events SET writer_sig = ? WHERE id = ?")
      .run(Buffer.alloc(64).toString("base64"), intentionId).changes).toBe(1);
  } finally { ledger.close(); }
  expect(() => findPrivateSpillErasureProof({ workspace, ...expected }))
    .toThrow("The signed spill erasure journal could not be verified.");
});

test.each([
  ["event IDs", { eventIds: ["different-row"] }],
  ["session hashes", { sessionHashes: [sha256Hex("different session")] }]
] satisfies Array<[string, Partial<typeof expected>]>)("refuses an intent with the expected selection digest and different %s", (_field, changed) => {
  const signedSelection = { ...expected, ...changed };
  const intentionId = appendIntent(signedSelection);
  expect(findPrivateSpillErasureProof({ workspace, ...signedSelection })).toEqual({ intentionId });
  expect(() => findPrivateSpillErasureProof({ workspace, ...expected }))
    .toThrow("The signed spill erasure intention does not match its selection.");
});
