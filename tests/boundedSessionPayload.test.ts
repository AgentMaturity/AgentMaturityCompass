import { randomBytes } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { KeyProvider } from "../src/keys/provider.js";
import { closeLedgerDataKeys, rotateDataKey } from "../src/ledger/encryption/dataKeys.js";
import { encryptField, inlinePayloadAad, openSealedMetadata, sealMetadata } from "../src/ledger/encryption/ledgerCipher.js";
import { openLedger } from "../src/ledger/ledger.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { blobMagicV1, encodeBlobV1, encryptBlobV1 } from "../src/storage/blobs/blobEncryptor.js";
import { blobPathFromId } from "../src/storage/blobs/blobStore.js";
import type { EvidenceEvent } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault, setVaultSecret } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

const unwrapBridge = vi.hoisted(() => vi.fn(() => { throw new Error("unexpected external key unwrap"); }));
vi.mock("../src/ledger/encryption/syncUnwrap.js", () => ({ unwrapKeySync: unwrapBridge }));

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-replay-payload-"));
  vi.stubEnv("AMC_HOME", join(root, "amc-home"));
  mkdirSync(join(root, ".amc", "blobs"), { recursive: true });
});
afterEach(() => {
  closeLedgerDataKeys(root);
  lockVault(root);
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { force: true, recursive: true });
});

const bytes = Buffer.from("€");
const digest = sha256Hex(bytes);
const payloadPath = join(".amc", "blobs", `${digest}.txt`);
const row = (overrides: Partial<EvidenceEvent> = {}): EvidenceEvent => ({
  id: "payload", ts: 0, session_id: "session", runtime: "amc", event_type: "user/message",
  payload_path: payloadPath, payload_inline: null, payload_sha256: digest, meta_json: "",
  prev_event_hash: "", event_hash: "", writer_sig: "", ...overrides
});

it("applies an exact plaintext byte cap to inline and blob payloads", () => {
  writeFileSync(join(root, payloadPath), bytes);
  const inline = row({ payload_inline: bytes.toString("utf8"), payload_path: null });
  for (const event of [row(), inline]) {
    expect(readEventPayload(root, event, { maxBytes: 3 })).toEqual({ status: "ok", bytes });
    expect(readEventPayload(root, event, { maxBytes: 2 })).toEqual({ status: "missing", reason: "payload-too-large" });
    expect(readEventPayload(root, event)).toEqual({ status: "ok", bytes });
  }
});

it.each([{ kind: "symlink", link: symlinkSync }, { kind: "hard link", link: linkSync }])("refuses a $kind in place of a payload", ({ link }) => {
  writeFileSync(join(root, "target"), bytes);
  link(join(root, "target"), join(root, payloadPath));
  expect(readEventPayload(root, row(), { maxBytes: 3 })).toEqual({ status: "missing", reason: "unsafe-payload" });
});

it("uses the signed payload location and refuses paths outside the blob directory", () => {
  writeFileSync(join(root, "target"), bytes);
  writeFileSync(join(root, payloadPath), bytes);
  expect(readEventPayload(root, row({ payload_path: "target" }), { maxBytes: 3 })).toEqual({ status: "missing", reason: "unsafe-payload" });
  expect(readEventPayload(root, row({ payload_path: "target", canonical_payload_path: payloadPath }), { maxBytes: 3 }))
    .toEqual({ status: "ok", bytes });
});

it("authenticates encrypted blobs within the same plaintext limit", () => {
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  const blobId = "blob_aaaaaaaaaaaaaaaaaaaaaaaaaa", encryptedPath = blobPathFromId(blobId);
  const key = randomBytes(32);
  writeFileSync(join(root, ".amc", "blobs", "unvaulted.key"), key.toString("base64"));
  setVaultSecret(root, "vault.secrets.blobKeys.1", randomBytes(32).toString("base64"));
  const encoded = encodeBlobV1(encryptBlobV1({ blobId, keyVersion: 0, key, plaintext: bytes }));
  writeFileSync(join(root, encryptedPath), encoded);
  const encrypted = row({ payload_path: encryptedPath });
  expect(readEventPayload(root, encrypted, { maxBytes: 3 })).toEqual({ status: "ok", bytes });
  expect(readEventPayload(root, encrypted, { maxBytes: 2 })).toEqual({ status: "missing", reason: "payload-too-large" });
  // Change the key version to an existing key so the ordinary decryptor can authenticate the AAD.
  for (const offset of [blobMagicV1().length + 3, encoded.length - 1]) {
    const changed = Buffer.from(encoded);
    changed[offset]! ^= 1;
    writeFileSync(join(root, encryptedPath), changed);
    expect(readEventPayload(root, encrypted, { maxBytes: 3 })).toEqual({ status: "tampered", reason: "tampered-payload" });
  }
});

it("refuses readable bytes that differ from the signed digest", () => {
  writeFileSync(join(root, payloadPath), "abc");
  const tampered = { status: "tampered", reason: "tampered-payload" };
  expect(readEventPayload(root, row(), { maxBytes: 3 })).toEqual(tampered);
  expect(readEventPayload(root, row({ canonical_payload_path: payloadPath, payload_inline: bytes.toString("utf8") }), { maxBytes: 3 }))
    .toEqual(tampered);
  expect(readEventPayload(root, row({ payload_path: null, canonical_payload_inline: "abc", payload_inline: bytes.toString("utf8") }), { maxBytes: 3 }))
    .toEqual(tampered);
  expect(readEventPayload(root, row())).toEqual({ status: "ok", bytes: Buffer.from("abc") });
});

