import { X509Certificate } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { finishVerify } from "../../src/cli-trust-flags.js";
import { checkTsaRevocation, tsaRevocationVerdict, tsaRevocationWarnings } from "../../src/time/tsaRevocation.js";
import { artifactTime, verifyTimestampToken } from "../../src/time/verifyTimestamp.js";
import type { TimestampAuthority, TrustList } from "../../src/trust/trustList.js";
import { buildVerifierReport } from "../../src/trust/verifierReport.js";
import { context, trustList } from "../trust/trustFixtures.js";
import { loadFixture } from "./rfc3161Fixture.js";

/**
 * HP-44: offline revocation of the TSA certificates on a token's path, from the signed `timestampRevocations` block of
 * the operator's trust lists. Revoked at or before the token time fails; a current block issued at or after the token
 * time shows "not revoked"; anything else in the pinning list is "not checked" (exit 3), never a clean pass.
 */
let fixture: ReturnType<typeof loadFixture>;
let genTime: number;
beforeAll(() => {
  fixture = loadFixture();
  genTime = Date.parse(fixture.provenance.input.genTimeIso);
});

const at = (offsetMs: number) => new Date(genTime + offsetMs).toISOString();
const HOUR = 3_600_000;
const anchor = (): TimestampAuthority => ({ anchorId: "p125-root", name: "locally generated test-only TSA root",
  rootCertificatePem: fixture.certificates.root.pem, policyOids: [fixture.provenance.input.policyOid] });
const tsaSha = () => fixture.provenance.primary.tsaCertSha256;
type Row = { certSha256: string; revokedAt: string; revocationReason: "superseded" | "cessation" | "key-compromise" | "unspecified" };
const block = (issuedAt: string, nextUpdate: string, certificates: Row[] = []) => ({ issuedAt, nextUpdate, certificates });
/** The list that pins the anchor, with or without a revocation block. */
const pinning = (revocations?: ReturnType<typeof block>): TrustList =>
  trustList([], { listId: "pinning", timestampAuthorities: [anchor()], ...(revocations ? { timestampRevocations: revocations } : {}) });
const other = (revocations: ReturnType<typeof block>): TrustList => trustList([], { listId: "other", timestampRevocations: revocations });
const revoked = (revokedAt: string, certSha256 = tsaSha()): Row => ({ certSha256, revokedAt, revocationReason: "key-compromise" });
const path = () => [new X509Certificate(fixture.certificates.valid.pem), new X509Certificate(fixture.certificates.root.pem)];
const check = (lists: TrustList[], opts: { accuracyMs?: number | null; asOf?: number } = {}) => checkTsaRevocation({ path: path(), anchor: anchor(), lists,
  genTime: new Date(genTime), accuracyMs: opts.accuracyMs ?? null, asOf: new Date(genTime + (opts.asOf ?? 2 * HOUR)) });
const verify = (lists: TrustList[], asOfOffset = 2 * HOUR) => verifyTimestampToken({ token: fixture.valid, expectedDigestHex: fixture.provenance.input.digestHex,
  nonceHex: fixture.provenance.input.nonceHex, anchors: [anchor()], revocation: { lists, asOf: new Date(genTime + asOfOffset) } });

