import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { verifyEvidencePayload } from "../src/ledger/retentionVerification.js";
import { buildRetentionProofIndex } from "../src/ops/retention/retentionArchive.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { encodeBlobV1, encryptBlobV1 } from "../src/storage/blobs/blobEncryptor.js";
import type { EvidenceEvent } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";

const dirs: string[] = [];
afterEach(() => {
  for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true });
});

function sample() {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-bounded-payload-")));
  dirs.push(workspace);
  const bytes = Buffer.from("stored payload");
  writeFileSync(join(workspace, "payload"), bytes);
  const event: EvidenceEvent = { id: "receipt", session_id: "session", ts: 1, runtime: "amc", event_type: "audit",
    payload_path: "payload", payload_inline: null, payload_sha256: sha256Hex(bytes), meta_json: "{}", prev_event_hash: "GENESIS",
    event_hash: "hash", writer_sig: "signature" };
  return { workspace, event, bytes };
}

it("checks bounded legacy payload bytes and reports oversized payloads without changing the default reader", () => {
  const { workspace, event, bytes } = sample();
  expect(readEventPayload(workspace, event, bytes.length)).toEqual({ status: "ok", bytes });
  expect(readEventPayload(workspace, event, bytes.length - 1)).toMatchObject({ status: "missing" });
  expect(readEventPayload(workspace, event)).toEqual({ status: "ok", bytes });
  const errors: string[] = [];
  verifyEvidencePayload(event, workspace, errors, undefined, undefined, undefined, false, bytes.length);
  expect(errors).toEqual([]);
  verifyEvidencePayload(event, workspace, errors, undefined, undefined, undefined, false, bytes.length - 1);
  expect(errors).toContain("Event receipt payload authentication failed");
});

it("refuses linked or escaping payload paths even when the bytes match", () => {
  const { workspace, event, bytes } = sample();
  symlinkSync(join(workspace, "payload"), join(workspace, "link"));
  const linked = { ...event, payload_path: "link" };
  expect(readEventPayload(workspace, linked, bytes.length)).toMatchObject({ status: "missing" });
  expect(readEventPayload(workspace, { ...event, payload_path: "../payload" }, bytes.length)).toMatchObject({ status: "missing" });
  const errors: string[] = [];
  verifyEvidencePayload(linked, workspace, errors, undefined, undefined, undefined, false, bytes.length);
  expect(errors).toContain("Event receipt payload authentication failed");
});

it("refuses oversized retention proofs before reading their compressed contents", () => {
  const { workspace } = sample();
  const dir = join(workspace, ".amc", "archive", "ledger");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "segment.jsonl.gz"), "large retained proof");
  expect(buildRetentionProofIndex(workspace, 4)).toMatchObject({ ok: false, errors: ["segment read failure: unreadable or changed state"] });
});

it("authenticates an existing encrypted payload and keeps the stored byte bound", () => {
  const { workspace, event, bytes } = sample();
  const dir = join(workspace, ".amc", "blobs"), key = randomBytes(32), blobId = `blob_${"a".repeat(26)}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "unvaulted.key"), key.toString("base64"), { mode: 0o600 });
  const stored = encodeBlobV1(encryptBlobV1({ blobId, keyVersion: 0, key, plaintext: bytes }));
  writeFileSync(join(dir, `${blobId}.blob`), stored);
  const encrypted = { ...event, payload_path: `.amc/blobs/${blobId}.blob` };
  expect(readEventPayload(workspace, encrypted, stored.length)).toEqual({ status: "ok", bytes });
  expect(readEventPayload(workspace, encrypted, stored.length - 1)).toMatchObject({ status: "missing" });
  const errors: string[] = [];
  verifyEvidencePayload(encrypted, workspace, errors, undefined, undefined, undefined, false, stored.length);
  expect(errors).toEqual([]);
});
