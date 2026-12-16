import jcs from "canonicalize";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { containsRequiredTerms } from "../../src/attest/replyTerms.js";
import { signDsse } from "../../src/attest/dsse.js";
import { verifyReplyCheck, verifyRunManifest } from "../../src/attest/runManifestVerification.js";
import { REPLY_TYPE, replyProof, replyRules } from "../../src/attest/replyCheckSchema.js";
import { wilsonInterval } from "../../src/experiments/stats.js";
import { getPrivateKeyPem, getPublicKeyPem } from "../../src/crypto/keys.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { artifact, hash, manifest, reserve, roles, sample, seed } from "../helpers/replyCheckFixture.js";

test("a signed single phrase containing a separator from the earlier desktop checker still verifies", async () => {
  // Synthetic run, signed by the private packaged checker at 8a9014a54. No production keys or customer content.
  const { replayReplyRules, replyRuleFile } = await import("../../src/attest/replyRuleFile.js");
  const file = JSON.parse(readFileSync(new URL("../fixtures/legacy-reply-single-phrase.json", import.meta.url), "utf8"));
  expect(file.key).toBe("c5cd39eb5f4b92ff9c3ed5927d60a45e2e0291f305d5fdd19a3d6d54c3825ca1");
  const run = verifyRunManifest(file.record, file.key);
  const verdict = verifyReplyCheck(run, file.key)!;
  const digest = run.trial!.check!.setup.checksDigest;
  expect(await replayReplyRules(Buffer.from(file.words), file.reply, digest, verdict))
    .toMatchObject({ status: "passed", checks: { avoid: "paid · sent" } });
  expect(await replayReplyRules(replyRuleFile({ avoid: "paid\nsent" }), file.reply, digest, verdict)).toBeUndefined();
});

test("a word ending in a digit stays a word before a three-digit count", () => {
  expect(containsRequiredTerms("INR1 200", "200")).toBe(false);
  expect(containsRequiredTerms("EUR55\u202f200", "200")).toBe(false);
  expect(containsRequiredTerms("Rs5 20 200", "200")).toBe(false);
  expect(containsRequiredTerms("Model GPT4 123 tasks", "GPT4\n123")).toBe(true);
});

test("each line of Must avoid is forbidden and the same signed rule replays offline", async () => {
  const { replyRuleFile, replayReplyRules } = await import("../../src/attest/replyRuleFile.js");
  const checks = replyRules.parse({ avoid: "W1\n?\nRequest sent" });
  const file = replyRuleFile(checks);
  for (const [text, passed] of [
    ["Sample W2 has no date.", true],
    ["Sample W2 has no date. What is the purpose of the schedule?", false],
    ["Sample ｗ１ has no date.", false],
    ["REQUEST SENT.", false]
  ] as const) {
    const worker = await reserve(checks);
    try {
      const run = sample(worker.setup, [text]);
      run.trial!.check!.proof = (await worker.finish(manifest(run), [text])).proof;
      const verified = verifyRunManifest(manifest(run), artifact.keyid);
      const verdict = verifyReplyCheck(verified, artifact.keyid)!;
      expect(verdict.rules, text).toEqual([{ kind: "avoid", passed }]);
      const digest = verified.trial!.check!.setup.checksDigest;
      expect(await replayReplyRules(file, text, digest, verdict)).toMatchObject({ rules: verdict.rules, checks });
      expect(await replayReplyRules(replyRuleFile({ avoid: "W1\nRequest sent" }), text, digest, verdict)).toBeUndefined();
    } finally { worker.close(); }
  }
}, 30_000);

test("avoid lists reject blank, repeated, hidden, and excessive entries", () => {
  for (const avoid of ["A\n\nB", "a\n \nb", "A\na", "Ａ\na", "A\nａ", "A\nA ", "a\nbad\u202eline", "bad\tline", "a\nb\nc\nd\ne\nf\ng\nh\ni", "a".repeat(241)]) {
    expect(replyRules.safeParse({ avoid }).success, avoid).toBe(false);
  }
  expect(replyRules.parse({ avoid: " old phrase " })).toEqual({ avoid: "old phrase" });
  expect(replyRules.parse({ avoid: " old phrase \r\n new one " })).toEqual({ avoid: "old phrase\nnew one" });
  expect(replyRules.safeParse({ include: "a\nb" }).success).toBe(false);
});

