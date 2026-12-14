import { verify } from "node:crypto";
import { canonicalize } from "../../utils/json.js";

export interface CompactSamlAssertion {
  issuer: string;
  audience: string;
  inResponseTo: string;
  subject: string;
  email: string;
  name?: string;
  groups?: string[];
  notBefore: number;
  notOnOrAfter: number;
  signature: string;
}

/**
 * Longest validity window a compact assertion may declare. It equals the pending sign-in request window: a login may
 * take that long, so no assertion needs a longer one.
 */
export const MAX_COMPACT_ASSERTION_LIFETIME_MS = 10 * 60_000;

/**
 * Largest clock skew honoured whatever identity.yaml sets, so the skew can stretch an assertion by at most 5 minutes
 * on each side of its declared window.
 */
const MAX_COMPACT_ASSERTION_CLOCK_SKEW_MS = 5 * 60_000;

function fromBase64Url(value: string): Buffer {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  return Buffer.from(`${normalized}${pad}`, "base64");
}

export function parseCompactSamlResponse(rawBase64: string): CompactSamlAssertion {
  const decoded = Buffer.from(rawBase64, "base64").toString("utf8");
  return JSON.parse(decoded) as CompactSamlAssertion;
}

export function verifyCompactSamlAssertion(params: {
  assertion: CompactSamlAssertion;
  idpIssuer: string;
  expectedAudience: string;
  inResponseTo: string;
  idpCertPem: string;
  acceptedClockSkewMs: number;
}): { ok: true; assertion: CompactSamlAssertion } | { ok: false; error: string } {
  try {
    if (params.assertion.issuer !== params.idpIssuer) {
      return { ok: false, error: "issuer mismatch" };
    }
    if (params.assertion.audience !== params.expectedAudience) {
      return { ok: false, error: "audience mismatch" };
    }
    if (params.assertion.inResponseTo !== params.inResponseTo) {
      return { ok: false, error: "inResponseTo mismatch" };
    }
    const now = Date.now();
    const requestedSkew = Number.isFinite(params.acceptedClockSkewMs) ? params.acceptedClockSkewMs : 0;
    const skew = Math.min(MAX_COMPACT_ASSERTION_CLOCK_SKEW_MS, Math.max(0, requestedSkew));
    const { notBefore, notOnOrAfter } = params.assertion;
    if (!Number.isFinite(notBefore) || !Number.isFinite(notOnOrAfter)) {
      return { ok: false, error: "assertion validity times missing or not finite" };
    }
    if (notOnOrAfter <= notBefore) {
      return { ok: false, error: "assertion validity window is empty" };
    }
    if (notOnOrAfter - notBefore > MAX_COMPACT_ASSERTION_LIFETIME_MS) {
      return { ok: false, error: `assertion lifetime exceeds ${MAX_COMPACT_ASSERTION_LIFETIME_MS / 60_000} minutes` };
    }
    if (now + skew < notBefore) {
      return { ok: false, error: "assertion not yet valid" };
    }
    if (now - skew >= notOnOrAfter) {
      return { ok: false, error: "assertion expired" };
    }
    const signature = params.assertion.signature;
    const payloadWithoutSig = {
      ...params.assertion,
      signature: undefined
    };
    const payloadBytes = Buffer.from(canonicalize(payloadWithoutSig), "utf8");
    const valid = verify(null, payloadBytes, params.idpCertPem, fromBase64Url(signature));
    if (!valid) {
      return { ok: false, error: "assertion signature invalid" };
    }
    return { ok: true, assertion: params.assertion };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}