it("keeps a missing, pruned or unavailable payload distinct from a changed payload", () => {
  const maxBytes = 3;
  const missing = { status: "missing", reason: "missing-payload" };
  expect(readEventPayload(root, row(), { maxBytes })).toEqual(missing);
  expect(readEventPayload(root, row({ payload_path: null }), { maxBytes })).toEqual(missing);
  expect(readEventPayload(root, row({ payload_pruned: 1 }), { maxBytes })).toEqual({ status: "pruned" });
  const blobId = "blob_aaaaaaaaaaaaaaaaaaaaaaaaaa", encryptedPath = blobPathFromId(blobId);
  writeFileSync(join(root, encryptedPath), encodeBlobV1(encryptBlobV1({ blobId, keyVersion: 1, key: randomBytes(32), plaintext: bytes })));
  vi.stubEnv("AMC_NO_SIGN", "");
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
  expect(readEventPayload(root, row({ payload_path: encryptedPath }), { maxBytes }))
    .toEqual({ status: "missing", reason: "payload-key-unavailable" });
  vi.stubEnv("AMC_NO_SIGN", "1");
  expect(readEventPayload(root, row({ payload_path: encryptedPath }), { maxBytes }))
    .toEqual({ status: "missing", reason: "payload-key-unavailable" });
});

it("classifies a malformed encrypted inline payload as tampered", () => {
  const inline = row({ payload_path: null, payload_inline: "amcenc:v1:malformed" });
  expect(readEventPayload(root, inline, { maxBytes: 3 })).toEqual({ status: "tampered", reason: "tampered-payload" });
});

it("refuses a vault symlink even when its session is already unlocked", async () => {
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  const blobId = "blob_aaaaaaaaaaaaaaaaaaaaaaaaaa", encryptedPath = blobPathFromId(blobId);
  const key = randomBytes(32);
  setVaultSecret(root, "vault.secrets.blobKeys.1", key.toString("base64"));
  writeFileSync(join(root, encryptedPath), encodeBlobV1(encryptBlobV1({ blobId, keyVersion: 1, key, plaintext: bytes })));
  await rotateDataKey(root);
  const inline = row({ payload_path: null, payload_inline: encryptField(root, bytes.toString("utf8"), inlinePayloadAad("payload")) });
  const events = [row({ payload_path: encryptedPath }), inline];
  for (const event of events) expect(readEventPayload(root, event, { maxBytes: 3 })).toEqual({ status: "ok", bytes });
  const vault = join(root, ".amc", "vault.amcvault");
  renameSync(vault, `${vault}.copy`);
  symlinkSync(`${vault}.copy`, vault);
  for (const event of events) {
    expect(readEventPayload(root, event, { maxBytes: 3 })).toEqual({ status: "missing", reason: "payload-key-unavailable" });
  }
});

it("authenticates current inline ciphertext even when signed history stores its plaintext", async () => {
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  await rotateDataKey(root);
  const text = bytes.toString("utf8");
  const inline = row({ payload_path: null, canonical_payload_inline: text, payload_inline: encryptField(root, text, inlinePayloadAad("payload")) });
  closeLedgerDataKeys(root);
  lockVault(root);
  expect(readEventPayload(root, inline, { maxBytes: 3 })).toEqual({ status: "ok", bytes });
  const otherRow = { ...inline, id: "another-row" };
  expect(readEventPayload(root, otherRow, { maxBytes: 3 })).toEqual({ status: "tampered", reason: "tampered-payload" });
});

it("refuses externally wrapped inline keys even when the normal ledger has cached the plaintext key", async () => {
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  const provider: KeyProvider = { id: "aws-kms", describe: vi.fn(), sign: vi.fn(), wrapKey: async (_ref, key) => Buffer.from(key) };
  await rotateDataKey(root, { provider, ref: { provider: "aws-kms", id: "arn:aws:kms:eu-west-1:111122223333:key/0b0b0b0b-1111-2222-3333-444455556666" } });
  const inline = row({ payload_path: null, payload_inline: encryptField(root, bytes.toString("utf8"), inlinePayloadAad("payload")) });
  const keyUnavailable = { status: "missing", reason: "payload-key-unavailable" };
  expect(readEventPayload(root, inline, { maxBytes: 3 })).toEqual(keyUnavailable);
  closeLedgerDataKeys(root);
  expect(readEventPayload(root, inline, { maxBytes: 3 })).toEqual(keyUnavailable);
  expect(unwrapBridge).not.toHaveBeenCalled();
});

it("opens external-provider metadata for the live ledger but not for offline replay", async () => {
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  const provider: KeyProvider = { id: "aws-kms", describe: vi.fn(), sign: vi.fn(), wrapKey: async (_ref, key) => Buffer.from(key) };
  await rotateDataKey(root, { provider, ref: { provider: "aws-kms", id: "arn:aws:kms:eu-west-1:111122223333:key/0b0b0b0b-1111-2222-3333-444455556666" } });
  const ledger = openLedger(root);
  const plain = JSON.stringify({ reason: "protected metadata" });
  try {
    const stored = JSON.stringify(sealMetadata(root, "test-event", plain, ledger.db));
    expect(openSealedMetadata(root, "test-event", stored)).toBe(plain);
    expect(() => openSealedMetadata(root, "test-event", stored, true)).toThrow(/offline replay/);
    expect(unwrapBridge).not.toHaveBeenCalled();
  } finally { ledger.close(); }
});
