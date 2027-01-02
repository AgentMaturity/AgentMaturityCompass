import { createHmac } from "node:crypto";
import { secretEquals } from "../utils/secretEquals.js";

// RFC 6238, 30 second intervals. The standard SHA-1 HMAC mode is supported by common authenticator apps.
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const stepAt = (ts: number) => Math.floor(ts / 30_000);

export function authenticatorCode(manualKey: string, ts: number): string {
  if (!/^[A-Z2-7]{32}$/.test(manualKey)) throw new Error("Invalid authenticator key.");
  const key = Buffer.alloc(20);
  let bits = 0, value = 0, cursor = 0;
  for (const symbol of manualKey) {
    value = (value << 5) | alphabet.indexOf(symbol);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      key[cursor++] = (value >>> bits) & 255;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(stepAt(ts)));
  const digest = createHmac("sha1", key).update(counter).digest();
  key.fill(0);
  const code = digest.readUInt32BE(digest[19]! & 0xf) & 0x7fffffff;
  return String(code % 1_000_000).padStart(6, "0");
}

/** Use at most one adjacent interval for clock drift. Never move the accepted counter backwards. */
export function acceptedStep(manualKey: string, raw: string, previous: number, now: number): number | null {
  const code = raw.trim().replaceAll(" ", "");
  if (!/^[0-9]{6}$/.test(code)) return null;
  let found: number | null = null;
  for (const offset of [-30_000, 0, 30_000]) {
    if (now + offset < 0) continue;
    const counter = stepAt(now + offset);
    if (secretEquals(authenticatorCode(manualKey, now + offset), code) && counter > previous) found = counter;
  }
  return found;
}
