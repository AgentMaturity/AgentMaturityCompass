import { copyFileSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { closeLedgerDataKeys, dataKeySync, rotateDataKey, withLocalLedgerKeys } from "../src/ledger/encryption/dataKeys.js";
import { readContained } from "../src/utils/containedFs.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

vi.mock("../src/utils/containedFs.js", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/utils/containedFs.js")>();
  return { ...actual, readContained: vi.fn(actual.readContained) };
});

const vaultRelative = ".amc/vault.amcvault";
let root: string;
let workspace: string;

async function fixture() {
  root = mkdtempSync(join(tmpdir(), "amc-replay-data-key-"));
  workspace = join(root, "workspace");
  vi.stubEnv("AMC_HOME", join(root, "home"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const { keyVersion } = await rotateDataKey(workspace);
  const key = Buffer.from(dataKeySync(workspace, keyVersion).key);
  closeLedgerDataKeys(workspace);
  return { keyVersion, key, vault: join(workspace, vaultRelative) };
}

async function replaceVaultAfterRead(replacement: string) {
  const original = await vi.importActual<typeof import("../src/utils/containedFs.js")>("../src/utils/containedFs.js");
  const replaced = vi.fn();
  vi.mocked(readContained).mockImplementation((path, relative, maxBytes) => {
    const bytes = original.readContained(path, relative, maxBytes);
    if (path === workspace && relative === vaultRelative) {
      const vault = join(path, relative);
      unlinkSync(vault);
      symlinkSync(replacement, vault);
      replaced();
    }
    return bytes;
  });
  return replaced;
}

afterEach(() => {
  vi.mocked(readContained).mockReset();
  closeLedgerDataKeys(workspace);
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("unwraps with the captured vault bytes when the vault path changes after the contained read", async () => {
  const { keyVersion, key } = await fixture();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  const replacement = join(root, "unreadable-vault");
  writeFileSync(replacement, "invalid vault envelope");
  const replaced = await replaceVaultAfterRead(replacement);

  const captured = await withLocalLedgerKeys(async () => { await Promise.resolve(); return dataKeySync(workspace, keyVersion); });
  expect(captured).toEqual({ keyVersion, key });
  expect(replaced).toHaveBeenCalledExactlyOnceWith();
});

it.each(["locked", "unlocked"] as const)("refuses an invalid captured %s vault even when a valid symlink replaces it before unwrap", async state => {
  const { keyVersion, vault } = await fixture();
  if (state === "locked") lockVault(workspace);
  const replacement = join(root, "original-vault");
  copyFileSync(vault, replacement);
  writeFileSync(vault, "invalid vault envelope");
  const replaced = await replaceVaultAfterRead(replacement);

  expect(() => dataKeySync(workspace, keyVersion, true)).toThrow(expect.objectContaining({ code: "KEY_PROVIDER_UNAVAILABLE" }));
  expect(replaced).toHaveBeenCalledExactlyOnceWith();
});
