import { createHash, X509Certificate } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { z } from "zod";

/** The pinned offline RFC 3161 fixtures (tests/fixtures/rfc3161), each file checked against its recorded size and sha256. */
const CHECKOUT = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
const hex256 = z.string().regex(/^[0-9a-f]{64}$/);
const certificate = z.object({ pem: z.string(), derSha256: hex256, pemBytes: z.number().int().positive(), pemSha256: hex256 });
const certificatesSchema = z.object({
  schema: z.literal("p125-public-certificates/1"),
  testOnly: z.literal(true),
  certificates: z.object({ root: certificate, intermediate: certificate, valid: certificate,
    missingEku: certificate, noncriticalEku: certificate, expired: certificate, unrelated: certificate })
});
const provenanceSchema = z.object({
  schema: z.literal("p125-offline-signed-fixtures/1"),
  input: z.object({ dataUtf8: z.string(), digestHex: hex256, nonceHex: z.string().regex(/^[0-9a-f]{16}$/),
    genTimeIso: z.iso.datetime(), genTimeDer: z.string().min(1), policyOid: z.string().min(1) }),
  files: z.record(z.string(), z.object({ bytes: z.number().int().positive(), sha256: hex256 })),
  primary: z.object({ tsaCertSha256: hex256, rootCertSha256: hex256, serialNumberHex: z.string().regex(/^(0|[1-9a-f][0-9a-f]*)$/),
    accuracyMs: z.null(), revocationChecked: z.literal(false) }),
  tamperedAttribute: z.object({ originalSha256: hex256, offset: z.number().int().nonnegative(),
    originalByte: z.number().int().min(0).max(255), changedByte: z.number().int().min(0).max(255) })
});

export function loadFixture() {
  const directory = realpathSync(fileURLToPath(new URL("../fixtures/rfc3161/", import.meta.url)));
  expect(directory).toBe(join(CHECKOUT, "tests", "fixtures", "rfc3161"));
  const read = (name: string): Buffer => {
    const path = join(directory, name);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`fixture ${name} must be a regular file`);
    return readFileSync(path);
  };
  const provenance = provenanceSchema.parse(JSON.parse(read("provenance.json").toString("utf8")));
  const pinned = (name: string): Buffer => {
    const expected = provenance.files[name];
    if (expected === undefined) throw new Error(`missing independent fixture pin for ${name}`);
    const bytes = read(name);
    expect({ bytes: bytes.length, sha256: sha256(bytes) }).toEqual(expected);
    return bytes;
  };
  const certificates = certificatesSchema.parse(JSON.parse(pinned("public-certificates.json").toString("utf8"))).certificates;
  for (const entry of Object.values(certificates)) {
    const pem = Buffer.from(entry.pem, "utf8");
    expect(entry.pem.startsWith("-----BEGIN CERTIFICATE-----")).toBe(true);
    expect({ bytes: pem.length, sha256: sha256(pem) }).toEqual({ bytes: entry.pemBytes, sha256: entry.pemSha256 });
    expect(sha256(new X509Certificate(pem).raw)).toBe(entry.derSha256);
  }
  expect(sha256(Buffer.from(provenance.input.dataUtf8, "utf8"))).toBe(provenance.input.digestHex);
  expect(provenance.primary.rootCertSha256).toBe(certificates.root.derSha256);
  expect(provenance.primary.tsaCertSha256).toBe(certificates.valid.derSha256);
  pinned("query.der");
  pinned("tstinfo.der");
  const valid = pinned("valid.token.der");
  const response = pinned("valid.response.der");
  const missingEku = pinned("missing-eku.token.der");
  const noncriticalEku = pinned("noncritical-eku.token.der");
  const expired = pinned("expired.token.der");
  const tamperedAttribute = pinned("tampered-attribute.token.der");
  const mutation = provenance.tamperedAttribute;
  expect(sha256(valid)).toBe(mutation.originalSha256);
  expect(mutation.offset).toBeLessThan(valid.length);
  expect(valid[mutation.offset]).toBe(mutation.originalByte);
  expect(mutation.changedByte).not.toBe(mutation.originalByte);
  const derived = Buffer.from(valid);
  derived[mutation.offset] = mutation.changedByte;
  expect(tamperedAttribute).toEqual(derived);
  return { provenance, certificates, valid, response, missingEku, noncriticalEku, expired, tamperedAttribute };
}
