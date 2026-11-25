/** The verification memo in src/keys/algorithmPolicy.ts answers exactly as a fresh verification would, for each input. */
import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { derToP1363, lowS, verifyCanonical, verifyWithKey } from "../../src/keys/algorithmPolicy.js";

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

  it("answers P-256 the same way: low-S P1363 verifies, high S, DER and a non-signing key do not", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pem = publicKey.export({ format: "pem", type: "spki" }).toString();
    const message = Buffer.from("c".repeat(64));
    const der = sign("sha256", message, privateKey);
    const p1363 = lowS(derToP1363(der));
    const n = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
    const high = Buffer.concat([p1363.subarray(0, 32), Buffer.from((n - BigInt(`0x${p1363.subarray(32).toString("hex")}`)).toString(16).padStart(64, "0"), "hex")]);
    for (let round = 0; round < 2; round += 1) {
      expect(verifyWithKey(message, pem, p1363)).toBe(true);
      expect(verifyWithKey(message, pem, high)).toBe(false);
      expect(verifyWithKey(message, pem, der)).toBe(false);
      expect(verifyCanonical("ed25519", message, pem, p1363)).toBe(false);
      expect(verifyWithKey(message, "not a key", p1363)).toBe(false);
    }
    expect(() => derToP1363(Buffer.from([0x30, 0x01]))).toThrow("not a strict DER ECDSA P-256 signature");
  });
});
