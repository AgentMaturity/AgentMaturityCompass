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
  expect(mark({ trustTier: "OBSERVED" }, "user/message")).toBe("said");
  expect(mark({ answer: "allow", answeredBy: "approvals-engine", trustTier: "OBSERVED" }, "approval/answer")).toBe("said");
  expect(mark({ auditType: "APPROVAL_DECIDED" })).toBe("said");
  for (const source of ["watch", "import", "unrecognized", "bridge-report"]) {
    expect(mark({ source, trustTier: "OBSERVED" })).toBe("told");
  }
  for (const auditType of ["NO_CODE_EXECUTION_INGESTED", "NO_CODE_ACTION_CAPTURED"]) {
    expect(mark({ auditType, trustTier: "OBSERVED" })).toBe("told");
  }
  expect(mark({ sourceProtocol: "aep", trustTier: "OBSERVED" }, "tool_action")).toBe("told");
  expect(mark({ contentTier: "SELF_REPORTED", source: "hook" })).toBe("told");
  expect(mark({ trustTier: "ATTESTED" })).toBe("told");
});

test("a person is named as the source only when a person answered", () => {
  function mark(meta: object, event_type = "audit") {
    return strengthOf({ meta_json: JSON.stringify(meta), event_type }, readerTrustFor(), null);
  }
  for (const meta of [{ answer: "allow", answeredBy: "answerer:scoped-exception" }, { answer: "deny", answeredBy: "answerer:rule" },
    { answer: "unavailable", answeredBy: "approvals-engine" }, { answer: "unavailable", answeredBy: "seam:withdrawn" }]) {
    expect(mark({ ...meta, trustTier: "OBSERVED" }, "approval/answer")).toBe("seen");
  }
  expect(mark({ auditType: "ACTION_STATE", resolution: "operator", trustTier: "SELF_REPORTED" })).toBe("said");
  expect(mark({ auditType: "NATIVE_TASK_QUEUE", source: "amc-task-queue", trustTier: "SELF_REPORTED" })).toBe("seen");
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
