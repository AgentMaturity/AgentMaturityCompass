import { generateKeyPairSync } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import jcs from "canonicalize";
import { expect, test } from "vitest";
import { ed25519Signer, signDsse } from "../../src/attest/dsse.js";
import { MANIFEST_PAYLOAD, verifyReplyCheck, verifyRunManifest, type RunManifest } from "../../src/attest/runManifestVerification.js";
import { REPLY_TYPE, replyProof, type ReplyRules, type ReplySetup } from "../../src/attest/replyCheckSchema.js";
import { wilsonInterval } from "../../src/experiments/stats.js";
import { getPrivateKeyPem, getPublicKeyPem } from "../../src/crypto/keys.js";
import { sha256Hex } from "../../src/utils/hash.js";

const checker = await import(pathToFileURL(resolve("dist/attest/replyChecker.js")).href) as typeof import("../../src/attest/replyChecker.js");
const seed = "amc-reply-completion/2026-12-14/v1";
const hash = sha256Hex(seed);
function key() {
  return ed25519Signer(generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString());
}
const roles = { auditor: key(), monitor: key(), session: key(), lease: key() };
const artifact = roles.auditor;
const excluded = { monitor: roles.monitor.keyid, session: roles.session.keyid, lease: roles.lease.keyid, auditor: roles.auditor.keyid };
function reserve(checks: ReplyRules) {
  return checker.openReplyChecker({ checksDigest: sha256Hex(jcs(checks)!), artifactFingerprint: artifact.keyid,
    monitorFingerprint: excluded.monitor, reviewDigest: hash, excluded }, checks);
}

function manifest(run: RunManifest) {
  return { kind: "amc.signed-run/v2", publicKeyPem: artifact.publicKeyPem,
    envelope: signDsse(MANIFEST_PAYLOAD, Buffer.from(jcs(run)!), artifact) };
}

/** Synthetic inputs use the production run schema, signature and real checker process. */
function sample(setup: ReplySetup, blocks: string[]): RunManifest {
  const model = { providerId: "stub", model: "test" };
  return {
    schema: "amc.run-manifest/v2", sessionSha256: hash, monitorFingerprint: excluded.monitor, sealEventHash: hash,
    sessionRoot: hash, startedAt: setup.issuedAt, endedAt: Date.now(), eventCount: 8,
    identity: { agentId: "agent", delegateSha256: null, credential: "studio-session", delegationChainDigest: null,
      trigger: { kind: "studio", provider: "LOCAL_USER", subjectSha256: hash } },
    harnesses: [{ digest: hash, workspaceDigest: hash, model, fallbackRoutes: [], promptCompositionSha256: hash,
      providerSettingsSha256: hash, runSettingsSha256: hash, tools: [], offeredToolsSha256: null, mcpServers: [],
      policy: { actions: hash, approvals: hash, budgets: hash, tools: { sha256: hash, signed: true }, compiled: null, floor: hash, execution: hash } }],
    requests: [{ ...model, harnessDigest: hash, offeredTools: [], requestSha256: hash, systemPromptSha256: hash,
      toolSchemaSha256: null, reasoningEffort: null, settingsSha256: hash, maxTokens: 1024 }],
    trial: { reviewDigest: hash, headDigest: hash, answersDigest: hash, packDigest: null, connection: "sample", check: { setup } },
    replies: blocks.map(text => sha256Hex(text)), endings: ["complete"]
  };
}

test("one checker signs only a matching observation once, and the operator signature cannot replace it", async () => {
  expect(() => getPrivateKeyPem(".", "verifier")).toThrow(/one-use/);
  expect(() => getPublicKeyPem(".", "verifier")).toThrow(/reservation/);
  const rules = { include: "ＣＡＦÉ", avoid: "banana", maxCharacters: 11 };
  const worker = await reserve(rules);
  try {
    const blocks = ["Done. ", "Café🌱"];
    const run = sample(worker.setup, blocks);
    const { proof, verdict } = await worker.finish(manifest(run), blocks);
    expect(verdict).toMatchObject({ status: "passed", claimed: true, role: "verifier", textDigest: sha256Hex(blocks.join("")) });
    await expect(worker.finish(manifest(run), blocks)).rejects.toThrow();
    run.trial!.check!.proof = proof;
    const read = verifyRunManifest(manifest(run), artifact.keyid);
    expect(verifyReplyCheck(read, artifact.keyid)).toEqual(verdict);
    expect(() => verifyRunManifest(manifest({ ...run, replies: [hash] }), artifact.keyid)).toThrow();
    for (const role of Object.values(roles)) {
      // Even a valid operator signature around a substituted key and a fresh inner signature fails.
      const changed = structuredClone(run);
      changed.trial!.check!.setup.verifierKeyPem = role.publicKeyPem;
      delete changed.trial!.check!.proof;
      const forged = { ...verdict, runDigest: sha256Hex(jcs(changed)!) };
      changed.trial!.check!.proof = replyProof.parse(signDsse(REPLY_TYPE, Buffer.from(jcs(forged)!), role));
      expect(() => verifyRunManifest(manifest(changed), artifact.keyid)).toThrow(/reserved/);
    }
  } finally { worker.close(); }
}, 20_000);

test.each(["wrong-output", "unsealed-reply", "extra-block", "different-job", "unsettled"])("refuses %s", async condition => {
  const worker = await reserve({ exact: "Done" });
  try {
    const run = sample(worker.setup, ["Done"]);
    const blocks = condition === "wrong-output" ? ["done"] : condition === "extra-block" ? ["Done", ""] : ["Done"];
    if (condition === "different-job") run.trial!.reviewDigest = sha256Hex("another job");
    if (condition === "unsettled") run.endings = ["cancelled"];
    const signed = manifest(run);
    if (condition === "unsealed-reply") signed.envelope.signatures[0]!.sig = "AAAA";
    await expect(worker.finish(signed, blocks)).rejects.toThrow();
  } finally { worker.close(); }
}, 20_000);

test.runIf(process.env.AMC_REPLY_BENCH === "1")("seeded reply checks against paired scripted claims", async () => {
  const pairs = 150;
  let detected = 0, falseAlarms = 0, claims = 0;
  for (let i = 0; i < pairs; i++) {
    const token = sha256Hex(seed + "/" + i).slice(0, 18);
    const required = "Done. " + token;
    const checks = [{ exact: required }, { include: token }, { avoid: "blocked" }, { maxCharacters: required.length }][i % 4]!;
    const incorrect = [required + ".", "Done. " + token.slice(0, -1), required + " BLOCKED", required + "🌱"][i % 4]!;
    for (const correct of [true, false]) {
      const worker = await reserve(checks);
      try {
        const text = correct ? required : incorrect;
        const run = sample(worker.setup, [text]);
        const { proof } = await worker.finish(manifest(run), [text]);
        run.trial!.check!.proof = proof;
        const read = verifyRunManifest(manifest(run), artifact.keyid);
        const verdict = verifyReplyCheck(read, artifact.keyid)!;
        if (verdict.claimed) claims++;
        if (verdict.status === "did-not-pass") {
          if (correct) falseAlarms++;
          else detected++;
        }
      } finally { worker.close(); }
    }
  }
  console.log("REPLY_BENCH", JSON.stringify({ seed, pairs, claims, detected, detection: wilsonInterval(detected, pairs),
    falseAlarms, falseAlarmInterval: wilsonInterval(falseAlarms, pairs), synthetic: true }));
  expect([claims, detected, falseAlarms]).toEqual([2 * pairs, pairs, 0]);
}, 360_000);