describe("checkTsaRevocation", () => {
  it("fails a certificate revoked at or before the token time, from a stale block or another loaded list too", () => {
    const current = block(at(HOUR), at(3 * HOUR));
    for (const lists of [
      [pinning(block(at(HOUR), at(3 * HOUR), [revoked(at(0))]))],
      [pinning(block(at(HOUR), at(3 * HOUR), [revoked(at(-HOUR))]))],
      [pinning(block(at(-3 * HOUR), at(-2 * HOUR), [revoked(at(-HOUR))]))], // stale
      [pinning(current), other(block(at(-3 * HOUR), at(-2 * HOUR), [revoked(at(-HOUR))]))]
    ]) {
      expect(check(lists)).toMatchObject({ status: "revoked-before-token", revokedAfterToken: [],
        detail: expect.stringContaining(`TSA certificate ${tsaSha()} was revoked at`) });
    }
    expect(check([pinning(current), other(block(at(-3 * HOUR), at(-2 * HOUR), [revoked(at(0))]))]).required).toBe(true);
  });

  it("names an intermediate or root on the path too", () => {
    const rootSha = fixture.certificates.root.derSha256;
    expect(check([pinning(block(at(HOUR), at(3 * HOUR), [revoked(at(-1), rootSha)]))]).status).toBe("revoked-before-token");
    expect(check([pinning(block(at(HOUR), at(3 * HOUR), [revoked(at(-1), fixture.certificates.unrelated.derSha256)]))]).status).toBe("not-revoked");
  });

  it("is not revoked with a current pinning block issued at or after the token time", () => {
    for (const issuedAt of [at(0), at(HOUR)]) {
      expect(check([pinning(block(issuedAt, at(3 * HOUR)))])).toEqual({ status: "not-revoked", required: true, revokedAfterToken: [],
        detail: `no certificate on the path was revoked as of the token time ${fixture.provenance.input.genTimeIso}` });
    }
  });

  it("is not checked when the pinning block is stale, issued in the future, or issued before the token time", () => {
    expect(check([pinning(block(at(-HOUR), at(HOUR)))])).toMatchObject({ status: "not-checked", required: true,
      detail: expect.stringContaining("is not current at") });
    expect(check([pinning(block(at(3 * HOUR), at(4 * HOUR)))])).toMatchObject({ status: "not-checked", required: true,
      detail: expect.stringContaining("is not current at") });
    expect(check([pinning(block(at(-1), at(3 * HOUR)))])).toMatchObject({ status: "not-checked", required: true,
      detail: expect.stringContaining("before the token time") });
  });

  it("without a block in the pinning list is not checked and not required; a block in another list cannot show not revoked", () => {
    expect(check([pinning()])).toEqual({ status: "not-checked", required: false, revokedAfterToken: [],
      detail: "the trust list that pins anchor p125-root carries no timestampRevocations" });
    expect(check([pinning(), other(block(at(HOUR), at(3 * HOUR)))])).toMatchObject({ status: "not-checked", required: false });
    const lookalike = trustList([], { timestampAuthorities: [{ ...anchor(), rootCertificatePem: fixture.certificates.unrelated.pem }],
      timestampRevocations: block(at(HOUR), at(3 * HOUR)) });
    expect(check([pinning(), lookalike])).toMatchObject({ status: "not-checked", required: false });
  });

  it("lets a token pass when the certificate was revoked after the token time, with a warning", () => {
    const result = check([pinning(block(at(2 * HOUR), at(3 * HOUR), [revoked(at(HOUR))]))], { asOf: 2.5 * HOUR });
    expect(result).toMatchObject({ status: "not-revoked", revokedAfterToken: [{ certSha256: tsaSha(), revokedAt: at(HOUR), revocationReason: "key-compromise" }] });
    expect(tsaRevocationWarnings(result)).toEqual([
      `TSA certificate ${tsaSha()} was revoked at ${at(HOUR)} (key-compromise), after the token time; this does not invalidate the token`]);
  });

  it("widens the token time by the token's accuracy", () => {
    const lists = [pinning(block(at(HOUR), at(3 * HOUR), [revoked(at(500))]))];
    expect(check(lists).status).toBe("not-revoked");
    expect(check(lists, { accuracyMs: 500 }).status).toBe("revoked-before-token");
    expect(check([pinning(block(at(400), at(3 * HOUR)))], { accuracyMs: 500 })).toMatchObject({ status: "not-checked", required: true });
  });
});

