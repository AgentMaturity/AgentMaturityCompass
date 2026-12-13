import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { signHexDigest, signHexDigestWith } from "../../src/crypto/keys.js";
import { diagnosticEvidenceWindow } from "../../src/diagnostic/evidenceWindow.js";
import { createWriterSignatureVerifier } from "../../src/diagnostic/writerSignature.js";
import { readerTrustFor } from "../../src/claims/evidenceProvenance.js";
import { rotatePurposeKeys } from "../../src/keys/purposeKeys.js";
import { openLedger, type Ledger } from "../../src/ledger/ledger.js";
import { lockVault, unlockVault, vaultPaths } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { v1Workspace } from "../helpers/legacyVault.js";

const PASS = "disposable-ledger-signature";
const workspaces: string[] = [];
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", PASS);
  vi.stubEnv("AMC_NO_SIGN", "0");
  vi.stubEnv("AMC_HOME", mkdtempSync(join(tmpdir(), "amc-level-home-")));
});
afterEach(() => {
  for (const workspace of workspaces.splice(0)) lockVault(workspace);
  vi.unstubAllEnvs();
});

function fixture() {
  const workspace = mkdtempSync(join(tmpdir(), "amc-level-row-"));
  workspaces.push(workspace);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  return workspace;
}

function record(ledger: Ledger) {
  const sessionId = "writer-example";
  ledger.startSession({ sessionId, runtime: "amc", binaryPath: "fixture", binarySha256: "a".repeat(64) });
  const id = ledger.appendEvidence({ sessionId, eventType: "audit", runtime: "amc", inline: true, payload: "fixture",
    meta: { auditType: "TOOL_CALL_ALLOWED", agentId: "default", trustTier: "OBSERVED" } });
  ledger.sealSession(sessionId);
  return ledger.getEventById(id)!;
}

test("the admitted key must cover the selected row, even after a successful check with the same ID", () => {
  const workspace = fixture(), ledger = openLedger(workspace);
  try {
    const row = record(ledger), check = createWriterSignatureVerifier(workspace, ledger, false);
    expect(check(row)).toBe("verified");
    expect(check({ ...row, meta_json: JSON.stringify({ ...JSON.parse(row.meta_json), agentId: "other" }) })).toBe("content-changed");
    expect(check({ ...row, writer_sig: "unsigned" })).toBe("unsigned");
    const key = generateKeyPairSync("ed25519").privateKey;
    expect(check({ ...row, writer_sig: signHexDigestWith(key, row.event_hash) })).toBe("key-not-admitted");
    expect(check(row)).toBe("verified");
  } finally { ledger.close(); }
});

test("rotation preserves an old row, while missing current key material gives no verdict of tampering", () => {
  const workspace = fixture(), ledger = openLedger(workspace);
  const row = record(ledger);
  ledger.close();
  rotatePurposeKeys({ workspace, purposes: ["ledger-row"], passphrase: PASS });
  const reader = openLedger(workspace, { readonly: true });
  try {
    expect(createWriterSignatureVerifier(workspace, reader, true)(row)).toBe("verified");
    const pub = join(vaultPaths(workspace).keysDir, "ledger-row.pub");
    renameSync(pub, pub + ".absent");
    expect(createWriterSignatureVerifier(workspace, reader, true)(row)).toBe("keys-unavailable");
  } finally { reader.close(); }
});

test("a pre-upgrade monitor key remains admitted after a v1 vault upgrades", () => {
  const { root, roles } = v1Workspace(PASS);
  workspaces.push(root);
  const source = openLedger(fixture());
  const row = record(source);
  source.close();
  row.writer_sig = signHexDigest(row.event_hash, roles.monitor.privatePem);
  const reader = openLedger(root);
  try {
    expect(createWriterSignatureVerifier(root, reader, true)(row)).toBe("verified");
    unlockVault(root, PASS);
    expect(createWriterSignatureVerifier(root, reader, true)(row)).toBe("verified");
  } finally { reader.close(); }
});

test("an identical copy from the unsigned store cannot duplicate a signed row in the evidence window", () => {
  const workspace = fixture(), signed = openLedger(workspace);
  const row = record(signed);
  signed.close();
  vi.stubEnv("AMC_NO_SIGN", "1");
  const ledger = openLedger(workspace, { store: "unsigned" });
  const signedEvidence = openLedger(workspace, { readonly: true });
  try {
    const columns = Object.keys(row).filter(name => /^[a-z_][a-z0-9_]*$/.test(name));
    ledger.db.prepare(`INSERT INTO evidence_events (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
      .run(...columns.map(key => row[key as keyof typeof row]));
    const result = diagnosticEvidenceWindow({ workspace, agentId: "default", reader: readerTrustFor(workspace),
      startTs: 0, endTs: Date.now(), ledger, unsignedStore: true, signedEvidence });
    const matching = result.events.filter(event => event.id === row.id);
    expect(matching.map(event => event.writerSignature)).toEqual(["verified"]);
    expect(matching.map(event => result.verifyStoredRow(event))).toEqual([true]);
    expect(result.verifyStoredRow({ ...matching[0]! })).toBe(false);
  } finally { ledger.close(); signedEvidence.close(); }
});
