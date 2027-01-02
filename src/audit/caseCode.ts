import { toBase32 } from "../utils/base32.js";

export function caseCode(bytes: Uint8Array): string {
  if (bytes.length !== 32) throw new Error("A complete SHA-256 fingerprint is required.");
  return "AMC2-" + toBase32(bytes).toUpperCase().match(/.{4}/g)!.join("-");
}

export function normalizeCaseCode(input: string): string | null {
  const text = input.trim();
  // The last symbol contains just bit 256 followed by four zero bits.
  if (!/^AMC2-?(?:[A-Z2-7]{4}-?){12}[A-Z2-7]{3}[AQ]$/i.test(text)) return null;
  return "AMC2-" + text.toUpperCase().slice(4).replaceAll("-", "").match(/.{4}/g)!.join("-");
}