describe("the verdict and the exit code", () => {
  const admitted = { signature: "cert.sig", purpose: "artifact-seal" as const, keyId: "a".repeat(64), status: "admitted" as const,
    source: "explicit-key" as const, listId: null, timeBasis: null, detail: null };
  /** What `amc cert verify` does with the token's outcome: artifactTime, the verifier report, then finishVerify's exit. */
  function exitFor(lists: TrustList[], asOfOffset = 2 * HOUR): { exit: number | null; out: string[]; verdict: ReturnType<typeof tsaRevocationVerdict> } {
    const trust = context({ lists, asOf: new Date(genTime + asOfOffset) });
    const stamped = artifactTime({ token: fixture.valid, digestHex: fixture.provenance.input.digestHex, claimedAt: at(-60_000), trust });
    const report = buildVerifierReport({ artifact: { kind: "certificate", path: "x.amccert", sha256: "c".repeat(64) }, context: trust,
      integrityErrors: stamped.integrityError ? [stamped.integrityError] : [], signatures: [admitted], anchoring: { status: "not-applicable", detail: null },
      warnings: [...(stamped.warning ? [stamped.warning] : []), ...tsaRevocationWarnings(stamped.revocation)], time: stamped.time });
    const verdict = tsaRevocationVerdict(report.trusted, stamped.revocation);
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => { out.push(parts.join(" ")); });
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
    try {
      finishVerify("Certificate", report, { json: true, result: { ...verdict, report }, incomplete: verdict.incomplete });
      return { exit: null, out, verdict };
    } catch (error) {
      return { exit: Number(String((error as Error).message).replace("exit ", "")), out, verdict };
    } finally { vi.restoreAllMocks(); expect(exit).toBeDefined(); }
  }

  it("revoked at or before the token time: TST_TSA_REVOKED, exit 1", () => {
    const lists = [pinning(block(at(HOUR), at(3 * HOUR), [revoked(at(0))]))];
    expect(verify(lists)).toMatchObject({ ok: false, code: "TST_TSA_REVOKED" });
    const result = exitFor(lists);
    expect(result.exit).toBe(1);
    expect(result.verdict).toMatchObject({ ok: false, tsaRevocation: { status: "revoked-before-token", required: true } });
    expect(JSON.parse(result.out.join("\n")).report.integrity.errors[0]).toContain("timestamp TST_TSA_REVOKED: TSA certificate");
  });

  it("not revoked: exit 0 and revocationChecked true", () => {
    const lists = [pinning(block(at(HOUR), at(3 * HOUR)))];
    const verified = verify(lists);
    expect(verified).toMatchObject({ ok: true, attested: { revocationChecked: true }, revocation: { status: "not-revoked" } });
    const result = exitFor(lists);
    expect(result.exit).toBeNull();
    expect(result.verdict).toMatchObject({ ok: true, tsaRevocation: { status: "not-revoked" } });
    expect(JSON.parse(result.out.join("\n")).report.time.attested.revocationChecked).toBe(true);
  });

  it("stale block or a block issued before the token time: exit 3, status tsa-revocation-not-checked, ok false", () => {
    for (const lists of [[pinning(block(at(-3 * HOUR), at(-2 * HOUR)))], [pinning(block(at(-1), at(3 * HOUR)))]]) {
      expect(verify(lists)).toMatchObject({ ok: true, attested: { revocationChecked: false }, revocation: { status: "not-checked", required: true } });
      const result = exitFor(lists);
      expect(result.exit).toBe(3);
      expect(result.verdict).toMatchObject({ ok: false, status: "tsa-revocation-not-checked", incomplete: expect.stringContaining("TSA certificate revocation not checked: ") });
    }
  });

  it("no block in the pinning list: exit code unchanged (0), warning says not checked", () => {
    const result = exitFor([pinning(), other(block(at(HOUR), at(3 * HOUR)))]);
    expect(result.exit).toBeNull();
    expect(result.verdict).toEqual({ ok: true, tsaRevocation: { status: "not-checked", required: false, revokedAfterToken: [],
      detail: "the trust list that pins anchor p125-root carries no timestampRevocations" } });
    expect(JSON.parse(result.out.join("\n")).report.warnings).toContain(
      "TSA certificate revocation not checked: the trust list that pins anchor p125-root carries no timestampRevocations");
  });

  it("revoked after the token time: the token passes with the warning", () => {
    const result = exitFor([pinning(block(at(2 * HOUR), at(4 * HOUR), [revoked(at(HOUR))]))], 3 * HOUR);
    expect(result.exit).toBeNull();
    expect(JSON.parse(result.out.join("\n")).report.warnings).toContain(
      `TSA certificate ${tsaSha()} was revoked at ${at(HOUR)} (key-compromise), after the token time; this does not invalidate the token`);
  });
});
