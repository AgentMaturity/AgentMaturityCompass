import { beforeAll, describe, expect, it, vi } from "vitest";
import { validateRecord } from "../../packages/verifier/src/validate.js";
import { verifyAnchorReceipt } from "../../src/transparency/anchors/anchor.js";
import { verifySignedTrustList, type TimestampAuthority, type TrustList } from "../../src/trust/trustList.js";
import { rawSignature, testKey, trustList } from "../trust/trustFixtures.js";
import { loadFixture } from "./rfc3161Fixture.js";

/**
 * HP-44 beyond `cert verify`: the `timestampRevocations` block parses in AMC and in the standalone verifier with the
 * same refusals, and the Rekor v2 anchor check refuses a token whose TSA was revoked before its time.
 */
vi.mock("../../src/transparency/anchors/rekorV2.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/transparency/anchors/rekorV2.js")>(),
  // Only the log half is stood in for; the RFC 3161 token is the genuine fixture, verified for real.
  verifyRekorV2Response: () => ({ status: "anchored", logId: "owned-log", origin: "owned.example/log", logIndex: 7, treeSize: 8 })
}));

let fixture: ReturnType<typeof loadFixture>;
let genTime: number;
beforeAll(() => { fixture = loadFixture(); genTime = Date.parse(fixture.provenance.input.genTimeIso); });
const HOUR = 3_600_000;
const at = (offset: number) => new Date(genTime + offset).toISOString();
const anchor = (): TimestampAuthority => ({ anchorId: "p125-root", name: "locally generated test-only TSA root",
  rootCertificatePem: fixture.certificates.root.pem, policyOids: [fixture.provenance.input.policyOid] });
const revocations = (rows: Array<{ certSha256: string; revokedAt: string }>, issuedAt = at(HOUR), nextUpdate = at(3 * HOUR)) =>
  ({ issuedAt, nextUpdate, certificates: rows.map((row) => ({ ...row, revocationReason: "key-compromise" as const })) });

describe("trust lists carrying timestampRevocations", () => {
  const root = testKey();
  const parseBoth = (list: TrustList) => {
    const signed = { list, signatures: [rawSignature(list, root)] }; // signed as the spec says, so AMC's own signer does not refuse first
    let amc: string;
    try { amc = verifySignedTrustList(signed, { pinnedRootKeyIds: [root.keyId], now: new Date("2026-10-06T00:00:00.000Z") }).listId; }
    catch (error) { amc = (error as Error).message; }
    const verifier = validateRecord("trust-list", JSON.parse(JSON.stringify(signed)));
    return { amc, verifier };
  };
  const withBlock = (block: ReturnType<typeof revocations>) => trustList([], { timestampAuthorities: [anchor()], timestampRevocations: block });

  it("parse in AMC and in the standalone verifier", () => {
    expect(parseBoth(withBlock(revocations([{ certSha256: "a".repeat(64), revokedAt: at(0) }])))).toEqual({ amc: "tenant-a", verifier: { ok: true } });
    expect(parseBoth(withBlock(revocations([])))).toEqual({ amc: "tenant-a", verifier: { ok: true } });
  });

  it("refuse a duplicate certSha256 in both", () => {
    const result = parseBoth(withBlock(revocations([{ certSha256: "a".repeat(64), revokedAt: at(0) }, { certSha256: "a".repeat(64), revokedAt: at(1) }])));
    expect(result.amc).toContain("duplicate certSha256");
    expect(result.verifier).toMatchObject({ ok: false, message: expect.stringContaining("duplicate certSha256") });
  });

  it("refuse nextUpdate equal to or before issuedAt in both", () => {
    for (const nextUpdate of [at(HOUR), at(0)]) {
      const result = parseBoth(withBlock(revocations([], at(HOUR), nextUpdate)));
      expect(result.amc).toContain("nextUpdate must be after issuedAt");
      expect(result.verifier).toMatchObject({ ok: false, message: expect.stringContaining("nextUpdate must be after issuedAt") });
    }
  });
});

describe("the Rekor v2 anchor check", () => {
  const note = () => Buffer.from(fixture.provenance.input.dataUtf8, "utf8"); // its sha256 is the token's imprint
  const receipt = () => Buffer.from(JSON.stringify({ type: "amc.anchor-receipt", version: 1, backend: "rekor-v2", service: "https://log.invalid/",
    checkpointSha256: fixture.provenance.input.digestHex, submittedAt: at(0), responseB64: "", timestampTokenB64: fixture.valid.toString("base64") }));
  const check = (block?: ReturnType<typeof revocations>) => verifyAnchorReceipt(receipt(), note(),
    { lists: [trustList([], { timestampAuthorities: [anchor()], ...(block ? { timestampRevocations: block } : {}) })], asOf: new Date(genTime + 2 * HOUR) });

  it("refuses a time authority revoked before the token time", () => {
    const result = check(revocations([{ certSha256: fixture.provenance.primary.tsaCertSha256, revokedAt: at(-HOUR) }]));
    expect(result.status).toBe("invalid");
    expect(result.detail).toContain("the anchor's RFC 3161 token: TST_TSA_REVOKED: TSA certificate");
  });

  it("anchors with the revocation checked, or says it was not checked", () => {
    expect(check(revocations([]))).toMatchObject({ status: "anchored", detail: expect.stringContaining("certificate revocation was checked: not revoked then") });
    expect(check()).toMatchObject({ status: "anchored", detail: expect.stringContaining("certificate revocation was not checked") });
    // A not-checked outcome changes nothing here: anchored, and the detail says so.
    expect(check(revocations([], at(-3 * HOUR), at(-2 * HOUR)))).toMatchObject({ status: "anchored", detail: expect.stringContaining("was not checked") });
  });
});
