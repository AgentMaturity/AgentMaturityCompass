import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signGateReceipt, verifyGateReceipt } from "../scripts/lib/releaseGateReceipt.mjs";
import { checkPrices } from "../scripts/check-model-pricing.mjs";

function keys() {
  const pair = generateKeyPairSync("ed25519");
  return { privateKey: pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    publicKey: pair.publicKey.export({ format: "pem", type: "spki" }).toString() };
}
const receipt = { receiptType: "release-gate", status: "passed", steps: [{ id: "build", status: "passed", needs: [], after: [], allowFailure: false }] };

describe("release gate receipt authentication", () => {
  it("verifies the entire pricing catalogue, rejects a single stale price and checks the pin", async () => {
    const signer = keys();
    const prices = { schema: "amc-model-pricing/1", models: {
      example: { model: "example", pricingAsOf: "2026-09-14", pricingSource: "fixture", pricingFreshness: "verified", inputPer1kTokens: 1, outputPer1kTokens: 2 }
    } };
    const auth = await signGateReceipt(prices, signer.privateKey, signer.publicKey);
    const today = Date.parse("2026-12-13T12:00:00Z");
    await expect(checkPrices(prices, auth, signer.publicKey, today)).resolves.toBe(1);
    await expect(checkPrices(prices, auth, signer.publicKey, today + 86400000)).rejects.toThrow(/90 days/);
    await expect(checkPrices(prices, auth, signer.publicKey, 0)).rejects.toThrow(/future/);
    await expect(checkPrices(prices, auth, keys().publicKey, today)).rejects.toThrow(/signature/);
    prices.models.example.inputPer1kTokens = 0;
    await expect(checkPrices(prices, auth, signer.publicKey, today)).rejects.toThrow(/signature/);
  });
  it("cannot approve an unsigned freshness assertion or a missing review classification", async () => {
    const signer = keys();
    const prices = { schema: "amc-model-pricing/1", models: {
      unattributed: { model: "unattributed", pricingAsOf: "2026-12-14", pricingSource: "fixture", inputPer1kTokens: 1, outputPer1kTokens: 2 }
    } };
    const auth = await signGateReceipt(prices, signer.privateKey, signer.publicKey);
    await expect(checkPrices(prices, auth, signer.publicKey, Date.parse("2026-12-14"))).rejects.toThrow(/unattributed/);
  });
  it("requires complete, nonnegative, unambiguous tariff schedules even with a genuine signature", async () => {
    const signer = keys();
    const today = Date.parse("2026-12-14T12:00:00Z");
    const rates = { inputPer1kTokens: 1, outputPer1kTokens: 2, cacheReadPer1kTokens: 0.5, cacheWritePer1kTokens: null };
    const tier = { ...rates, upToInputTokens: 100000 }, last = { ...rates, upToInputTokens: null };
    for (const invalid of [
      { cacheReadPer1kTokens: -1 }, { peak: { ...rates, outputPer1kTokens: -1 } },
      { tiers: [tier] }, { tiers: [tier, tier, last] }, { tiers: [last, tier] }, { tiers: [tier, last], peak: rates },
      { through: "2026-12-31", successor: { ...rates, effective: "2027-01-02" } },
      { through: "2026-12-13" }, { pricingFreshness: "indicative-legacy" }
    ]) {
      const prices = { schema: "amc-model-pricing/1", models: { example: {
        ...rates, model: "example", pricingAsOf: "2026-12-14", pricingSource: "fixture", pricingFreshness: "verified", ...invalid
      } } };
      const auth = await signGateReceipt(prices, signer.privateKey, signer.publicKey);
      await expect(checkPrices(prices, auth, signer.publicKey, today)).rejects.toThrow(/example/);
    }
  });
  it("signs and verifies using an externally supplied trust root", async () => {
    const pair = keys();
    const auth = await signGateReceipt(receipt, pair.privateKey, pair.publicKey);
    expect(await verifyGateReceipt(receipt, auth, pair.publicKey)).toBe(true);
    expect(auth).not.toHaveProperty("publicKey");
  });
  it("rejects tampered outcomes, dependencies and signature bytes", async () => {
    const pair = keys();
    const auth = await signGateReceipt(receipt, pair.privateKey, pair.publicKey);
    expect(await verifyGateReceipt({ ...receipt, status: "failed" }, auth, pair.publicKey)).toBe(false);
    expect(await verifyGateReceipt({ ...receipt, steps: [{ ...receipt.steps[0], needs: ["unexecuted"] }] }, auth, pair.publicKey)).toBe(false);
    expect(await verifyGateReceipt(receipt, { ...auth, signature: "invalid" }, pair.publicKey)).toBe(false);
  });
  it("refuses a mismatched signing identity and an unrelated verifier key", async () => {
    const pair = keys();
    const unrelated = keys();
    await expect(signGateReceipt(receipt, pair.privateKey, unrelated.publicKey)).rejects.toThrow(/does not match/);
    const auth = await signGateReceipt(receipt, pair.privateKey, pair.publicKey);
    expect(await verifyGateReceipt(receipt, auth, unrelated.publicKey)).toBe(false);
  });
  it("refuses missing or unsupported authentication", async () => {
    const pair = keys();
    expect(await verifyGateReceipt(receipt, null, pair.publicKey)).toBe(false);
    const auth = await signGateReceipt(receipt, pair.privateKey, pair.publicKey);
    expect(await verifyGateReceipt(receipt, { ...auth, algorithm: "unsigned" }, pair.publicKey)).toBe(false);
    expect(await verifyGateReceipt(receipt, { ...auth, v: 2 }, pair.publicKey)).toBe(false);
    expect(await verifyGateReceipt(receipt, { ...auth, publicKeyFingerprint: "incorrect" }, pair.publicKey)).toBe(false);
    expect(await verifyGateReceipt(receipt, { ...auth, payloadSha256: "incorrect" }, pair.publicKey)).toBe(false);
  });
});
