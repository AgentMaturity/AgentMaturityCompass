import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { verifySignedDigest } from "../../src/crypto/signing/signer.js";
import { backupCreateCliAsync, backupVerifyCli } from "../../src/ops/backup/backupCli.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { captureManifestSources } from "../../src/ops/backup/backupInputs.js";
import { restoreBackup } from "../../src/ops/backup/backupEngine.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault, unlockVault } from "../../src/vault/vault.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { pinWorkspaceMonitor, workspaceKeyTrust } from "../helpers/trustContext.js";
import { A4Project } from "./a4Harness.js";
import { Journey } from "./a4Journey.js";

afterEach(cleanupGovernanceFixtures);

test("an approved A4 release reopens with its original signed package after encrypted backup and restore", async () => {
  const journey = await Journey.start();
  const { workspace, alice } = journey.t;
  const { projectId } = journey.p;
  pinWorkspaceMonitor(workspace);
  await journey.toActivate();
  const { releaseId, packageDigest } = await journey.release();
  // The governance harness leaves a separate non-gateway tool session open for its caller.
  const ledger = openLedger(workspace);
  try { ledger.sealSession(journey.t.sessionId); } finally { ledger.close(); }
  const passphrase = "one-off-a4-archive-test";
  vi.stubEnv("AMC_BACKUP_PASSPHRASE_FILE", undefined);
  vi.stubEnv("AMC_BACKUP_PASSPHRASE", passphrase);
  const trust = workspaceKeyTrust(workspace);
  const root = dirname(workspace);
  const { outFile: backupFile } = await backupCreateCliAsync(workspace, join(root, "release.amcbackup"));
  const checked = backupVerifyCli({ backupFile, passphrase, trust, checkpointWorkspace: workspace });
  expect(checked.ok).toBe(true);
  expect(checked.manifest?.sourceWorkspaces?.map(source => source.path)).toEqual([workspace]);
  const toDir = join(root, "restored");
  const result = await restoreBackup({ workspace, backupFile, passphrase, trust, toDir });
  expect(result.ledger).toEqual({ ok: true, status: "verified", errors: [] });

  unlockVault(toDir, process.env.AMC_VAULT_PASSPHRASE!);
  try {
    const copy = new A4Project(toDir, projectId, alice);
    const verified = await copy.get(alice, "/verify");
    expect(verified.status).toBe(200);
    expect(verified.body.data?.report).toMatchObject({ integrity: { status: "pass" } });
    expect((await copy.get(alice)).status).toBe(200);
    const release = await copy.get(alice, `/releases/${releaseId}`);
    expect(release.status).toBe(200);
    expect(release.body.data).toMatchObject({ releaseId, packageDigest });
    const folder = join(toDir, "a4-releases", projectId, releaseId);
    const digestHex = sha256Hex(readFileSync(join(folder, "manifest.json")));
    expect(digestHex).toBe(packageDigest);
    const signed = JSON.parse(readFileSync(join(folder, "manifest.sig"), "utf8"));
    // Use the original installation's keys, independent of any keys included in the restored files.
    expect(verifySignedDigest({ workspace, digestHex, signed })).toBe(true);
    expect(verifySignedDigest({ workspace, digestHex: sha256Hex("changed"), signed })).toBe(false);

    // A partial selection cannot conceal a second workspace in a layout that resembles a resource copy.
    const files = checked.manifest!.files.map(f => f.path);
    const selected = () => captureManifestSources(toDir, files);
    expect(selected().map(source => source.path)).toEqual([toDir]);
    mkdirSync(join(folder, "resources", ".amc", "keys"));
    expect(selected).toThrow(/Missing public key/);
    const original = join(workspace, "a4-releases", projectId, releaseId);
    writeFileSync(join(original, "manifest.sig"), "{}");
    expect(() => captureManifestSources(workspace, files)).toThrow(/Missing public key/);
  } finally {
    lockVault(toDir);
  }
}, 300_000);
