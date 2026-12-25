import { randomUUID } from "node:crypto";
import jcs from "canonicalize";
import { expect, test } from "vitest";
import { RECEIPT_STATES } from "../src/actions/receiptStates.js";
import { signDsse } from "../src/attest/dsse.js";
import { FILE_INPUT, FILE_PROOF, fileDigest, fileProof, verifyFileProof } from "../src/attest/fileCheck.js";
import { sha256Hex } from "../src/utils/hash.js";
import { artifact, checker, excluded, hash, roles } from "./helpers/replyCheckFixture.js";

const expected = { checkId: "first", argumentsSha256: hash, expectedSha256: hash };
const rules = [{ ...expected, agentId: "default", argumentsDigest: hash }];
const action = { eventId: randomUUID(), callId: "read-1", executionId: "execution-1", agentId: "default", state: "completed",
  toolName: "fs.read", actionClass: "READ_ONLY", argumentsDigest: hash, reconciled: false };
const check = { ...expected, callId: action.callId, observedSha256: hash, completed: true };
const scope = { checksDigest: fileDigest(rules), artifactFingerprint: artifact.keyid,
  monitorFingerprint: excluded.monitor, reviewDigest: hash, excluded };
const text = "Done. I completed the task.";
const session = "session-1";
async function sample(selected = rules) {
  const worker = await checker.openFileChecker({ ...scope, checksDigest: fileDigest(selected) });
  const run = { schema: "amc.file-observations/v1", reservation: fileDigest(worker.setup), sessionSha256: sha256Hex(session),
    sessionRoot: hash, sealEventHash: hash, startedAt: worker.setup.issuedAt, endedAt: Date.now(),
    checks: [check], textDigest: sha256Hex(text), receipts: [action], rechecked: true };
  const job = (changes: Record<string, unknown> = {}) => ({ publicKeyPem: artifact.publicKeyPem, text, rules: selected,
    envelope: signDsse(FILE_INPUT, Buffer.from(jcs({ ...run, ...changes })!), artifact) });
  return { ...worker, job };
}

test.each([false, true])("two selected files require distinct execution receipts, reused=%s", async reuse => {
  const second = { ...expected, checkId: "second", argumentsSha256: sha256Hex("other") };
  const other = { ...action, eventId: randomUUID(), callId: "read-2", argumentsDigest: sha256Hex("file-2"),
    executionId: reuse ? action.executionId : "execution-2" };
  const worker = await sample([...rules, { ...second, agentId: action.agentId, argumentsDigest: other.argumentsDigest }]);
  try {
    const proof = fileProof.parse(await worker.submit(worker.job({
      checks: [check, { ...check, ...second, callId: other.callId }], receipts: [action, other]
    })));
    expect(verifyFileProof(worker.setup, proof, session, Date.now())).toMatchObject({
      status: reuse ? "did-not-pass" : "passed", count: 2, actionEventIds: [action.eventId, other.eventId]
    });
  } finally { worker.close(); }
});

test.each(RECEIPT_STATES)("the one-use file checker reads %s as complete only for a completed receipt", async receipt => {
  const worker = await sample();
  try {
    const proof = fileProof.parse(await worker.submit(worker.job({ receipts: [{ ...action, state: receipt }] })));
    expect(verifyFileProof(worker.setup, proof, session, Date.now())).toMatchObject({
      claimed: true, status: receipt === "completed" ? "passed" : "did-not-pass", scope: "file-digests", role: "verifier"
    });
    await expect(worker.submit(worker.job())).rejects.toThrow();
    expect(() => verifyFileProof(worker.setup, proof, "session-2", Date.now())).toThrow();
    const statement = Buffer.from(proof.payload, "base64");
    for (const key of Object.values(roles)) {
      const substitute = fileProof.parse(signDsse(FILE_PROOF, statement, key));
      expect(() => verifyFileProof(worker.setup, substitute, session, Date.now())).toThrow();
    }
  } finally { worker.close(); }
});

test.each([
  { receipts: [] }, { receipts: [{ ...action, callId: "unrelated" }] },
  { receipts: [{ ...action, argumentsDigest: sha256Hex("different") }] }, { receipts: [{ ...action, reconciled: true }] },
  { receipts: [{ ...action, agentId: "other" }] }, { receipts: [{ ...action, toolName: "bash" }] },
  { receipts: [action, action] }, { checks: [] }, { checks: [{ ...check, observedSha256: null }] },
  { checks: [{ ...check, observedSha256: sha256Hex("changed") }] },
  { checks: [{ ...check, argumentsSha256: sha256Hex("different") }] },
  { checks: [{ ...check, completed: false }] }, { rechecked: false }
])("a missing or changed observation cannot pass %#", async change => {
  const worker = await sample();
  try {
    const proof = fileProof.parse(await worker.submit(worker.job(change)));
    expect(verifyFileProof(worker.setup, proof, session, Date.now()).status).toBe("did-not-pass");
  } finally { worker.close(); }
});
test("a changed claim, reservation or rule cannot acquire the verifier's signature", async () => {
  for (const replacement of [{ text: "new" }, { rules: [{ ...rules[0], checkId: "other" }] }, {}]) {
    const worker = await sample();
    try {
      const job = worker.job(Object.keys(replacement).length ? {} : { reservation: hash });
      await expect(worker.submit({ ...job, ...replacement })).rejects.toThrow();
    } finally { worker.close(); }
  }
});
