import { generateKeyPairSync, sign } from "node:crypto";
import { lowS, verifyCanonical } from "../src/keys/algorithmPolicy.js";
import { hash, signedDigest } from "../packages/verifier/src/caseProofs.js";
import { readTarMembers } from "../packages/verifier/src/tarMembers.js";
import { parseJson } from "../packages/verifier/src/strictJson.js";
import { expandCase, UnsupportedCase } from "../packages/verifier/src/caseTar.js";
import { gzipSync } from "node:zlib";

import { expect, test } from "vitest";
import { caseCode, normalizeCaseCode } from "../src/audit/caseCode.js";

test("the browser and terminal give the same code to the same bytes", async () => {
  const bytes = new TextEncoder().encode("case file");
  const { createHash } = await import("node:crypto");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  expect(caseCode(new Uint8Array(digest))).toBe(caseCode(createHash("sha256").update(bytes).digest()));
});

test("RFC 4648 binds all 256 bits and accepts only printed separators and canonical tail", () => {
  const bytes = Uint8Array.from({ length: 32 }, (_, i) => i);
  const text = "AMC2-AAAQ-EAYE-AUDA-OCAJ-BIFQ-YDIO-B4IB-CEQT-CQKR-MFYY-DENB-WHA5-DYPQ";
  expect(caseCode(bytes)).toBe(text);
  expect(normalizeCaseCode(text.toLowerCase().replaceAll("-", ""))).toBe(text);
  for (const invalid of [text.slice(0, -1) + "R", text.replace("2", "1"), text.replace("-A", "--A"), text + "="])
    expect(normalizeCaseCode(invalid)).toBeNull();
  expect(caseCode(bytes.reverse())).not.toBe(text);
});

function header(path: string, type = "0", size = 0): Buffer {
  const h = Buffer.alloc(512);
  h.write(path);
  h.write(size.toString(8).padStart(11, "0"), 124);
  h.fill(32, 148, 156);
  h.write(type, 156);
  h.write(
    h
      .reduce((a, b) => a + b, 0)
      .toString(8)
      .padStart(6, "0") + "\0 ",
    148
  );
  return h;
}
test("strict archive mode rejects ambiguous names, links, invalid framing and duplicate JSON", () => {
  const good = header("amc-audit/binder.json"),
    end = Buffer.alloc(1024);
  const parse = (...rows: Buffer[]) => readTarMembers(Buffer.concat(rows), "binder");
  expect(parse(good, end).members.size).toBe(1);
  for (const name of ["./amc-audit/binder.json", "/escape", "amc-audit/../escape", "amc-audit/a\\b", "other/binder.json"])
    expect(() => parse(good, header(name), end)).toThrow();
  for (const type of ["1", "2", "3", "4", "6"]) expect(() => parse(good, header("amc-audit/a", type), end)).toThrow();
  expect(() => parse(good)).toThrow();
  expect(() => parse(good, end, good)).toThrow();
  expect(() => parse(Buffer.from(good).fill(32, 148, 156), end)).toThrow();
  expect(() => parseJson(Buffer.from('{"a":1,"a":2}'), 64)).toThrow();
  expect(() => parseJson(Buffer.from([255]), 64)).toThrow();
});
test("macOS binary provenance metadata is opaque but archive paths must be UTF-8", () => {
  function pax(key: string) {
    const record = Buffer.from("00 " + key + "=X\n");
    record.write(String(record.length), 0);
    record[record.length - 2] = 255;
    return readTarMembers(
      Buffer.concat([
        header("PaxHeader", "x", record.length),
        record,
        Buffer.alloc(512 - record.length),
        header("amc-audit/binder.json"),
        Buffer.alloc(1024)
      ]),
      "binder"
    );
  }
  expect(pax("SCHILY.xattr.com.apple.provenance").members.size).toBe(1);
  expect(() => pax("path")).toThrow();
  expect(() => pax("linkpath")).toThrow();
});

test("streaming decompression cancels beyond the browser limit", async () => {
  const bytes = gzipSync(Buffer.alloc(32 * 1024 * 1024 + 1));
  await expect(expandCase(bytes)).rejects.toBeInstanceOf(UnsupportedCase);
});

test("a Node P-256 seal verifies with Web Crypto and fails on an inconsistent fingerprint", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const digestSha256 = await hash("checked document");
  const message = Buffer.from(digestSha256, "hex");
  const signature = lowS(sign("sha256", message, { key: privateKey, dsaEncoding: "ieee-p1363" }));
  expect(verifyCanonical("ecdsa-p256-sha256", message, pem, signature)).toBe(true);
  const envelope = {
    v: 1,
    alg: "ecdsa-p256-sha256",
    signedTs: Date.now(),
    sigB64: signature.toString("base64"),
    pubkeyB64: Buffer.from(pem).toString("base64"),
    fingerprint: await hash(pem),
    signer: { type: "VAULT", attestationLevel: "SOFTWARE" }
  };
  const sig = { digestSha256, signature: envelope.sigB64, envelope };
  await expect(signedDigest(digestSha256, sig, pem)).resolves.toBe(envelope.fingerprint);
  await expect(
    signedDigest(digestSha256, { ...sig, envelope: { ...envelope, fingerprint: "0".repeat(64) } }, pem)
  ).rejects.toThrow();
});
