import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { openLedger } from "../src/ledger/ledger.js";
import { verifyEvidencePayload } from "../src/ledger/retentionVerification.js";
import { listApprovalEvidenceFiles, readEvidenceBlob } from "../src/lifecycle/updateEvidenceFiles.js";
import { openUpdateEvidence, readUpdateAuditInSession } from "../src/lifecycle/updateEvidenceReader.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import * as liveSeals from "../src/session/liveSessionSealVerification.js";
import { encodeBlobV1, encryptBlobV1 } from "../src/storage/blobs/blobEncryptor.js";
import { withContainedBlobReads } from "../src/storage/blobs/blobStore.js";
import type { EvidenceEvent } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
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
  expect(withContainedBlobReads(bytes.length, () => readEventPayload(workspace, event))).toEqual({ status: "ok", bytes });
  expect(withContainedBlobReads(bytes.length - 1, () => readEventPayload(workspace, event))).toMatchObject({ status: "missing" });
  expect(readEventPayload(workspace, event)).toEqual({ status: "ok", bytes });
  const errors: string[] = [];
  withContainedBlobReads(bytes.length, () => verifyEvidencePayload(event, workspace, errors));
  expect(errors).toEqual([]);
  withContainedBlobReads(bytes.length - 1, () => verifyEvidencePayload(event, workspace, errors));
  expect(errors).toContain("Event receipt payload authentication failed");
});

it("refuses linked or escaping payload paths even when the bytes match", () => {
  const { workspace, event, bytes } = sample();
  symlinkSync(join(workspace, "payload"), join(workspace, "link"));
  const linked = { ...event, payload_path: "link" };
  expect(withContainedBlobReads(bytes.length, () => readEventPayload(workspace, linked))).toMatchObject({ status: "missing" });
  const escaped = { ...event, payload_path: "../payload" };
  expect(withContainedBlobReads(bytes.length, () => readEventPayload(workspace, escaped))).toMatchObject({ status: "missing" });
  const errors: string[] = [];
  withContainedBlobReads(bytes.length, () => verifyEvidencePayload(linked, workspace, errors));
  expect(errors).toContain("Event receipt payload authentication failed");
});

it("refuses a scoped payload that would require reading a retention archive", () => {
  const { workspace, event } = sample();
  vi.stubEnv("AMC_HOME", join(workspace, "amc-home"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const reader = openUpdateEvidence(workspace);
  try {
    expect(() => reader.readPayload({ ...event, archived: 1, archive_segment_id: "segment", archive_manifest_sha256: "a".repeat(64) }))
      .toThrow("Event receipt needs a retention proof");
  } finally { reader.close(); }
});

it("checks live audit trust and permits crypto-only reads of the availability journal", () => {
  const { workspace } = sample();
  vi.stubEnv("AMC_HOME", join(workspace, "amc-home"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const ledger = openLedger(workspace), sessionId = "owned-update-audit-fixture", auditType = "OWNED_UPDATE_AUDIT", agentId = "default";
  try {
    ledger.startSession({ sessionId, runtime: "amc", binaryPath: "update-audit-fixture", binarySha256: sha256Hex("update-audit-fixture") });
    ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "audit", inline: true, payload: "", meta: { auditType, agentId } });
    ledger.sealSession(sessionId);
  } finally { ledger.close(); }
  expect(readUpdateAuditInSession(workspace, sessionId, auditType, agentId).meta).toMatchObject({ auditType, agentId });
  const sealCheck = vi.spyOn(liveSeals, "verifyLiveSessionSeal").mockReturnValue(false);
  try {
    expect(() => readUpdateAuditInSession(workspace, sessionId, auditType, agentId)).toThrow("seal signature invalid");
    expect(sealCheck).toHaveBeenCalledWith(expect.objectContaining({ session_id: sessionId }), expect.any(String), expect.any(Array),
      { workspace, backend: "sqlite" });
    expect(readUpdateAuditInSession(workspace, sessionId, auditType, agentId, "availability").meta).toMatchObject({ auditType, agentId });
  } finally { sealCheck.mockRestore(); }
});

it("authenticates an existing encrypted payload and keeps the stored byte bound", () => {
  const { workspace, event, bytes } = sample();
  const dir = join(workspace, ".amc", "blobs"), key = randomBytes(32), blobId = `blob_${"a".repeat(26)}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "unvaulted.key"), key.toString("base64"), { mode: 0o600 });
  const stored = encodeBlobV1(encryptBlobV1({ blobId, keyVersion: 0, key, plaintext: bytes }));
  writeFileSync(join(dir, `${blobId}.blob`), stored);
  const encrypted = { ...event, payload_path: `.amc/blobs/${blobId}.blob` };
  expect(withContainedBlobReads(stored.length, () => readEventPayload(workspace, encrypted))).toEqual({ status: "ok", bytes });
  expect(withContainedBlobReads(stored.length - 1, () => readEventPayload(workspace, encrypted))).toMatchObject({ status: "missing" });
  const errors: string[] = [];
  withContainedBlobReads(stored.length, () => verifyEvidencePayload(encrypted, workspace, errors));
  expect(errors).toEqual([]);
  expect(readEvidenceBlob(workspace, encrypted.payload_path, stored.length)).toMatchObject({ bytes, payloadSha256: event.payload_sha256 });
  const keyPath = join(dir, "unvaulted.key"), originalKeyPath = join(dir, "held.key");
  renameSync(keyPath, originalKeyPath);
  writeFileSync(keyPath, Buffer.alloc(129));
  expect(() => readEvidenceBlob(workspace, encrypted.payload_path, stored.length)).toThrow("Unvaulted blob key exceeds its read bound");
  rmSync(keyPath);
  writeFileSync(keyPath, "incorrect key");
  expect(() => readEvidenceBlob(workspace, encrypted.payload_path, stored.length)).toThrow(/invalid unvaulted blob key material/);
  rmSync(keyPath);
  symlinkSync(originalKeyPath, keyPath);
  expect(() => readEvidenceBlob(workspace, encrypted.payload_path, stored.length)).toThrow(/symlink/);
});

it("bounds approval inventory enumeration and refuses a linked directory", () => {
  const { workspace } = sample();
  const directory = join(workspace, "approvals");
  mkdirSync(directory);
  for (const name of ["first.json", "second.json"]) writeFileSync(join(directory, name), "{}");
  expect(listApprovalEvidenceFiles(workspace, "approvals", 2).sort()).toEqual(["first.json", "second.json"]);
  expect(() => listApprovalEvidenceFiles(workspace, "approvals", 1)).toThrow(/entry limit/);
  symlinkSync(directory, join(workspace, "linked"), "dir");
  expect(() => listApprovalEvidenceFiles(workspace, "linked", 2)).toThrow(/not a contained directory/);
});
