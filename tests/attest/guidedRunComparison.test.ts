/// <reference types="node" />
import { expect, test } from "vitest";
import { compareGuidedRuns } from "../../src/attest/compareGuidedRuns.js";
import type { ReplyVerdict } from "../../src/attest/replyCheckSchema.js";
import type { RunManifest } from "../../src/attest/runManifestVerification.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { artifact, excluded, hash, roles, sample } from "../helpers/replyCheckFixture.js";

const other = sha256Hex("other");
const setup = { schema: "amc.reply-reservation/v1", reviewDigest: hash, checksDigest: hash, issuedAt: 1000, excluded,
  artifactFingerprint: artifact.keyid, monitorFingerprint: excluded.monitor, verifierKeyPem: roles.session.publicKeyPem } as const;
// The callers have verified the signatures before they compare, so any stored proof stands for a checked one here.
const proof = { payloadType: "application/vnd.amc.reply-check.v1+json", payload: "e30=", signatures: [{ keyid: hash, sig: "" }] } as const;
const verdict: ReplyVerdict = { schema: "amc.reply-verdict/v1", role: "verifier", scope: "reply-text", recordedAt: 2000,
  runDigest: hash, textDigest: hash, detector: "amc-claim/1", claimed: false, status: "did-not-pass",
  rules: [{ kind: "include", passed: true }, { kind: "avoid", passed: false }] };

/** Two finished runs of one reviewed task by one person: the second starts when the first has ended. */
function pair() {
  const first = { ...sample(setup, ["green"]), startedAt: 1000, endedAt: 2000 };
  first.trial!.connection = "local";
  first.trial!.check!.proof = { ...proof, signatures: [...proof.signatures] };
  const second = structuredClone(first);
  second.sessionRoot = second.sessionSha256 = second.trial!.reviewDigest = other;
  second.startedAt = first.endedAt;
  return { first, second };
}

test("two runs of the same task show whether the request, the reply and each rule changed", () => {
  const { first, second } = pair();
  expect(compareGuidedRuns({ run: first, verdict }, { run: second, verdict })).toEqual({
    request: "same", replyText: "same", rulesLost: [], rulesGained: [] });
  second.requests[0]!.requestSha256 = other;
  const later = { ...verdict, textDigest: other, rules: verdict.rules.map(rule => ({ ...rule, passed: !rule.passed })) };
  expect(compareGuidedRuns({ run: first, verdict }, { run: second, verdict: later })).toEqual({
    request: "changed", replyText: "changed", rulesLost: ["include"], rulesGained: ["avoid"] });
});

test.each<[string, (run: RunManifest) => void]>([
  ["an unchecked reply", run => { delete run.trial!.check!.proof; }],
  ["the same session", run => { run.sessionSha256 = hash; }],
  ["the same record of a session", run => { run.sessionRoot = hash; }],
  ["the same review", run => { run.trial!.reviewDigest = hash; }],
  ["a run that began before the first one ended", run => { run.startedAt = 1999; }],
  ["another recorder", run => { run.monitorFingerprint = other; }],
  ["another agent", run => { run.identity.agentId = "second"; }],
  ["another person", run => { run.identity.trigger!.subjectSha256 = other; }],
  ["another sign-in", run => { run.identity.credential = "not-recorded"; }],
  ["another connection", run => { run.trial!.connection = "key"; }],
  ["other answers", run => { run.trial!.answersDigest = other; }],
  ["another example pack", run => { run.trial!.packDigest = other; }],
  ["other reply rules", run => { run.trial!.check!.setup.checksDigest = other; }],
  ["another signing key", run => { run.trial!.check!.setup.artifactFingerprint = other; }],
  ["another company", run => { run.requests[0]!.providerId = "second"; }],
  ["another model", run => { run.requests[0]!.model = "second"; }],
  ["another instruction", run => { run.requests[0]!.systemPromptSha256 = other; }],
  ["other settings", run => { run.requests[0]!.settingsSha256 = other; }]
])("%s gives no comparison at all", (_, change) => {
  const { first, second } = pair();
  change(second);
  expect(compareGuidedRuns({ run: first, verdict }, { run: second, verdict })).toBeUndefined();
});

test("sample answers, a missing verdict and other rules are never compared", () => {
  const { first, second } = pair();
  const compare = (left: ReplyVerdict | null, right?: ReplyVerdict) => compareGuidedRuns({ run: first, verdict: left }, { run: second, verdict: right });
  expect(compare(null, verdict)).toBeUndefined();
  expect(compare(verdict)).toBeUndefined();
  expect(compare(verdict, { ...verdict, rules: verdict.rules.slice(1) })).toBeUndefined();
  expect(compare(verdict, { ...verdict, rules: [verdict.rules[0]!, { kind: "exact", passed: false }] })).toBeUndefined();
  first.trial!.connection = second.trial!.connection = "sample";
  expect(compare(verdict, verdict)).toBeUndefined();
});
