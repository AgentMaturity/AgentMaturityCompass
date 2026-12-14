import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { canonicalize } from "../../src/utils/json.js";
import {
  MAX_COMPACT_ASSERTION_LIFETIME_MS,
  parseCompactSamlResponse,
  verifyCompactSamlAssertion,
  type CompactSamlAssertion
} from "../../src/identity/saml/samlVerify.js";

// Synthetic local fixtures: a throwaway Ed25519 key, no recorded identity-provider assertion.
const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const ISSUER = "http://127.0.0.1:1/idp";
const AUDIENCE = "http://127.0.0.1:2/host/api/auth/saml/test/metadata";
const REQUEST_ID = "request-1";
const keyPair = generateKeyPairSync("ed25519");
const privatePem = keyPair.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
const publicPem = keyPair.publicKey.export({ format: "pem", type: "spki" }).toString();

function signed(fields: Record<string, unknown>): CompactSamlAssertion {
  const base = { issuer: ISSUER, audience: AUDIENCE, inResponseTo: REQUEST_ID, subject: "user-1", email: "user@example.com", ...fields };
  const signature = sign(null, Buffer.from(canonicalize({ ...base, signature: undefined }), "utf8"), privatePem);
  return { ...base, signature: signature.toString("base64url") } as unknown as CompactSamlAssertion;
}

function check(assertion: CompactSamlAssertion, acceptedClockSkewMs = 0) {
  return verifyCompactSamlAssertion({
    assertion,
    idpIssuer: ISSUER,
    expectedAudience: AUDIENCE,
    inResponseTo: REQUEST_ID,
    idpCertPem: publicPem,
    acceptedClockSkewMs
  });
}

function omit(name: string, fields: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...fields };
  delete copy[name];
  return copy;
}

const window6 = { notBefore: NOW - MINUTE, notOnOrAfter: NOW + 5 * MINUTE };

describe("compact sign-in assertion validity times", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("an assertion without notOnOrAfter is refused", () => {
    expect(check(signed(omit("notOnOrAfter", window6)))).toEqual({ ok: false, error: "assertion validity times missing or not finite" });
  });

  test("an assertion without notBefore is refused", () => {
    expect(check(signed(omit("notBefore", window6)))).toEqual({ ok: false, error: "assertion validity times missing or not finite" });
  });

  test("an assertion whose lifetime is 11 minutes is refused even inside its window", () => {
    expect(check(signed({ notBefore: NOW - MINUTE, notOnOrAfter: NOW + 10 * MINUTE }))).toEqual({ ok: false, error: "assertion lifetime exceeds 10 minutes" });
  });

  test("notOnOrAfter sent as a numeric string is refused", () => {
    expect(check(signed({ notBefore: window6.notBefore, notOnOrAfter: String(window6.notOnOrAfter) }))).toEqual({ ok: false, error: "assertion validity times missing or not finite" });
  });

  test("notOnOrAfter written as 1e400 is refused after parsing", () => {
    const reference = signed({ notBefore: window6.notBefore, notOnOrAfter: Number.POSITIVE_INFINITY });
    const body = JSON.stringify(reference).replace('"notOnOrAfter":null', '"notOnOrAfter":1e400');
    expect(body).toContain("1e400");
    const parsed = parseCompactSamlResponse(Buffer.from(body, "utf8").toString("base64"));
    expect(parsed.notOnOrAfter).toBe(Number.POSITIVE_INFINITY);
    expect(check(parsed)).toEqual({ ok: false, error: "assertion validity times missing or not finite" });
  });

  test("notOnOrAfter equal to or before notBefore is refused", () => {
    expect(check(signed({ notBefore: NOW, notOnOrAfter: NOW }))).toEqual({ ok: false, error: "assertion validity window is empty" });
    expect(check(signed({ notBefore: NOW, notOnOrAfter: NOW - MINUTE }))).toEqual({ ok: false, error: "assertion validity window is empty" });
  });

  test("a 6-minute assertion and one exactly at the cap verify", () => {
    expect(check(signed(window6)).ok).toBe(true);
    expect(check(signed({ notBefore: NOW - MINUTE, notOnOrAfter: NOW + 9 * MINUTE })).ok).toBe(true);
  });

  test("a configured clock skew above 5 minutes is capped, so an old assertion stays expired", () => {
    const DAY = 24 * 60 * MINUTE;
    const old = signed({ notBefore: NOW - 30 * DAY - 5 * MINUTE, notOnOrAfter: NOW - 30 * DAY });
    expect(check(old, 31 * DAY)).toEqual({ ok: false, error: "assertion expired" });
    const justExpired = signed({ notBefore: NOW - 9 * MINUTE, notOnOrAfter: NOW - 4 * MINUTE });
    expect(check(justExpired, 5 * MINUTE).ok).toBe(true);
    expect(check(justExpired, 31 * DAY).ok).toBe(true);
    const sixMinutesAgo = signed({ notBefore: NOW - 11 * MINUTE, notOnOrAfter: NOW - 6 * MINUTE });
    expect(check(sixMinutesAgo, 31 * DAY)).toEqual({ ok: false, error: "assertion expired" });
  });

  test("the current time exactly at notBefore is accepted", () => {
    expect(check(signed({ notBefore: NOW, notOnOrAfter: NOW + 5 * MINUTE })).ok).toBe(true);
  });

  test("the current time exactly at notOnOrAfter is refused", () => {
    expect(check(signed({ notBefore: NOW - 5 * MINUTE, notOnOrAfter: NOW }))).toEqual({ ok: false, error: "assertion expired" });
  });

  test("a configured clock skew that is not a number is treated as no skew", () => {
    const expiredOneMinuteAgo = signed({ notBefore: NOW - 6 * MINUTE, notOnOrAfter: NOW - MINUTE });
    expect(check(expiredOneMinuteAgo, Number.NaN)).toEqual({ ok: false, error: "assertion expired" });
    expect(check(expiredOneMinuteAgo, "300000" as unknown as number)).toEqual({ ok: false, error: "assertion expired" });
    const expiringNow = signed({ notBefore: NOW - 5 * MINUTE, notOnOrAfter: NOW });
    expect(check(expiringNow, Number.NaN)).toEqual({ ok: false, error: "assertion expired" });
    expect(check(expiringNow, "300000" as unknown as number)).toEqual({ ok: false, error: "assertion expired" });
  });

  test("notBefore sent as a numeric string is refused", () => {
    expect(check(signed({ notBefore: String(window6.notBefore), notOnOrAfter: window6.notOnOrAfter }))).toEqual({ ok: false, error: "assertion validity times missing or not finite" });
  });

  test("the lifetime cap is 10 minutes", () => {
    expect(MAX_COMPACT_ASSERTION_LIFETIME_MS).toBe(10 * MINUTE);
  });
});
