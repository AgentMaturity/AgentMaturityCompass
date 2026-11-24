import { randomBytes } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readEventPayload } from "../src/session/eventPayload.js";
import { encodeBlobV1, encryptBlobV1 } from "../src/storage/blobs/blobEncryptor.js";
import { blobPathFromId } from "../src/storage/blobs/blobStore.js";
import type { EvidenceEvent } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-replay-payload-"));
  mkdirSync(join(root, ".amc", "blobs"), { recursive: true });
});
afterEach(() => rmSync(root, { force: true, recursive: true }));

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
    expect(readEventPayload(root, event, { maxBytes: 2 })).toMatchObject({ status: "missing" });
    expect(readEventPayload(root, event)).toEqual({ status: "ok", bytes });
  }
});

it.each([{ kind: "symlink", link: symlinkSync }, { kind: "hard link", link: linkSync }])("refuses a $kind in place of a payload", ({ link }) => {
  writeFileSync(join(root, "target"), bytes);
  link(join(root, "target"), join(root, payloadPath));
  expect(readEventPayload(root, row(), { maxBytes: 3 })).toMatchObject({ status: "missing" });
});

it("uses the signed payload location and refuses paths outside the blob directory", () => {
  writeFileSync(join(root, "target"), bytes);
  writeFileSync(join(root, payloadPath), bytes);
  expect(readEventPayload(root, row({ payload_path: "target" }), { maxBytes: 3 })).toMatchObject({ status: "missing" });
  expect(readEventPayload(root, row({ payload_path: "target", canonical_payload_path: payloadPath }), { maxBytes: 3 }))
    .toEqual({ status: "ok", bytes });
});

it("authenticates encrypted blobs within the same plaintext limit", () => {
  const blobId = "blob_aaaaaaaaaaaaaaaaaaaaaaaaaa", encryptedPath = blobPathFromId(blobId);
  const key = randomBytes(32);
  writeFileSync(join(root, ".amc", "blobs", "unvaulted.key"), key.toString("base64"));
  const encoded = encodeBlobV1(encryptBlobV1({ blobId, keyVersion: 0, key, plaintext: bytes }));
  writeFileSync(join(root, encryptedPath), encoded);
  const encrypted = row({ payload_path: encryptedPath });
  expect(readEventPayload(root, encrypted, { maxBytes: 3 })).toEqual({ status: "ok", bytes });
  expect(readEventPayload(root, encrypted, { maxBytes: 2 })).toMatchObject({ status: "missing" });
  encoded[encoded.length - 1]! ^= 1;
  writeFileSync(join(root, encryptedPath), encoded);
  expect(readEventPayload(root, encrypted, { maxBytes: 3 })).toMatchObject({ status: "missing" });
});

it("refuses readable bytes that differ from the signed digest", () => {
  writeFileSync(join(root, payloadPath), "abc");
  expect(readEventPayload(root, row(), { maxBytes: 3 })).toMatchObject({ status: "missing" });
  expect(readEventPayload(root, row())).toEqual({ status: "ok", bytes: Buffer.from("abc") });
});
