import { generateKeyPairSync, sign, verify } from "node:crypto";
import { expect, test, vi } from "vitest";
import { verifyCanonical } from "../../src/keys/algorithmPolicy.js";
import { knownRight, rememberRight, rowMark, rowMetadata } from "../../src/ledger/encryption/sameRow.js";
import type { EvidenceEvent } from "../../src/types.js";

vi.mock("node:crypto", async importOriginal => {
  const crypto = await importOriginal<typeof import("node:crypto")>();
  return { ...crypto, verify: vi.fn(crypto.verify) };
});

test("a second pass over a long history reuses most row checks even past capacity", () => {
  const mark = (n: number): string => n.toString(16).padStart(44, "0");
  for (let n = 0; n < 340_000; n += 1) rememberRight(mark(n), n % 2 === 0);
  let found = 0;
  for (let n = 0; n < 340_000; n += 1) {
    if (knownRight(mark(n)) === (n % 2 === 0)) found += 1;
    else rememberRight(mark(n), n % 2 === 0);
  }
  expect(found).toBeGreaterThanOrEqual(300_000);
  expect(found).toBeLessThan(340_000);
});

test("a changed column has a different mark and metadata follows the row's current text", () => {
  const row = { id: "one", ts: 1, meta_json: "{}", payload_inline: null } as EvidenceEvent;
  expect(rowMark(row)).not.toBe(rowMark({ ...row, ts: 2 }));
  expect(rowMark({ ...row, id: "\ud800" })).toBeNull();
  expect(rowMetadata(row)).toEqual({});
  expect(rowMetadata(row)).toBe(rowMetadata(row));
  expect(rowMetadata({ ...row, meta_json: "false" })).toBe(false);
  expect(knownRight(null)).toBeUndefined();
});

test("most signature answers remain available across a scan past capacity", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const sample: { message: Buffer; signature: Buffer }[] = [];
  // Sample signed messages throughout. Short signatures fill the rest without expensive key operations.
  const short = Buffer.alloc(0), input = Buffer.alloc(4);
  for (let n = 0; n < 950_000; n += 1) {
    input.writeUInt32BE(n);
    if (n % 10_000 === 0) {
      const message = Buffer.from(input), signature = sign(null, message, privateKey);
      sample.push({ message, signature });
      expect(verifyCanonical("ed25519", message, pem, signature)).toBe(true);
    } else verifyCanonical("ed25519", input, pem, short);
  }
  vi.mocked(verify).mockClear();
  for (const { message, signature } of sample) {
    expect(verifyCanonical("ed25519", message, pem, signature)).toBe(true);
    expect(verifyCanonical("ed25519", message, pem, short)).toBe(false);
  }
  const hits = sample.length - vi.mocked(verify).mock.calls.length;
  expect(hits).toBeGreaterThanOrEqual(85);
  expect(hits).toBeLessThan(sample.length);
});
