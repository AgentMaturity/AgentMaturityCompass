import { isSha256HexDigest } from "../utils/hash.js";

/** Only a governed file check can pin a digest. A shell command stays a separate kind of check. */
export function expectedFileDigest(start: Record<string, unknown>): string | null {
  const expected = start.expectedSha256;
  return start.toolName === "fs.read" && typeof expected === "string" && isSha256HexDigest(expected) ? expected : null;
}

export function compareFileObservation(expected: string, recorded: unknown) {
  if (typeof recorded !== "string" || !isSha256HexDigest(recorded)) return "unavailable";
  return expected === recorded ? "passed" : "failed";
}
