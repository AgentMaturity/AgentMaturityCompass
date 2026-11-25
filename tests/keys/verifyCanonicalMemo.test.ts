/** The verification memo in src/keys/algorithmPolicy.ts answers exactly as a fresh verification would, for each input. */
import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyCanonical, verifyWithKey } from "../../src/keys/algorithmPolicy.js";

const pair = () => { const { publicKey, privateKey } = generateKeyPairSync("ed25519"); return { pem: publicKey.export({ format: "pem", type: "spki" }).toString(), privateKey }; };

describe("verification memo", () => {
  it("never lets a remembered answer stand for other inputs", () => {
    const a = pair(), b = pair();
    const message = Buffer.from("a".repeat(64));
    const signature = sign(null, message, a.privateKey);
    const flipped = Buffer.from(signature); flipped[0]! ^= 1;
    for (let round = 0; round < 2; round += 1) {
      expect(verifyWithKey(message, a.pem, signature)).toBe(true);
      expect(verifyWithKey(message, a.pem, flipped)).toBe(false);
      expect(verifyWithKey(message, b.pem, signature)).toBe(false);
      expect(verifyWithKey(Buffer.from("b".repeat(64)), a.pem, signature)).toBe(false);
      expect(verifyCanonical("ecdsa-p256-sha256", message, a.pem, signature)).toBe(false);
      expect(verifyWithKey(message, a.pem.replaceAll("\n", "\r\n"), signature)).toBe(true);
    }
    const large = Buffer.alloc(8192, 1);
    expect(verifyWithKey(large, a.pem, sign(null, large, a.privateKey))).toBe(true);
    expect(verifyWithKey(large, a.pem, signature)).toBe(false);
  });
});
