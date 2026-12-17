import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { runCheckCode, verifyRunFile } from "../../src/attest/runManifestVerification.js";
import { replyEvidenceBytes } from "../../src/attest/replyEvidence.js";
import { replyRuleFile } from "../../src/attest/replyRuleFile.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { artifact, manifest, reserve, sample } from "../helpers/replyCheckFixture.js";

const old = JSON.parse(readFileSync(new URL("../fixtures/legacy-reply-single-phrase.json", import.meta.url), "utf8"));
const code = runCheckCode(old.key, old.record.envelope.payload);
const serialize = (value: unknown) => Buffer.from(JSON.stringify(value));
const legacy = { manifest: old.record, replyTextSha256: sha256Hex(old.reply), replyRulesSha256: sha256Hex(old.words) };

test("one private desktop file replays the original signed checks and the summary still works alone", async () => {
  const bytes = await replyEvidenceBytes(legacy, old.reply, JSON.parse(old.words));
  const file = JSON.parse(Buffer.from(bytes).toString("utf8"));
  expect(file).toEqual({ kind: "amc.reply-evidence/v1", manifest: old.record, reply: old.reply, textChecks: old.words });
  expect(Buffer.from(bytes).toString("utf8")).not.toContain(code);
  const verified = await verifyRunFile(bytes, code);
  expect(verified.replyEvidence).toEqual({ matched: true, replayed: 1 });
  expect(verified.checked?.status).toBe("passed");
  expect((await verifyRunFile(serialize(old.record), code)).replyEvidence).toBeUndefined();
});

test("checking the full file requires both attachments, their original bytes and the separate code", async () => {
  const file = { kind: "amc.reply-evidence/v1", manifest: old.record, reply: old.reply, textChecks: old.words };
  for (const changes of [
    { reply: old.reply + " " }, { reply: undefined }, { reply: "\u202e" + old.reply }, { reply: "\ud800" },
    { textChecks: undefined }, { textChecks: old.words + "\n" }, { textChecks: '{"avoid":"other"}' },
    { textChecks: JSON.parse(old.words) }, { textChecks: "\ufeff" + old.words }, { matched: true }, { code },
    { kind: "amc.practice-evidence/v1" }, { manifest: file }
  ]) await expect(verifyRunFile(serialize({ ...file, ...changes }), code)).rejects.toThrow();
  await expect(verifyRunFile(serialize(file), runCheckCode(old.key, "other"))).rejects.toThrow();
  const duplicate = JSON.stringify(file).replace("{", '{"reply":"extra",');
  await expect(verifyRunFile(Buffer.from(duplicate), code)).rejects.toThrow();
  const changed = structuredClone(file);
  changed.manifest.envelope.signatures[0].sig = "AA==";
  await expect(verifyRunFile(serialize(changed), code)).rejects.toThrow();
});

test("desktop save refuses masked replies, missing rules and a different review", async () => {
  const rules = JSON.parse(old.words);
  for (const value of ["", "[hidden]", undefined, old.reply + " ", "x".repeat(65_537)])
    await expect(replyEvidenceBytes(legacy, value, rules)).rejects.toThrow();
  for (const other of [undefined, { avoid: "changed" }])
    await expect(replyEvidenceBytes(legacy, old.reply, other)).rejects.toThrow();
  await expect(replyEvidenceBytes({ ...legacy, replyRulesSha256: undefined }, old.reply, rules)).rejects.toThrow();
});

