import { createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

const positive = z.number().int().safe().positive();
const signature = z.string().regex(/^[A-Za-z0-9+/]{86}==$/);
const contract = z.strictObject({
  schema: z.literal("amc.remote-spend-contract/v1"), endpoint: z.string().url().max(2048),
  account: z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/),
  enforcement: z.literal("reject-before-charge-above-cap"), currency: z.literal("USD"),
  maxPerRequestUsdMicros: positive, validFromMs: positive, expiresMs: positive,
});
export const remoteSpendPolicy = z.strictObject({
  providerPublicKeySpkiBase64: z.string().regex(/^[A-Za-z0-9+/]{59}=$/),
  contract, signature, perRequestUsdMicros: positive, totalUsdMicros: positive,
});
type Policy = z.infer<typeof remoteSpendPolicy>;
const hash = (value: unknown) => sha256Hex(canonicalize(value));

function authentic(policy: Policy, payload: unknown, proof: string) {
  const key = createPublicKey({ key: Buffer.from(policy.providerPublicKeySpkiBase64, "base64"), type: "spki", format: "der" });
  return key.asymmetricKeyType === "ed25519" && verify(null, Buffer.from(canonicalize(payload)), key, Buffer.from(proof, "base64"));
}

/** The owner selects the issuer's public key independently of the destination's reply. */
export function checkRemoteSpendPolicy(policy: Policy, endpoint: string, now: number) {
  const c = policy.contract;
  if (!authentic(policy, c, policy.signature) || c.endpoint !== endpoint || now < c.validFromMs ||
      now >= c.expiresMs || policy.perRequestUsdMicros > c.maxPerRequestUsdMicros ||
      policy.perRequestUsdMicros > policy.totalUsdMicros)
    throw Error("The provider spending contract or accepted USD limits are invalid or expired.");
}

export function remoteSpendPreview(policy: Policy, requestBudget: number) {
  // Each indeterminate request consumes its full possible charge, even after a timeout.
  const totalSlots = BigInt(policy.totalUsdMicros) / BigInt(policy.perRequestUsdMicros);
  return {
    contractSha256: hash(policy.contract), account: policy.contract.account,
    issuerKeySha256: sha256Hex(Buffer.from(policy.providerPublicKeySpkiBase64, "base64")),
    perRequestUsdMicros: policy.perRequestUsdMicros, totalUsdMicros: policy.totalUsdMicros,
    maxReservedRequests: Math.min(requestBudget, Number(totalSlots)), expiresMs: policy.contract.expiresMs,
  };
}
export function remoteSpendRequest(policy: Policy, requestId: string) {
  return { schema: "amc.remote-spend-request/v1" as const, currency: "USD" as const, contractSha256: hash(policy.contract),
    requestId, maxChargeUsdMicros: policy.perRequestUsdMicros };
}

/** A completed capped run requires an issuer-signed receipt bound to this result and reservation. */
export function verifyRemoteSpendReceipt(policy: Policy, requestId: string, runId: string, output: string, raw: unknown) {
  const expected = remoteSpendRequest(policy, requestId);
  const receipt = z.strictObject({
    schema: z.literal("amc.remote-spend-receipt/v1"), currency: z.literal("USD"),
    contractSha256: z.literal(expected.contractSha256), requestId: z.literal(requestId),
    maxChargeUsdMicros: z.literal(expected.maxChargeUsdMicros),
    chargedUsdMicros: z.number().int().safe().min(0).max(expected.maxChargeUsdMicros),
    outputSha256: z.literal(sha256Hex(output)), providerRunSha256: z.literal(sha256Hex(runId)), signature,
  }).parse(raw);
  const {signature: proof, ...data} = receipt;
  if (!authentic(policy, data, proof)) throw Error("The endpoint spending receipt failed authentication.");
  return receipt;
}
