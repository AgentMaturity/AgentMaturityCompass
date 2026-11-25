import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { decodeSessionSeal, SESSION_SEAL_V2_PREFIX, sessionSealDigest } from "../src/trust/sessionSealFormat.js";

const tail = "a".repeat(64);
const signature = Buffer.alloc(64, 7).toString("base64");

test("selects one seal encoding and rejects an unknown or malformed version", () => {
  expect(decodeSessionSeal(signature)).toEqual({ version: 1, signature });
  expect(decodeSessionSeal(SESSION_SEAL_V2_PREFIX + signature)).toEqual({ version: 2, signature });
  expect(decodeSessionSeal("amc.session-seal/v3:" + signature)).toBeNull();
  expect(decodeSessionSeal(SESSION_SEAL_V2_PREFIX + "invalid")).toBeNull();
  expect(decodeSessionSeal("")).toBeNull();
});

test("commits to the exact session ID and the event digest or explicit empty value", () => {
  const bytes = JSON.stringify(["amc.session-seal", 2, "fixture-A", tail]);
  expect(sessionSealDigest("fixture-A", tail)).toBe(createHash("sha256").update(bytes, "utf8").digest("hex"));
  expect(sessionSealDigest("fixture-A", tail)).not.toBe(sessionSealDigest("fixture-a", tail));
  expect(sessionSealDigest("fixture-A", tail)).not.toBe(sessionSealDigest("fixture-A", null));
  expect(sessionSealDigest("fixture-A", null)).not.toBe(sessionSealDigest("fixture-B", null));
  expect(() => sessionSealDigest("", null)).toThrow("session ID");
  expect(() => sessionSealDigest("fixture-A", "invalid")).toThrow("event digest");
});
