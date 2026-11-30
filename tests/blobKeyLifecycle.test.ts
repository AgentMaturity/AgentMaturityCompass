import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import {
  BlobKeyPublicationError, blobCurrentKeyPath, blobCurrentKeySigPath, blobsRoot, captureBlobMetadataBytes, ensureBlobKey, loadCurrentBlobKey,
  prepareBlobKeyInitializationAsync, prepareBlobKeyRotationAsync, readBlobKeyMaterial, rotateBlobKey, VaultLockedError,
  verifyBlobCurrentKeySignature
} from "../src/storage/blobs/blobKeys.js";
import { lockVault, setVaultSecret } from "../src/vault/vault.js";

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) { lockVault(root); rmSync(root, { recursive: true, force: true }); }
});

function workspace(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-blob-keys-")));
  roots.push(root);
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  return root;
}

const unvaultedKeyPath = (root: string) => join(blobsRoot(root), "unvaulted.key");

describe("vaulted blob key preparation", () => {
  it("publishes version 1 and then version 2 when a cold workspace rotates, and signs the result", async () => {
    const root = workspace();
    const prepared = await prepareBlobKeyRotationAsync(root);
    expect(prepared.key.keyVersion).toBe(2);
    expect(prepared.before.keyVersion).toBe(1);
    expect(prepared.progress).toMatchObject({ phase: "complete", completedKeyVersions: [1, 2], attemptedMetadataPath: null,
      blobsDirectoryAttempted: true, blobsDirectoryReturned: true });
    expect(prepared.progress.secretWrites.map(row => [row.keyVersion, row.acknowledged])).toEqual([[1, true], [2, true]]);
    expect(Object.isFrozen(prepared.progress.secretWrites[0])).toBe(true);
    expect(verifyBlobCurrentKeySignature(root)).toMatchObject({ valid: true, reason: null });
    expect(loadCurrentBlobKey(root).keyVersion).toBe(2);
    const first = readBlobKeyMaterial(root, 1), second = readBlobKeyMaterial(root, 2);
    expect([first.length, second.length]).toEqual([32, 32]);
    expect(first.equals(second)).toBe(false);
    prepared.assertCurrent();
    expect((await prepareBlobKeyRotationAsync(root)).key.keyVersion).toBe(3);
    expect(() => prepared.assertCurrent()).toThrow("signed pair inputs or destinations changed while signing; retry");
  });

  it("returns existing metadata on initialization and notices when it changes", async () => {
    const root = workspace();
    const cold = await prepareBlobKeyInitializationAsync(root);
    expect(cold.key.keyVersion).toBe(1);
    expect(cold.progress?.completedKeyVersions).toEqual([1]);
    const existing = await prepareBlobKeyInitializationAsync(root);
    expect(existing).toMatchObject({ key: { keyVersion: 1 }, progress: null });
    existing.assertCurrent();
    rotateBlobKey(root);
    expect(() => existing.assertCurrent()).toThrow("selected blob key metadata or signing mode changed");
  });

  it("reports what was already published when the caller refuses after the first publication", async () => {
    const root = workspace();
    const beforePublish = () => { if (statSync(blobCurrentKeyPath(root), { throwIfNoEntry: false })) throw new Error("operator stopped"); };
    const error = await prepareBlobKeyInitializationAsync(root, { beforePublish }).then(() => null, (cause: unknown) => cause);
    expect(error).toBeInstanceOf(BlobKeyPublicationError);
    const partial = error as BlobKeyPublicationError;
    expect(partial.code).toBe("BLOB_KEY_METADATA_PARTIAL");
    // The refusal landed inside the metadata publication: the key file was written, its signature was not.
    expect((partial.cause as Error).message).toBe("config pair publication is incomplete; earlier members remain committed");
    expect(((partial.cause as Error).cause as Error).message).toBe("operator stopped");
    expect(partial.progress).toMatchObject({ phase: "metadata-publish", completedKeyVersions: [],
      metadataPublishedPaths: [".amc/blob-keys/current.json"], attemptedMetadataPath: null });
    expect(partial.progress.secretWrites).toEqual([{ keyVersion: 1, attempted: true, returned: true, acknowledged: true }]);
    expect(verifyBlobCurrentKeySignature(root)).toMatchObject({ valid: false, reason: "blob key metadata signature missing" });
    expect(JSON.stringify(partial.progress)).not.toContain(readBlobKeyMaterial(root, 1).toString("base64"));
  });

  it("refuses metadata that is unsigned, enveloped or signed over other bytes", async () => {
    const root = workspace();
    await prepareBlobKeyInitializationAsync(root);
    const metadata = readFileSync(blobCurrentKeyPath(root)), sidecar = readFileSync(blobCurrentKeySigPath(root));
    expect(captureBlobMetadataBytes(root, metadata, sidecar).key.keyVersion).toBe(1);
    expect(() => captureBlobMetadataBytes(root, metadata, null)).toThrow("blob key metadata signature missing");
    expect(() => captureBlobMetadataBytes(root, metadata, Buffer.from(JSON.stringify({ envelope: {} }))))
      .toThrow("blob key metadata needs its raw config-purpose signature");
    const edited = Buffer.from(JSON.stringify({ ...JSON.parse(metadata.toString("utf8")), keyVersion: 7 }));
    expect(() => captureBlobMetadataBytes(root, edited, sidecar)).toThrow("blob key metadata is not authenticated by current config-signature admission");
    writeFileSync(blobCurrentKeyPath(root), edited);
    await expect(prepareBlobKeyRotationAsync(root)).rejects.toThrow("blob key metadata is not authenticated by current config-signature admission");
  });
});

