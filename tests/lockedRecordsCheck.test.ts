import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { afterEach, expect, it, vi } from "vitest";
import { closeLedgerDataKeys } from "../src/ledger/encryption/dataKeys.js";
import { encryptExistingLedger } from "../src/ledger/encryption/encryptMigration.js";
import { openLedger, verifyLedgerIntegrity } from "../src/ledger/ledger.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import { lockVault } from "../src/vault/vault.js";
import { VAULT_UNLOCK_PATHS } from "../src/vault/vaultLockedError.js";
import { initWorkspace } from "../src/workspace.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) { closeLedgerDataKeys(root); lockVault(root); rmSync(root, { recursive: true, force: true }); }
});

it("the check of protected records names a locked vault once, and passes again when it is open", async () => {
  const root = mkdtempSync(join(tmpdir(), "amc-locked-check-"));
  roots.push(root);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "locked-check-fixture");
  vi.stubEnv("AMC_NO_SIGN", "0");
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  const config = loadOpsPolicy(root);
  Object.assign(config.opsPolicy.encryption, { protectedLedger: true, ledgerEncryptionEnabled: false, blobEncryptionEnabled: false });
  config.opsPolicy.backups.requireEncryptedBackups = false;
  writeFileSync(opsPolicyPath(root), YAML.stringify(config));
  signOpsPolicy(root);
  await encryptExistingLedger(root);
  const ledger = openLedger(root);
  try {
    for (let at = 0; at < 12; at += 1) ledger.appendEvidence({ sessionId: "s1", runtime: "unknown", eventType: "stdout", payload: `line ${at}`, meta: { source: "test" } });
  } finally { ledger.close(); }
  const all = async () => (await verifyLedgerIntegrity(root, { trust: workspaceKeyTrust(root), blobKeyOptional: true })).errors;
  const check = async () => (await all()).filter((error) => /vault is locked|metadata authentication/.test(error));
  expect(await check()).toEqual([]);

  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  closeLedgerDataKeys(root);
  lockVault(root);
  expect(await check()).toEqual([expect.stringMatching(/^AMC could not open the key for the protected details of \d+ records, so it did not check them\. If the vault is locked: /)]);
  expect((await all())[0], "the terminal shows the first ten lines").toContain(VAULT_UNLOCK_PATHS);
}, 120_000);