test("a signed miss stays a miss and only a recorded whole reply can be saved without checks", async () => {
  const rules = { include: "Delivered" }, text = "Draft for human review\r\nNo date yet.";
  const worker = await reserve(rules);
  try {
    const run = sample(worker.setup, [text]);
    run.trial!.check!.proof = (await worker.finish(manifest(run), [text])).proof;
    const record = { manifest: manifest(run), replyTextSha256: sha256Hex(text), replyRulesSha256: sha256Hex(replyRuleFile(rules)) };
    const saved = await replyEvidenceBytes(record, text, rules);
    const result = await verifyRunFile(saved, runCheckCode(artifact.keyid, record.manifest.envelope.payload));
    expect(result.checked?.status).toBe("did-not-pass");
    expect(result.replyEvidence).toEqual({ matched: true, replayed: 1 });
    const trial = { ...run.trial!, check: undefined };
    const plain = manifest({ ...run, trial: { ...trial, replyTextBlock: 0 } });
    const bytes = await replyEvidenceBytes({ manifest: plain, replyTextSha256: sha256Hex(text) }, text);
    const pin = runCheckCode(artifact.keyid, plain.envelope.payload);
    expect((await verifyRunFile(bytes, pin)).replyEvidence).toEqual({ matched: true, replayed: 0 });
    const file = JSON.parse(Buffer.from(bytes).toString("utf8"));
    await expect(verifyRunFile(serialize({ ...file, textChecks: old.words }), pin)).rejects.toThrow();
    await expect(verifyRunFile(serialize({ ...file, reply: text.trim() + "!" }), pin)).rejects.toThrow();
    const unknown = manifest({ ...run, trial });
    await expect(verifyRunFile(serialize({ ...file, manifest: unknown }),
      runCheckCode(artifact.keyid, unknown.envelope.payload))).rejects.toThrow();
  } finally { worker.close(); }
});

test("Mac and Windows offer private files separately from the summary on complete visible results", async () => {
  const { vi } = await import("vitest");
  const { draftFor, general, result } = await import("../../src/console/assets/a4TrialView.js");
  const { pairResult } = await import("../../src/console/assets/a4Drafts.js");
  const draft = draftFor(general);
  const project = { projectId: "draft", agentId: "demo", stage: "aspire", name: "Workshop", aspireAnswersDigest: "123" };
  const task = { provider: "codex", model: "codex-default", taskId: "one", sessionId: "two", tools: "none", maxSteps: 1,
    agentId: project.agentId, revision: 1, history: { status: "authenticated" }, state: "closed", turnEndReason: "complete",
    verification: "externally-anchored", trial: { projectId: project.projectId, packDigest: null, answersDigest: project.aspireAnswersDigest } };
  const events = [{ kind: "user", text: "Job" }, { kind: "assistant", text: "Draft" }];
  const details = { latest: project, pack: general, draft };
  const pair = () => pairResult({ children: [1, 2].map(i => ({ text: "Draft", file: i + ".txt", replySha256: "a".repeat(64) })),
    state: "separate", parentTaskId: "b".repeat(64) }, { provider: "codex", drafts: [{ example: "A" }, { example: "B" }] }, null, general, draft);
  const single = () => result(project, task, events, details);
  for (const userAgent of ["AMCStudio/1", "AMCStudio/1 AMCWindows/1"]) {
    vi.stubGlobal("navigator", { userAgent });
    try {
      expect(single()).toContain('data-trial="reply-evidence"');
      expect(single()).toContain("Save evidence");
      expect(single()).toContain("private");
      expect(result(project, task, events, { ...details, incomplete: true })).not.toContain('data-trial="reply-evidence"');
      expect(result(project, { ...task, trial: { ...task.trial, checksDigest: "signed" } }, events, details))
        .not.toContain('data-trial="reply-evidence"');
      for (const i of [0,1]) {
        expect(pair()).toContain('data-trial="pair-private-' + i + '"');
        expect(pair()).toContain('data-trial="draft-code-' + i + '"');
        expect(pair()).toContain('data-trial="pair-proof-' + i + '"');
      }
      expect(pair()).toContain("desktop-check.html");
    } finally { vi.unstubAllGlobals(); }
  }
  expect(single()).not.toContain('data-trial="reply-evidence"');
  expect(pair()).not.toContain("pair-private-");
});
