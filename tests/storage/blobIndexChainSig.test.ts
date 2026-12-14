import { existsSync, linkSync, renameSync, mkdtempSync, rmSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { describe, expect, it, vi } from "vitest";
import * as files from "../../src/utils/fs.js";
import { Ledger, openLedger } from "../../src/ledger/ledger.js";
import { verifyBlobStore } from "../../src/storage/blobs/blobVerify.js";
import { initWorkspace } from "../../src/workspace.js";
import {
  storeEncryptedBlob,
  verifyBlobIndexSignature,
  verifyBlobIndexChain
} from "../../src/storage/blobs/blobStore.js";
import { blobsRoot } from "../../src/storage/blobs/blobKeys.js";

/**
 * The blob index authenticates its history by SIGNING THE CHAIN HEAD, not by
 * re-hashing the whole file on every append.
 *
 * Each index row hashes its predecessor, so the last row's hash transitively
 * commits to every row before it. Signing that one 32-byte head is equivalent
 * tamper-evidence to signing the whole file — but O(1) per append instead of
 * O(file size), which over a session storing a blob per content event was the
 * difference between O(n) and O(n^2). The redesign only matters if the guarantee
 * survives it, so these drive the three tampers it must still catch.
 */
const PASS = "blob-index-chain-passphrase";

function withWorkspace<T>(fn: (workspace: string) => T): T {
  const prior = process.env["AMC_VAULT_PASSPHRASE"];
  process.env["AMC_VAULT_PASSPHRASE"] = PASS;
  const workspace = mkdtempSync(join(tmpdir(), "amc-blobidx-"));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  try {
    return fn(workspace);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    if (prior === undefined) delete process.env["AMC_VAULT_PASSPHRASE"];
    else process.env["AMC_VAULT_PASSPHRASE"] = prior;
  }
}

function indexPath(workspace: string): string {
  return join(blobsRoot(workspace), "index.jsonl");
}

function storeN(workspace: string, n: number): void {
  for (let i = 0; i < n; i += 1) {
    storeEncryptedBlob(workspace, Buffer.from(`payload ${i}`, "utf8"));
  }
}

describe("blob index chain-head signature", () => {
  it("verifies an honestly written index", () => {
    withWorkspace((workspace) => {
      storeN(workspace, 5);
      expect(verifyBlobIndexSignature(workspace).valid).toBe(true);
      const chain = verifyBlobIndexChain(workspace);
      expect(chain.ok, chain.errors.join("; ")).toBe(true);
      expect(chain.rows).toBe(5);
    });
  });

  it("catches truncation — removing the last row moves the head off the signed value", () => {
    withWorkspace((workspace) => {
      storeN(workspace, 5);
      const lines = readFileSync(indexPath(workspace), "utf8").split("\n").filter((l) => l.trim());
      // Drop the last row. The attacker cannot re-sign the new (earlier) head.
      writeFileSync(indexPath(workspace), lines.slice(0, -1).join("\n") + "\n");
      expect(verifyBlobIndexSignature(workspace).valid).toBe(false);
      expect(verifyBlobIndexSignature(workspace).reason).toMatch(/last hash mismatch/);
    });
  });

  it("catches an edited row — the chain and head both change", () => {
    withWorkspace((workspace) => {
      storeN(workspace, 5);
      const lines = readFileSync(indexPath(workspace), "utf8").split("\n").filter((l) => l.trim());
      const row = JSON.parse(lines[2]!) as { payloadSha256: string };
      row.payloadSha256 = "f".repeat(64);
      lines[2] = JSON.stringify(row);
      writeFileSync(indexPath(workspace), lines.join("\n") + "\n");
      // The per-row chain breaks at the edit, which verifyBlobIndexChain catches.
      const chain = verifyBlobIndexChain(workspace);
      expect(chain.ok).toBe(false);
      expect(chain.errors.join(" ")).toMatch(/chain mismatch|hash mismatch/);
    });
  });

  it("catches an appended forgery — a new head the attacker cannot sign", () => {
    withWorkspace((workspace) => {
      storeN(workspace, 3);
      const lines = readFileSync(indexPath(workspace), "utf8").split("\n").filter((l) => l.trim());
      const last = JSON.parse(lines[lines.length - 1]!) as Record<string, unknown>;
      const forged = { ...last, blobId: "blob_forged", prev: last.hash, hash: "e".repeat(64) };
      writeFileSync(indexPath(workspace), lines.join("\n") + "\n" + JSON.stringify(forged) + "\n");
      expect(verifyBlobIndexSignature(workspace).valid).toBe(false);
    });
  });

  it("adds a row without rewriting the file and leaves the existing bytes intact", () => {
    withWorkspace(workspace => {
      storeN(workspace, 18);
      const path = indexPath(workspace);
      const before = statSync(path, { bigint: true });
      const prefix = readFileSync(path);
      expect(prefix.length).toBeGreaterThan(4096);
      storeN(workspace, 1);
      expect(statSync(path, { bigint: true }).ino).toEqual(before.ino);
      expect(readFileSync(path).subarray(0, prefix.length)).toEqual(prefix);
      expect(verifyBlobIndexChain(workspace)).toMatchObject({ ok: true, rows: 19 });
    });
  });

  it("refuses to sign over a shorter index, a damaged last row or a missing sidecar", () => {
    withWorkspace(workspace => {
      storeN(workspace, 2);
      const path = indexPath(workspace);
      const bytes = readFileSync(path, "utf8");
      const sidecar = readFileSync(path + ".sig");
      const lines = bytes.trimEnd().split("\n");
      const last = JSON.parse(lines[1]!);
      last.ts += 1;
      for (const broken of [lines[0] + "\n", bytes.slice(0, -7), lines[0] + "\n" + JSON.stringify(last) + "\n"]) {
        writeFileSync(path, broken);
        expect(() => storeN(workspace, 1)).toThrow();
        expect(readFileSync(path, "utf8")).toBe(broken);
        expect(readFileSync(path + ".sig")).toEqual(sidecar);
      }
      writeFileSync(path, bytes);
      renameSync(path + ".sig", path + ".sig.saved");
      expect(() => storeN(workspace, 1)).toThrow();
      expect(readFileSync(path, "utf8")).toBe(bytes);
    });
  });

  it("refuses an invalid signature on a matching head and preserves an orphaned sidecar", () => {
    withWorkspace(workspace => {
      storeN(workspace, 1);
      const path = indexPath(workspace), sig = path + ".sig";
      const before = readFileSync(path), sidecar = readFileSync(sig);
      const invalid = JSON.stringify({ ...JSON.parse(sidecar.toString("utf8")), signature: Buffer.alloc(64).toString("base64") });
      writeFileSync(sig, invalid);
      expect(() => storeN(workspace, 1)).toThrow();
      expect(readFileSync(path)).toEqual(before);
      expect(readFileSync(sig, "utf8")).toBe(invalid);
      writeFileSync(sig, sidecar);
      renameSync(path, path + ".saved");
      expect(verifyBlobIndexSignature(workspace).valid).toBe(false);
      expect(() => storeN(workspace, 1)).toThrow();
      expect(readFileSync(sig)).toEqual(sidecar);
    });
  });

  it("detects an older valid index pair against the signed ledger, even when every payload still exists", () => {
    withWorkspace(workspace => {
      const path = indexPath(workspace);
      const ledger = openLedger(workspace);
      const record = (sessionId: string) => {
        ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "test", binarySha256: "fixture" });
        ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "stdout", payload: sessionId, inline: false, meta: {} });
        ledger.sealSession(sessionId);
      };
      try {
        record("first-blob");
        const index = readFileSync(path), head = readFileSync(path + ".sig");
        record("second-blob");
        expect(verifyBlobStore(workspace)).toMatchObject({ ok: true });
        writeFileSync(path, index);
        writeFileSync(path + ".sig", head);
        // The older pair is internally authentic. Only a separate record can reveal that it was rolled back.
        expect(verifyBlobIndexSignature(workspace).valid).toBe(true);
        expect(verifyBlobStore(workspace)).toMatchObject({ ok: false, errors: [expect.stringMatching(/signed index/)] });
        expect(() => storeN(workspace, 1)).toThrow(/signed index|continuity/i);
        expect(readFileSync(path)).toEqual(index);
        expect(readFileSync(path + ".sig")).toEqual(head);
        renameSync(path, path + ".before");
        renameSync(path + ".sig", path + ".sig.before");
        expect(verifyBlobStore(workspace).ok).toBe(false);
        expect(() => storeN(workspace, 1)).toThrow(/signed index|continuity/i);
        expect(existsSync(path)).toBe(false);
        expect(existsSync(path + ".sig")).toBe(false);
      } finally { ledger.close(); }
    });
  });

  it("checks the canonical location even when a retention sweep cleared the live path and a legacy reference lacks a hint", () => {
    withWorkspace(workspace => {
      const ledger = openLedger(workspace);
      const path = indexPath(workspace);
      try {
        storeN(workspace, 1);
        const prefix = readFileSync(path), signature = readFileSync(path + ".sig");
        const sessionId = "retained-record";
        ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "test", binarySha256: "fixture" });
        ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "stdout", payload: sessionId, inline: false, meta: {} });
        ledger.sealSession(sessionId);
        const event = ledger.getAllEvents().find(item => item.blob_ref)!;
        ledger.pruneEventPayloadColumns([event.id], Date.now());
        expect(verifyBlobStore(workspace).ok).toBe(true);
        const withoutHint = { ...event, blob_ref: null };
        const mock = vi.spyOn(Ledger.prototype, "getAllEvents").mockReturnValueOnce([withoutHint]);
        try {
          writeFileSync(path, prefix); writeFileSync(path + ".sig", signature);
          expect(verifyBlobStore(workspace).errors.join(" ")).toMatch(/signed index/);
          expect(verifyBlobStore(workspace).errors.join(" ")).toMatch(/signed index/);
          expect(() => storeN(workspace, 1)).toThrow(/signed index|continuity/i);
        } finally { mock.mockRestore(); }
      } finally { ledger.close(); }
    });
  });

  it("leaves ordinary .blob attachments outside AMC's managed content directory alone", () => {
    withWorkspace(workspace => {
      const ledger = openLedger(workspace);
      try {
        const sessionId = "attachment";
        ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "test", binarySha256: "fixture" });
        ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "stdout", payload: "plain",
          payloadPath: "artifacts/report.blob", meta: {} });
        ledger.sealSession(sessionId);
        expect(ledger.getAllEvents().some(row => row.payload_path === "artifacts/report.blob")).toBe(true);
        expect(verifyBlobStore(workspace)).toMatchObject({ ok: true, checkedBlobRefs: 1 });
        storeN(workspace, 1);
      } finally { ledger.close(); }
    });
  });

  it("verification and publication agree that an empty line interrupts the signed history", () => {
    withWorkspace(workspace => {
      storeN(workspace, 2);
      const path = indexPath(workspace);
      const original = readFileSync(path, "utf8");
      writeFileSync(path, original.replace("\n", "\n\n"));
      expect(verifyBlobStore(workspace).ok).toBe(false);
      expect(() => storeN(workspace, 1)).toThrow();
      writeFileSync(path, original);
      expect(verifyBlobStore(workspace).ok).toBe(true);
      storeN(workspace, 1);
    });
  });

  it("permits a legacy plaintext reference even if migration 5 used the filename as its blob hint", () => {
    withWorkspace(workspace => {
      const ledger = openLedger(workspace);
      try {
        const sessionId = "legacy-record";
        ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "test", binarySha256: "fixture" });
        ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "stdout", payload: sessionId, inline: true, meta: {} });
        ledger.sealSession(sessionId);
        const event = ledger.getAllEvents().find(item => item.event_type === "stdout")!;
        const filename = event.payload_sha256 + ".txt";
        const path = join(".amc", "blobs", filename);
        writeFileSync(join(workspace, path), sessionId);
        const mock = vi.spyOn(Ledger.prototype, "getAllEvents").mockReturnValueOnce([
          { ...event, payload_inline: null, canonical_payload_inline: null, payload_path: path, canonical_payload_path: path, blob_ref: filename }
        ]);
        try { expect(verifyBlobStore(workspace)).toMatchObject({ ok: true, checkedBlobRefs: 1 }); }
        finally { mock.mockRestore(); }
      } finally { ledger.close(); }
    });
  });

  it("refuses an earlier damaged row before extending a still authentic tail", () => {
    withWorkspace(workspace => {
      storeN(workspace, 18);
      const path = indexPath(workspace), signature = readFileSync(path + ".sig");
      const rows = readFileSync(path, "utf8").split("\n");
      const original = JSON.parse(rows[0]!);
      rows[0] = JSON.stringify({ ...original, payloadSha256: "0".repeat(64) });
      const edited = rows.join("\n");
      writeFileSync(path, edited);
      expect(verifyBlobIndexSignature(workspace).valid).toBe(true);
      expect(() => storeN(workspace, 1)).toThrow(/chain|continuity/i);
      expect(readFileSync(path, "utf8")).toBe(edited);
      expect(readFileSync(path + ".sig")).toEqual(signature);
    });
  });

  it("binds the exact row snapshot inspected to the signed head even during a concurrent replacement", () => {
    withWorkspace(workspace => {
      storeN(workspace, 1);
      const index = indexPath(workspace);
      const earlier = readFileSync(index, "utf8");
      storeN(workspace, 1);
      const read = files.readUtf8;
      const spy = vi.spyOn(files, "readUtf8").mockImplementation(path => path === index ? earlier : read(path));
      try {
        expect(verifyBlobIndexChain(workspace)).toMatchObject({ ok: false, rows: 1 });
      } finally { spy.mockRestore(); }
      expect(verifyBlobIndexChain(workspace)).toMatchObject({ ok: true, rows: 2 });
    });
  });

  it("refuses to publish onto a linked index", () => {
    withWorkspace(workspace => {
      storeN(workspace, 1);
      const path = indexPath(workspace);
      const before = readFileSync(path);
      linkSync(path, path + ".another");
      expect(() => storeN(workspace, 1)).toThrow();
      expect(readFileSync(path + ".another")).toEqual(before);
    });
  });

  it("does not read the whole index to append — cost is flat as the index grows", () => {
    withWorkspace((workspace) => {
      // Warm, then time a small batch early vs. a small batch after many rows.
      storeN(workspace, 20);
      const t0 = performance.now();
      storeN(workspace, 20);
      const early = performance.now() - t0;

      storeN(workspace, 400);

      const t1 = performance.now();
      storeN(workspace, 20);
      const late = performance.now() - t1;

      // With the whole-file digest this ratio grew with n. A flat cost is the
      // point of signing the head; 4x is generous headroom over timing noise
      // while still catching a regression back to reading the whole file.
      expect(late, `late ${late.toFixed(1)}ms vs early ${early.toFixed(1)}ms`).toBeLessThan(early * 4 + 50);
    });
  });

  it("keeps the signature file small and 0644", () => {
    withWorkspace((workspace) => {
      storeN(workspace, 3);
      const sigPath = join(blobsRoot(workspace), "index.jsonl.sig");
      const sig = JSON.parse(readFileSync(sigPath, "utf8")) as Record<string, unknown>;
      // No whole-file digest field any more — the head is the signed value.
      expect(sig).not.toHaveProperty("digestSha256");
      expect(sig).toHaveProperty("lastHash");
      expect(statSync(sigPath).mode & 0o777).toBe(0o644);
    });
  });
});
