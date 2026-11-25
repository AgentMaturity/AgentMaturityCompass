import { generateKeyPairSync } from "node:crypto";
import { expect, test } from "vitest";
import { signHexDigest } from "../src/crypto/keys.js";
import { verifySessionRecords, verifySessionSealSignature } from "../src/persistence/sessionRecordVerification.js";
import type { EvidenceEvent, SessionRecord } from "../src/types.js";
import { SESSION_SEAL_V2_PREFIX, sessionSealDigest } from "../src/trust/sessionSealFormat.js";
import { sha256Hex } from "../src/utils/hash.js";

const signingKey = generateKeyPairSync("ed25519");
const privateKey = signingKey.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
const publicKey = signingKey.publicKey.export({ format: "pem", type: "spki" }).toString();
const tail = sha256Hex("synthetic published tail");
const emptyDigest = sha256Hex("EMPTY_SESSION");

const signV2 = (sessionId: string, finalHash: string | null) =>
  SESSION_SEAL_V2_PREFIX + signHexDigest(sessionSealDigest(sessionId, finalHash), privateKey);

function checkRecord(signature: string, finalHash: string, rows: readonly EvidenceEvent[], rejectLegacyEmpty: boolean): string[] {
  const record: SessionRecord = { session_id: "fixture-a", started_ts: 1, ended_ts: 2, runtime: "unknown",
    binary_path: "fixture", binary_sha256: sha256Hex("fixture"), session_final_event_hash: finalHash, session_seal_sig: signature };
  const errors: string[] = [];
  verifySessionRecords(rows, [record], [publicKey], errors, undefined, { rejectLegacyEmpty });
  return errors;
}

test("requires a bound empty seal where the store cannot otherwise establish session emptiness", () => {
  const legacy = signHexDigest(emptyDigest, privateKey);
  expect(checkRecord(legacy, emptyDigest, [], false)).toEqual([]);
  expect(checkRecord(legacy, emptyDigest, [], true)).toEqual([
    "Session fixture-a cannot verify because legacy empty seal: emptiness is not bound to this session. Run amc session verify --orphans."
  ]);
  expect(checkRecord(signV2("fixture-a", null), emptyDigest, [], true)).toEqual([]);
  expect(checkRecord(signV2("fixture-b", null), emptyDigest, [], true)).toEqual(["Session fixture-a seal signature invalid"]);
});

test("refuses a bound seal that disagrees with the observed event presence", () => {
  const row = { id: "fixture-row", session_id: "fixture-a", event_hash: tail } as EvidenceEvent;
  expect(checkRecord(signV2("fixture-a", tail), tail, [row], true)).toEqual([]);
  expect(checkRecord(signV2("fixture-a", null), tail, [row], true)).toEqual(["Session fixture-a seal signature invalid"]);
  expect(checkRecord(signV2("fixture-a", tail), emptyDigest, [], true)).toEqual(["Session fixture-a seal signature invalid"]);
});

test("requires the exact recorded identity and final event for a v2 signature", () => {
  const signature = signV2("fixture-a", tail);
  expect(verifySessionSealSignature("fixture-a", tail, signature, [publicKey])).toBe(true);
  expect(verifySessionSealSignature("fixture-b", tail, signature, [publicKey])).toBe(false);
  expect(verifySessionSealSignature("fixture-a", sha256Hex("another tail"), signature, [publicKey])).toBe(false);
});

test("uses the v2 empty representation only with the explicit empty state and marker", () => {
  const signature = signV2("fixture-a", null);
  expect(verifySessionSealSignature("fixture-a", emptyDigest, signature, [publicKey], true)).toBe(true);
  expect(verifySessionSealSignature("fixture-a", emptyDigest, signature, [publicKey])).toBe(false);
  expect(verifySessionSealSignature("fixture-a", tail, signature, [publicKey], true)).toBe(false);
  expect(verifySessionSealSignature("fixture-a", emptyDigest, signV2("fixture-a", tail), [publicKey], true)).toBe(false);
});

test("verifies untouched legacy nonempty signatures without falling back from an explicit format", () => {
  const signature = signHexDigest(tail, privateKey);
  expect(verifySessionSealSignature("fixture-a", tail, signature, [publicKey])).toBe(true);
  expect(verifySessionSealSignature("fixture-a", tail, SESSION_SEAL_V2_PREFIX + signature, [publicKey])).toBe(false);
  expect(verifySessionSealSignature("fixture-a", tail, "amc.session-seal/v3:" + signature, [publicKey])).toBe(false);
});
