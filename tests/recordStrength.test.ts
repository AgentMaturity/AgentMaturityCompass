import { expect, test } from "vitest";
import { bundleDigest, readerTrustFor } from "../src/claims/evidenceProvenance.js";
import { signHexDigest } from "../src/crypto/keys.js";
import { strengthOf } from "../src/evidence/recordStrength.js";
import { sha256Hex } from "../src/utils/hash.js";
import { context, listEntry, testKey, trustList } from "./trust/trustFixtures.js";

test("the writer and content decide the mark, including watched tools and reviewed examples", () => {
  function mark(meta: object, event_type = "audit", provider = "local") {
    return strengthOf({ meta_json: JSON.stringify(meta), event_type }, readerTrustFor(), provider);
  }
  expect(mark({ source: "sample" })).toBe("made");
  expect(mark({ reviewedExample: true, trustTier: "OBSERVED" }, "assistant/block", "stub")).toBe("made");
  expect(mark({ reviewedExample: true, trustTier: "OBSERVED" }, "assistant/block")).toBe("seen");
  expect(mark({ auditType: "PRACTICE_V1" })).toBe("seen");
  expect(mark({ trustTier: "OBSERVED_HARDENED" })).toBe("seen");
  for (const source of ["manual", "a4-store", "operator"]) expect(mark({ source })).toBe("said");
  for (const event of ["user/message", "approval/answer"]) expect(mark({ trustTier: "OBSERVED" }, event)).toBe("said");
  expect(mark({ auditType: "APPROVAL_DECIDED" })).toBe("said");
  for (const source of ["watch", "import", "unrecognized", "bridge-report"]) {
    expect(mark({ source, trustTier: "OBSERVED" })).toBe("told");
  }
  expect(mark({ contentTier: "SELF_REPORTED", source: "hook" })).toBe("told");
  expect(mark({ trustTier: "ATTESTED" })).toBe("told");
});

test("only an independently admitted signature on this copy counts as checked", () => {
  const key = testKey();
  const trust = context({ lists: [trustList([listEntry(key, { purposes: ["independent-attestation"] })])] });
  const sha256 = sha256Hex("example");
  const bundle = [{ id: "original", sha256, ts: 1, agentId: "a", sessionId: "s" }];
  const digestSha256 = bundleDigest(bundle);
  const attestation = { bundle, digestSha256, keyId: key.keyId, sigB64: signHexDigest(digestSha256, key.privateKeyPem) };
  const meta = { source: "attested_ingest", agentId: "a", originalEventId: "original", trustTier: "ATTESTED", attestation };
  const row = { event_type: "audit", meta_json: JSON.stringify(meta), session_id: "s", ts: 1, payload_sha256: sha256 };
  expect(strengthOf(row, () => ({ trustList: trust }), null)).toBe("checked");
  expect(strengthOf(row, () => ({ trustList: null }), null)).toBe("told");
});
