import { createHash } from "node:crypto";

export const SESSION_SEAL_V2_PREFIX = "amc.session-seal/v2:";
export const LEGACY_SESSION_SEAL_WARNING = "legacy seal: not bound to its session; equal to a row signature";
const SHA256_HEX = /^[a-f0-9]{64}$/;

/** A fixed JSON tuple gives the seal its own domain and represents a rowless session with null. */
export function sessionSealDigest(sessionId: string, finalEventHash: string | null): string {
  if (!sessionId) throw new Error("A session seal requires an exact session ID");
  if (finalEventHash !== null && !SHA256_HEX.test(finalEventHash)) {
    throw new Error("A session seal requires a SHA-256 final event digest");
  }
  const payload = JSON.stringify(["amc.session-seal", 2, sessionId, finalEventHash]);
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

/** Older seals are untagged; a tagged value selects exactly one supported format. */
export function decodeSessionSeal(value: string): { readonly version: 1 | 2; readonly signature: string } | null {
  if (!value.startsWith(SESSION_SEAL_V2_PREFIX)) {
    return value && !value.includes(":") ? { version: 1, signature: value } : null;
  }
  const signature = value.slice(SESSION_SEAL_V2_PREFIX.length);
  // Both supported signature algorithms use fixed-width, 64-byte encodings.
  if (signature.length !== 88) return null;
  const bytes = Buffer.from(signature, "base64");
  return bytes.length === 64 && bytes.toString("base64") === signature ? { version: 2, signature } : null;
}