describe("blob key metadata checks", () => {
  it("says which part of the metadata is missing or does not verify", () => {
    const root = workspace();
    expect(verifyBlobCurrentKeySignature(root)).toMatchObject({ valid: false, signatureExists: false, reason: "blob key metadata missing" });
    expect(() => loadCurrentBlobKey(root)).toThrow(`blob key metadata missing: ${blobCurrentKeyPath(root)}`);
    ensureBlobKey(root);
    const sig = readFileSync(blobCurrentKeySigPath(root), "utf8");
    rmSync(blobCurrentKeySigPath(root));
    expect(verifyBlobCurrentKeySignature(root)).toMatchObject({ valid: false, signatureExists: false, reason: "blob key metadata signature missing" });
    writeFileSync(blobCurrentKeySigPath(root), "{not json");
    expect(verifyBlobCurrentKeySignature(root)).toMatchObject({ valid: false, signatureExists: true });
    expect(verifyBlobCurrentKeySignature(root).reason).toMatch(/SyntaxError/);
    writeFileSync(blobCurrentKeySigPath(root), JSON.stringify({ ...JSON.parse(sig), signature: Buffer.alloc(64).toString("base64") }));
    expect(verifyBlobCurrentKeySignature(root)).toMatchObject({ valid: false, reason: "signature verification failed" });
    writeFileSync(blobCurrentKeySigPath(root), sig);
    writeFileSync(blobCurrentKeyPath(root), `${readFileSync(blobCurrentKeyPath(root), "utf8")}\n`);
    expect(verifyBlobCurrentKeySignature(root)).toMatchObject({ valid: false, reason: "digest mismatch" });
  });
});

describe("blob key material reads", () => {
  it("refuses missing, short and locked vault keys", () => {
    const root = workspace();
    ensureBlobKey(root);
    expect(() => readBlobKeyMaterial(root, 99)).toThrow("blob key material missing for version 99");
    setVaultSecret(root, "vault.secrets.blobKeys.5", Buffer.alloc(16).toString("base64"));
    expect(() => readBlobKeyMaterial(root, 5)).toThrow("invalid blob key material length for version 5");
    lockVault(root);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
    expect(() => readBlobKeyMaterial(root, 1)).toThrow(VaultLockedError);
    expect(() => readBlobKeyMaterial(root, 1)).toThrow("blob key version 1 is held by a locked vault");
  });

  it("without a vault uses a random per-workspace key, never mints a new one on read, and refuses rotation", async () => {
    const root = workspace();
    vi.stubEnv("AMC_NO_SIGN", "1");
    expect(() => readBlobKeyMaterial(root, 0)).toThrow(`unvaulted blob key missing: ${unvaultedKeyPath(root)}`);
    const prepared = await prepareBlobKeyInitializationAsync(root);
    expect(prepared).toMatchObject({ key: { keyVersion: 0 }, progress: null });
    expect(statSync(unvaultedKeyPath(root)).mode & 0o777).toBe(0o600);
    const key = readBlobKeyMaterial(root, 0);
    expect(key.length).toBe(32);
    expect(readBlobKeyMaterial(root, 1).toString("utf8")).toBe("amc-no-sign-fallback-key-32bytes");
    expect(() => readBlobKeyMaterial(root, 0, Buffer.from("short"))).toThrow(`invalid unvaulted blob key material: ${unvaultedKeyPath(root)}`);
    expect(() => rotateBlobKey(root)).toThrow("cannot rotate blob key without a vault (AMC_NO_SIGN=1)");
    await expect(prepareBlobKeyRotationAsync(root)).rejects.toThrow("cannot rotate blob key without a vault (AMC_NO_SIGN=1)");
    writeFileSync(unvaultedKeyPath(root), "corrupt");
    expect(() => prepared.assertCurrent()).toThrow("invalid unvaulted blob key material");
    expect(ensureBlobKey(root).keyVersion).toBe(0);
    expect(readBlobKeyMaterial(root, 0).equals(key)).toBe(false);
  });
});