test("a reviewer can reproduce a signed miss from exactly the two separately shared files", async () => {
  const { replyRuleFile, replayReplyRules } = await import("../../src/attest/replyRuleFile.js");
  const checks = replyRules.parse({ requiredTerms: "D42\nbinder", startsWith: "Please check", avoid: "paid" });
  const worker = await reserve(checks);
  try {
    const text = "Invoice D42 lists a binder twice.", run = sample(worker.setup, [text]);
    const { proof } = await worker.finish(manifest(run), [text]);
    run.trial!.check!.proof = proof;
    const verified = verifyRunManifest(manifest(run), artifact.keyid);
    const verdict = verifyReplyCheck(verified, artifact.keyid)!;
    const checksDigest = verified.trial!.check!.setup.checksDigest;
    const rules = replyRuleFile(checks);
    expect(sha256Hex(rules)).toBe(checksDigest);
    expect(Buffer.from(rules).toString()).toBe(jcs(checks));
    const replay = (bytes: Uint8Array, answer = text) => replayReplyRules(bytes, answer, checksDigest, verdict);
    expect(await replay(rules)).toEqual({ status: "did-not-pass", checks, rules: [
      { kind: "avoid", passed: true }, { kind: "requiredTerms", passed: true }, { kind: "startsWith", passed: false }
    ] });
    expect(await replay(rules, text + " ")).toBeUndefined();
    expect(await replay(replyRuleFile({ ...checks, avoid: "reviewed" }))).toBeUndefined();
    for (const bytes of [
      Buffer.from(jcs(checks)! + "\n"),
      Buffer.from(JSON.stringify({ ...checks, goal: "unknown" })),
      Buffer.from(jcs(checks)!.replace("{", '{"avoid":"swapped",')),
      Buffer.from([0xff]), Buffer.alloc(0), Buffer.alloc(65_537)
    ]) {
      expect(await replay(bytes)).toBeUndefined();
      expect(await replayReplyRules(bytes, text, sha256Hex(bytes), verdict)).toBeUndefined();
    }
    const inconsistent = { ...verdict, status: "passed" as const,
      rules: verdict.rules.map(item => ({ ...item, passed: true })) };
    expect(await replayReplyRules(rules, text, checksDigest, inconsistent)).toBeUndefined();
    expect(() => replyRuleFile({ exact: "ABC\u202eDEF" })).toThrow();
  } finally { worker.close(); }
}, 30_000);

test("signed term checks distinguish amounts, words and split text blocks", async () => {
  for (const [text, passed] of [
    ["The BUDGET has 30 left. Gap: １０.", true],
    ["The budget has 30 left from 100.", false],
    ["Budget 30, difference 10.5", false],
    ["Budget 30, difference -10", false],
    ["Budget 30, gap .10", false],
    ["Budget 30, gap 10\u202f000", false],
    ["Budget 30, gap 10’000", false],
    ["Budget 30, gap 10\u066b5", false],
    ["Budget 30, gap 1⁄10", false],
    ["Budget 30, gap 10 000kg", false],
    ["Budget 30, gap 10 00 000INR", false],
    ["Budget 30, gap 10 00 000", false],
    ["Budget 30, gap 10 00 00 000", false],
    ["Budget 30, gap 10\u202f00\u202f00\u202f00\u202f00\u202f000", false],
    ["Budget 30, gap 99 10 22 33 44 555", false],
    ["Budget values (30 10)", true],
    ["Budget 30, gap 10. Next example please.", true],
    ["Budget 30, difference 10,000", false],
    ["Budgeted 30 and 10.", false],
    ["Budget 30, entry ID10", false]
  ] as const) {
    const rules = replyRules.parse({ requiredTerms: "budget\n30\n10" });
    const worker = await reserve(rules);
    try {
      const parts = [text.slice(0, -2), text.slice(-2)];
      const run = sample(worker.setup, parts);
      const { proof, verdict } = await worker.finish(manifest(run), parts);
      expect(verdict.rules, text).toEqual([{ kind: "requiredTerms", passed }]);
      run.trial!.check!.proof = proof;
      expect(verifyReplyCheck(verifyRunManifest(manifest(run), artifact.keyid), artifact.keyid)?.status)
        .toBe(passed ? "passed" : "did-not-pass");
    } finally { worker.close(); }
  }
  for (const requiredTerms of ["", "a b", "a\n\nb", "10.0", "😀", "a\nb\nc\nd\ne\nf\ng\nh\ni", "a".repeat(241)]) {
    expect(replyRules.safeParse({ requiredTerms }).success, requiredTerms).toBe(false);
  }
}, 60_000);

test("first words distinguish a requested draft from a claim about writing it, without certifying its facts", async () => {
  // Condensed from a real offline miss. Repeating the prompt at the start counts as a miss too.
  for (const [text, passed] of [
    ["Fictional invoice D42 lists a binder twice.\nAction: Request drafted for internal verification.", false],
    ["Request drafted. Status: Please check the two identical binder entries on D42.", false],
    ["Please checkout a binder for D42.", false],
    ["Please check2 the binder on D42.", false],
    ["Please check\u0301 the binder on D42.", false],
    ["Please check_list entries for D42 and the binder.", false],
    ["\n  PLEASE CHECK whether the binder was listed twice on D42.", true],
    ["Ｐｌｅａｓｅ check: is the binder entry on D42 a duplicate?", true],
    ["Please check the binder on D42.", true]
  ] as const) {
    const rules = replyRules.parse({ requiredTerms: "D42\nbinder", startsWith: "Please check" });
    const worker = await reserve(rules);
    try {
      const parts = [text.slice(0, 4), text.slice(4)];
      const run = sample(worker.setup, parts);
      const { proof, verdict } = await worker.finish(manifest(run), parts);
      expect(verdict.rules, text).toEqual([{ kind: "requiredTerms", passed: true }, { kind: "startsWith", passed }]);
      run.trial!.check!.proof = proof;
      expect(verifyReplyCheck(verifyRunManifest(manifest(run), artifact.keyid), artifact.keyid)?.status)
        .toBe(passed ? "passed" : "did-not-pass");
    } finally { worker.close(); }
  }
  for (const startsWith of ["", "  ", "bad\nline", "ok\u202eval", "p".repeat(241), 1]) {
    expect(replyRules.safeParse({ startsWith }).success).toBe(false);
  }
});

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
