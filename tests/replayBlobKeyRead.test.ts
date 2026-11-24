import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { encodeBlobV1, encryptBlobV1 } from "../src/storage/blobs/blobEncryptor.js";
import { blobPathFromId, loadBlobPlaintext } from "../src/storage/blobs/blobStore.js";
import { readContained } from "../src/utils/containedFs.js";
import { lockVault, setVaultSecret } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

vi.mock("../src/utils/containedFs.js", async importOriginal => {
  const original = await importOriginal<typeof import("../src/utils/containedFs.js")>();
  return { ...original, readContained: vi.fn(original.readContained) };
});

const containedRead = vi.mocked(readContained);
const readActual = containedRead.getMockImplementation()!;
const roots: string[] = [];
const blobId = "blob_aaaaaaaaaaaaaaaaaaaaaaaaaa";
const payloadPath = blobPathFromId(blobId);
const plaintext = Buffer.from("synthetic blob payload");
const invalid = Buffer.from("invalid synthetic key bytes");

afterEach(() => {
  containedRead.mockReset();
  for (const workspace of roots.splice(0)) {
    lockVault(workspace);
    rmSync(workspace, { force: true, recursive: true });
  }
});

function fixture(keyVersion: number) {
  const workspace = mkdtempSync(join(tmpdir(), "amc-replay-blob-key-"));
  roots.push(workspace);
  mkdirSync(join(workspace, ".amc", "blobs"), { recursive: true });
  const key = randomBytes(32);
  const keyPath = keyVersion === 0 ? ".amc/blobs/unvaulted.key" : ".amc/vault.amcvault";
  if (keyVersion === 0) {
    writeFileSync(join(workspace, keyPath), key.toString("base64"));
  } else {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    setVaultSecret(workspace, "vault.secrets.blobKeys.1", key.toString("base64"));
    lockVault(workspace);
  }
  writeFileSync(join(workspace, payloadPath), encodeBlobV1(encryptBlobV1({ blobId, keyVersion, key, plaintext })));
  const keyFile = join(workspace, keyPath);
  return { workspace, keyPath, keyFile, original: readFileSync(keyFile) };
}

function replaceAfterRead(workspace: string, keyPath: string, replacement: Buffer) {
  const alternate = join(workspace, "replacement");
  writeFileSync(alternate, replacement);
  containedRead.mockImplementation((root, path, maxBytes) => {
    const captured = readActual(root, path, maxBytes);
    if (root === workspace && path === keyPath) {
      rmSync(join(root, path));
      symlinkSync(alternate, join(root, path));
    }
    return captured;
  });
}

test.each([0, 1])("replay uses the captured blob key file for version %i after the path changes", keyVersion => {
  const { workspace, keyPath } = fixture(keyVersion);
  replaceAfterRead(workspace, keyPath, invalid);
  expect(loadBlobPlaintext(workspace, payloadPath, plaintext.length).bytes).toEqual(plaintext);
  expect(containedRead.mock.calls.filter(([, path]) => path === keyPath)).toEqual([
    [workspace, keyPath, keyVersion === 0 ? 128 : 16 * 1024 * 1024]
  ]);
});

test.each([0, 1])("replay refuses invalid captured key bytes for version %i even after the path changes", keyVersion => {
  const { workspace, keyPath, keyFile, original } = fixture(keyVersion);
  writeFileSync(keyFile, invalid);
  replaceAfterRead(workspace, keyPath, original);
  expect(() => loadBlobPlaintext(workspace, payloadPath, plaintext.length)).toThrow("payload-key-unavailable");
});

test.each([0, 1])("replay refuses a symlink at the first read of key version %i", keyVersion => {
  const { workspace, keyFile, original } = fixture(keyVersion);
  const alternate = join(workspace, "replacement");
  writeFileSync(alternate, original);
  rmSync(keyFile);
  symlinkSync(alternate, keyFile);
  expect(() => loadBlobPlaintext(workspace, payloadPath, plaintext.length)).toThrow("payload-key-unavailable");
});
