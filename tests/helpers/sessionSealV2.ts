import { createHash, verify } from "node:crypto";

/** Independent check of a fresh nonempty session seal against the caller's already captured monitor key. */
export function verifyFreshSessionSeal(sessionId: string, finalEventHash: string | null, seal: string | null, monitorPem: string): boolean {
  const prefix = "amc.session-seal/v2:";
  if (!sessionId || finalEventHash === null || !/^[a-f0-9]{64}$/.test(finalEventHash) || !seal?.startsWith(prefix)) return false;
  const encoded = seal.slice(prefix.length);
  const signature = Buffer.from(encoded, "base64");
  if (signature.length !== 64 || signature.toString("base64") !== encoded) return false;
  const payload = JSON.stringify(["amc.session-seal", 2, sessionId, finalEventHash]);
  return verify(null, createHash("sha256").update(payload, "utf8").digest(), monitorPem, signature);
}
