import assert from "node:assert/strict";
import { issueAssessorAttestation, verifyAssessorAttestation } from "../src/attest/assessorRegistry.js";
import { assessorFixture } from "../tests/fixtures/assessorAttestation.js";

console.log("TEST ONLY — synthetic evidence, local AWS KMS emulator; not a real attestation");
const f = assessorFixture();
const record = await issueAssessorAttestation(f.body, f.input, f.signer);
assert(f.emulated.requests.some(({ operation }) => operation === "Sign"));
console.log(`Signed: ${record.type} v${record.version}, ${record.signature.alg}; provider calls: ${f.emulated.requests.map(({ operation }) => operation).join(", ")}`);

const verdict = verifyAssessorAttestation(JSON.parse(JSON.stringify(record)), f.input);
assert.equal(verdict.finding, "pass");
console.log(`Verified test finding: ${verdict.finding}; valid as of ${verdict.validAsOf} against held registry and trust list`);

function showRefusal(label: string, reason: RegExp) {
  assert.throws(() => verifyAssessorAttestation(record, f.input), (error: Error) => {
    assert.match(error.message, reason);
    console.log(`${label}: refused (${error.message})`);
    return true;
  });
}
f.registry.assessors[0]!.status = "revoked";
showRefusal("Revoked assessor", /assessor is revoked/);
f.registry.assessors[0]!.status = "active";
f.time.now = new Date(f.body.expiresAt);
showRefusal("Expired attestation", /attestation expired/);
f.time.now = new Date(f.body.issuedAt);
f.registry.assessors[0]!.expiresAt = f.body.issuedAt;
showRefusal("Expired assessor", /assessor term refused/);
