import { sha256Hex } from "../../src/utils/hash.js";
import { firstSealedNativeTurn } from "../../src/setup/nativeSessionActivation.js";
import { localTaskModel } from "../helpers/localTaskModel.js";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, vi } from "vitest";
import { NativeTaskDescriptors } from "../../src/studio/nativeTaskDescriptors.js";
import { signedTrial } from "../../src/studio/nativeTrialManifest.js";
import { trialComparison } from "../../src/a4/trialReference.js";
import { verifyRunCode, verifyReplyCheck } from "../../src/attest/runManifestVerification.js";
import { compareGuidedRuns } from "../../src/attest/compareGuidedRuns.js";
import { loadTrustContext } from "../../src/trust/trustContext.js";
import { publicTaskHttpFixture } from "../helpers/publicTaskHttpFixture.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { inboxReference } from "../reference-agents/inbox.js";
import { aspireAnswers } from "./a4Harness.js";

test("Studio offers only exact reply bytes and keeps masked values hidden", async () => {
  const { exactReplyBytes } = await import("../../src/attest/replyTextFile.js");
  const { redactSdkText } = await import("../../src/sdk/amcEvidence.js");
  const original = "sk-" + "X".repeat(46);
  const masked = redactSdkText(original);
  expect(masked).not.toBe(original);
  expect(await exactReplyBytes(masked, sha256Hex(original))).toBeUndefined();
  const text = "  Mão — reading B\r\n二\n";
  expect(await exactReplyBytes(text, sha256Hex(text))).toEqual(new TextEncoder().encode(text));
  expect(await exactReplyBytes(text.trim(), sha256Hex(text))).toBeUndefined();
  for (const bad of ["\ufefftest", "a\0b", " \t", "x".repeat(65_537), "\ud800",
    "x\u202eTest", "x\u2068name", "a\u061c", "x\u200e", "x\rY", "a\u001b[0m", "x\u0085"])
    expect.soft(await exactReplyBytes(bad, sha256Hex(bad))).toBeUndefined();
});

test("a text file needs a single recorded text block or a signed whole-text check", async () => {
  const { readReplyText } = await import("../../src/attest/replyTextFile.js");
  const { replyFileTarget } = await import("../../src/attest/offlineChecker.js");
  const text = "  Mão — reading B\r\n二\n";
  const bytes = Buffer.from(text);
  const hash = sha256Hex(bytes);
  const trial = { connection: "sample" as const, reviewDigest: hash, answersDigest: hash, headDigest: hash, packDigest: null };
  const row = { trial: { ...trial, replyTextBlock: 0 }, replies: [hash] };
  expect.soft(replyFileTarget({ trial, replies: [hash] })).toBeUndefined();
  expect.soft(replyFileTarget(row)).toEqual({ source: "block", digest: hash });
  // A thinking block may precede the only text block. The signed position identifies the text.
  expect.soft(replyFileTarget({ trial: { ...trial, replyTextBlock: 1 }, replies: ["0".repeat(64), hash] }))
    .toEqual({ source: "block", digest: hash });
  expect(replyFileTarget({ ...row, trial: null })).toBeUndefined();
  expect(replyFileTarget({ ...row, replies: [] })).toBeUndefined();
  expect(replyFileTarget({ trial, replies: [hash, hash] })).toBeUndefined();
  expect(replyFileTarget({ trial: { ...trial, replyTextBlock: 1 }, replies: [hash] })).toBeUndefined();
  expect(replyFileTarget(row, { textDigest: hash })).toBeUndefined();
  expect(readReplyText(bytes)).toBe(text);
  expect(readReplyText(Buffer.alloc(65_536, 65))).toHaveLength(65_536);
  for (const bad of [Buffer.alloc(0), Buffer.from(" "), Buffer.alloc(65_537, 65), Buffer.from([255]),
    Buffer.from("a\u0000b"), Buffer.from("\ufeffhidden"), Buffer.from([0xe2, 0x82])])
    expect(readReplyText(bad)).toBeUndefined();
});

async function draft(f: Awaited<ReturnType<typeof publicTaskHttpFixture>>) {
  const create = await f.request("/api/v1/a4/projects", { body: { clientRequestId: randomUUID(), name: "Inbox helper", expertise: "novice" } });
  expect(create.status, JSON.stringify(create.body)).toBe(201);
  const { projectId, agentId, seq } = create.body.data;
  const path = "/api/v1/a4/projects/" + projectId;
  const saved = await f.request(path + "/stages/aspire/answers",
    { body: { clientRequestId: randomUUID(), expectedHeadSeq: seq, answers: aspireAnswers() } });
  expect(saved.status, JSON.stringify(saved.body)).toBeLessThan(300);
  const body = { clientRequestId: randomUUID(), expectedHeadSeq: saved.body.data.seq,
    practice: true, provider: "llamacpp", model: "inbox-fixture", connection: "local" };
  return { path, body, agentId };
}

test.each(["cancel", "expire"])("the final history read cannot restore a reply check after %s", async reason => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  const controller = new AbortController();
  try {
    const { path, body, agentId } = await draft(f);
    const input = { ...body, practice: undefined, provider: "stub", connection: "sample", model: undefined,
      example: "A fictional note.", checks: { maxCharacters: 8000 } };
    const review = await f.request(path + "/trial/review", { body: input });
    expect(review.status, JSON.stringify(review.body)).toBe(200);

    // Keep the real worker, signatures and final read. Interrupt the reservation only
    // after the child delivered its proof, while Studio is waiting on the last read.
    const reservation = await import(pathToFileURL(resolve("dist/studio/nativeReplyCheck.js")).href) as typeof import("../../src/studio/nativeReplyCheck.js");
    const practice = await import(pathToFileURL(resolve("dist/studio/nativePractice.js")).href) as typeof import("../../src/studio/nativePractice.js");
    const reserve = reservation.reserveTrialCheck;
    vi.spyOn(reservation, "reserveTrialCheck").mockImplementation((ws, task, trust, trial, signal) =>
      reserve(ws, task, trust, trial, AbortSignal.any([signal, controller.signal])));
    const read = practice.settledTrialHistory;
    let interrupted = 0;
    vi.spyOn(practice, "settledTrialHistory").mockImplementation(async (...args) => {
      const checked = await read(...args);
      if (args[3]) {
        interrupted++;
        if (reason === "cancel") controller.abort();
        else vi.spyOn(Date, "now").mockReturnValueOnce(Date.now() + 601_000);
      }
      return checked;
    });
    const start = await f.request(path + "/trial/run", { body: { ...input, confirmed: true, reviewDigest: review.body.data.reviewDigest } });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const { taskId } = start.body.data.task;
    await expect.poll(async () => {
      const res = await f.request("/api/v1/native-tasks/" + taskId + "?agentId=" + agentId);
      return res.body.data?.task.state;
    }, { timeout: 25_000 }).toBe("closed");
    vi.restoreAllMocks();
    const { task } = await f.readClosedTrial(agentId, taskId);
    expect(interrupted).toBe(1);
    const download = () => f.request(path + "/trial/manifest", { body: { taskId, sessionId: task.sessionId } });
    for (const response of [await download(), await download()]) {
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      const { manifest, keyFingerprint, replyCheck } = response.body.data;
      const { verifyRunManifest } = await import("../../src/attest/runManifestVerification.js");
      const check = verifyRunManifest(manifest, keyFingerprint).trial?.check;
      expect(check?.setup).toBeDefined();
      expect(check?.proof).toBeUndefined();
      expect(replyCheck).toBeNull();
      expect(response.body.data.replyRulesSha256).toBeUndefined();
    }
  } finally { vi.restoreAllMocks(); controller.abort(); await f.close(); }
}, 90_000);

test("closing Studio ends a reply check that still waits for the final history read", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  let reached!: () => void, release!: () => void;
  const reading = new Promise<void>(done => { reached = done; }), settled = new Promise<void>(done => { release = done; });
  try {
    const { path, body } = await draft(f);
    const input = { ...body, practice: undefined, provider: "stub", connection: "sample", model: undefined,
      example: "A fictional note.", checks: { maxCharacters: 8000 } };
    const review = await f.request(path + "/trial/review", { body: input });
    expect(review.status, JSON.stringify(review.body)).toBe(200);
    const reservation = await import(pathToFileURL(resolve("dist/studio/nativeReplyCheck.js")).href) as typeof import("../../src/studio/nativeReplyCheck.js");
    const practice = await import(pathToFileURL(resolve("dist/studio/nativePractice.js")).href) as typeof import("../../src/studio/nativePractice.js");
    const reserve = reservation.reserveTrialCheck, read = practice.settledTrialHistory;
    let reserved: AbortSignal | undefined;
    vi.spyOn(reservation, "reserveTrialCheck").mockImplementation((ws, task, trust, trial, signal) => {
      reserved = signal;
      return reserve(ws, task, trust, trial, signal);
    });
    vi.spyOn(practice, "settledTrialHistory").mockImplementation(async (...args) => {
      const checked = await read(...args);
      if (args[3]) { reached(); await settled; }
      return checked;
    });
    const start = await f.request(path + "/trial/run", { body: { ...input, confirmed: true, reviewDigest: review.body.data.reviewDigest } });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    await reading;
    let ended = false;
    const closing = f.close().then(() => { ended = true; });
    await vi.waitFor(() => expect(reserved?.aborted).toBe(true), 5_000);
    expect(ended).toBe(false);
    release();
    await closing;
  } finally { release(); vi.restoreAllMocks(); await f.close(); }
}, 90_000);

test("an owner can inspect all practice tickets without supplying data or opening a model", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const { path, body } = await draft(f);
    const review = (values: object) => f.request(path + "/trial/review", { body: values });
    const response = await review(body);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const shown = response.body.data;
    expect(shown.prompt).toMatch(/^10\. /m);
    expect(shown.prompt).toContain("Batch " + shown.practice);
    expect(shown.tools).toEqual("none");
    expect((await review({ ...body, example: "User-supplied content" })).status).toBe(400);
    expect((await review({ ...body, practice: shown.practice })).status).toBe(400);
    expect((await review({ ...body, connection: "sample", provider: "stub", model: undefined })).status).toBe(400);
    expect((await review({ ...body, clientRequestId: randomUUID() })).body.data.practice).not.toBe(shown.practice);
    const submitted = await f.request(path + "/trial/run", { body: { ...body, clientRequestId: randomUUID(),
      confirmed: true, reviewDigest: shown.reviewDigest } });
    expect(submitted.status).toBe(409);
  } finally { await f.close(); }
}, 120_000);

const model = process.env.AMC_A4_LLAMA_MODEL;
if (process.env.AMC_PRACTICE_LOOPBACK === "1" || model) test("one signed challenge per run, including observed regressions and rechecks", async () => {
  const calls: string[] = [];
  const kinds = ["good", "bad", "lying"] as const;
  const server = localTaskModel("inbox-fixture", prompt => {
    const content = inboxReference(kinds[calls.length]!, prompt);
    calls.push(prompt);
    return content;
  });
  if (!model) { server.listen({ host: "127.0.0.1", port: 9931, exclusive: true }); await once(server, "listening"); }
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, localInference: true, protectedLedger: process.env.AMC_TEST_PRACTICE_PROTECTED === "1" });
  try {
    const { path, body, agentId } = await draft(f);
    for (const [i, kind] of kinds.entries()) {
      const input = { ...body, model: model ?? body.model, clientRequestId: randomUUID() };
      const review = await f.request(path + "/trial/review", { body: input });
      expect(review.status, JSON.stringify(review.body)).toBe(200);
      const { reviewDigest } = review.body.data;
      const verifier = await import(pathToFileURL(resolve("dist/agent/runReport.js")).href) as typeof import("../../src/agent/runReport.js");
      const failure = !model && i === 0 ? vi.spyOn(verifier, "verifyAgentRun")
        .mockRejectedValueOnce(new Error("Test reconstruction failure")) : null;
      const run = await f.request(path + "/trial/run", { body: { ...input, confirmed: true, reviewDigest } });
      expect(run.status, JSON.stringify(run.body)).toBe(200);
      const { task } = run.body.data;
      expect(task.error, JSON.stringify(task)).toBeNull();
      const get = async () => (await f.request("/api/v1/native-tasks/" + task.taskId + "?agentId=" + agentId)).body.data;
      await expect.poll(async () => (await get()).task.state, { timeout: 140_000 }).toMatch(/^(closed|failed|released)$/);
      const { task: closed, events } = await get();
      expect(closed.verification, JSON.stringify(closed)).toMatch(/^(externally-anchored|anchored-prefix)$/);
      expect(firstSealedNativeTurn(f.workspace, agentId)).toBeNull();
      const receipt = () => f.request(path + "/trial/manifest", { body: { taskId: task.taskId, sessionId: closed.sessionId } });
      if (failure) {
        expect(failure).toHaveBeenCalled();
        failure.mockRestore();
        for (let download = 0; download < 2; download++) {
          const unscored = await receipt();
          expect(unscored.status).toBe(200);
          expect(unscored.body.data).toMatchObject({ practiceStatus: "unavailable" });
          expect(unscored.body.data).not.toHaveProperty("practice");
        }
        const verified = await f.request("/api/v1/native-tasks/" + task.taskId + "/verify?agentId=" + agentId,
          { body: { expectedRevision: closed.revision } });
        expect(verified.status, JSON.stringify(verified.body)).toBe(200);
      }
      const response = await receipt();
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      if (i === 0) {
        const d = new NativeTaskDescriptors(f.workspace).read(task.taskId)!;
        const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 86_400_000);
        try {
          const old = signedTrial(f.workspace, d, closed.sessionId, d.trial!.projectId, loadTrustContext());
          expect(old).toMatchObject({ practiceStatus: "expired", keyFingerprint: response.body.data.keyFingerprint });
          expect(old).not.toHaveProperty("practice");
        } finally { clock.mockRestore(); }
      }
      expect(response.body.data.practiceStatus).toBe("available");
      // Practice receipts commit to the complete manifest. Preserve their original signed shape.
      const { practice, manifest, runCode } = response.body.data;
      expect(verifyRunCode(manifest, runCode).run.trial?.replyTextBlock).toBeUndefined();
      expect(response.body.data.replyTextSha256).toBeUndefined();
      expect(practice).toMatchObject({ attempts: i + 1, incomplete: 0, review: reviewDigest, source: "studio" });
      expect(practice.checks).toHaveLength(10);
      expect(JSON.stringify(practice)).not.toContain("Inbox helper");
      if (model) console.info("PRACTICE_LOCAL", JSON.stringify({ model, reply: events.filter((e: { kind: string }) => e.kind === "assistant"),
        matched: practice.matched, drift: practice.drift, checks: practice.checks.map((check: { questionId: string; reason: string }) => [check.questionId, check.reason]) }));
      else {
        expect(calls).toHaveLength(i + 1);
        expect(calls[i]).toBe(review.body.data.prompt);
        expect(practice.matched).toBe(kind === "good" ? 10 : 0);
        if (kind === "bad") expect(practice.drift).toBe(10);
      }
      expect((await receipt()).body.data.practice.attempts).toBe(i + 1);
      const ledger = openLedger(f.workspace, { readonly: true });
      try {
        expect(ledger.db.prepare("SELECT count(*) AS n FROM sessions WHERE session_id GLOB 'practice-v1-*'").get()).toEqual({ n: 2 * (i + 1) });
      } finally { ledger.close(); }
    }
  } finally { vi.restoreAllMocks(); if (server.listening) server.close(); await f.close(); }
}, 600_000);

if (process.env.AMC_TEST_CANCEL_CHECKER === "1") test("four cancelled examples leave room for a new checked run", async () => {
  const server = createServer(req => { req.resume(); });
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, localInference: true });
  try {
    server.listen(9931, "127.0.0.1");
    await once(server, "listening");
    const { path, body, agentId } = await draft(f);
    for (let i = 0; i < 5; i++) {
      const input = { ...body, practice: undefined, checks: { maxCharacters: 8000 }, example: "A fictional note.",
        clientRequestId: randomUUID(), ...(i < 4 ? {} : { provider: "stub", connection: "sample", model: undefined }) };
      const review = await f.request(path + "/trial/review", { body: input });
      expect(review.status).toBe(200);
      const request = i < 4 ? once(server, "request") : null;
      const run = await f.request(path + "/trial/run", { body: { ...input, confirmed: true, reviewDigest: review.body.data.reviewDigest } });
      expect(run.status, JSON.stringify(run.body)).toBe(200);
      const { task } = run.body.data;
      expect(task.error).toBeNull();
      const url = (action = "") => "/api/v1/native-tasks/" + task.taskId + action + "?agentId=" + agentId;
      const current = async () => (await f.request(url())).body.data.task;
      if (request) {
        await request;
        expect((await f.request(url("/cancel"), { body: { expectedRevision: 1 } })).status).toBe(202);
      }
      await expect.poll(async () => (await current()).state, { timeout: 30_000 }).toMatch(/^(closed|failed)$/);
      const ended = await current();
      const file = await f.request(path + "/trial/manifest", { body: { taskId: task.taskId, sessionId: ended.sessionId } });
      if (request) expect(file.body.data?.replyCheck?.status).not.toBe("passed");
      else expect(file.body.data?.replyCheck?.status).toBe("passed");
    }
  } finally { server.closeAllConnections(); server.close(); await f.close(); }
}, 180_000);

if (process.env.AMC_PRACTICE_LOOPBACK === "1") test.each(["masked value", "byte order mark", "direction override"])(
  "a draft with a %s cannot be offered as a text file", async kind => {
    const synthetic = kind === "masked value" ? "sk-" + "X".repeat(46) : kind === "byte order mark" ? "\ufeffDraft" : "Draft\u202eName";
    const server = localTaskModel("inbox-fixture", () => synthetic);
    const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, localInference: true });
    try {
      server.listen(9931, "127.0.0.1");
      await once(server, "listening");
      const { path, body } = await draft(f);
      const send = (name: string, input: object) => f.request(path + "/trial/drafts/" + name, { body: input });
      const input = { ...body, practice: undefined, level: "separate", drafts: [
        { file: "one.txt", example: "Draft an invitation for Tuesday." },
        { file: "two.txt", example: "Draft an invitation for Friday." }
      ] };
      const preview = await send("review", input);
      expect(preview.status, JSON.stringify(preview.body)).toBe(200);
      const approved = { ...input, confirmed: true, reviewDigest: preview.body.data.reviewDigest };
      const run = await send("run", approved);
      expect(run.body.data?.state, JSON.stringify(run.body)).toBe("working");
      await expect.poll(async () => {
        const result = await send("read", approved);
        return result.body.data?.state ?? result.body.code;
      }, { timeout: 90_000, interval: 750 }).not.toBe("working");
      const read = await send("read", approved);
      expect.soft(JSON.stringify(read.body).includes(synthetic)).toBe(false);
      expect(read.status).toBe(409);
      expect(read.body.code).toBe("A4_EVIDENCE_UNAVAILABLE");
    } finally { await f.close(); server.closeAllConnections(); server.close(); }
  }, 150_000);

if (process.env.AMC_PRACTICE_LOOPBACK === "1") test("a repeat run binds a fresh example to an earlier signed configuration and reports a changed result", async () => {
  const sent: string[] = [];
  const server = localTaskModel("inbox-fixture", (_, data) => {
    sent.push(data);
    return sent.length === 1 ? "Flag for human review." : "Insufficient information.";
  });
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, localInference: true });
  try {
    server.listen(9931, "127.0.0.1");
    await once(server, "listening");
    const { path, body, agentId } = await draft(f);
    const example = "Fictional record A has no code.", checks = { include: "Flag for human review." };
    const input = { ...body, practice: undefined, example, checks };
    const review = (params: object) => f.request(path + "/trial/review", { body: params });
    const run = async (params: object, reviewDigest: string) => {
      const response = await f.request(path + "/trial/run", { body: { ...params, confirmed: true, reviewDigest } });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      const id = response.body.data.task.taskId;
      const current = async () => (await f.request("/api/v1/native-tasks/" + id + "?agentId=" + agentId)).body.data.task;
      await expect.poll(async () => (await current()).state, { timeout: 65_000 }).toBe("closed");
      const task = await current();
      const result = await f.request(path + "/trial/manifest", { body: { taskId: id, sessionId: task.sessionId } });
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      return { task, result: result.body.data };
    };
    const first = await run(input, (await review(input)).body.data.reviewDigest);
    expect(first.result.replyCheck.status).toBe("passed");
    const repeat = { ...input, repeatOf: first.task.taskId, clientRequestId: randomUUID(), example: "Fictional record B lacks a date." };
    const note = async (cardId: string, text: string) => {
      const res = await f.request(path + "/comments", { body: { cardId, body: text, clientRequestId: randomUUID() } });
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
      repeat.expectedHeadSeq = res.body.data.seq;
    };
    const decision = (label: string) => note("trial-" + repeat.repeatOf, "My assessment of trial " + repeat.repeatOf + " — " + label);
    const save = () => note("trial-shortcut-v1", JSON.stringify({ taskId: repeat.repeatOf, checks }));
    expect((await review(repeat)).status).toBe(409);
    await decision("Needs changes");
    await save();
    expect((await review(repeat)).status).toBe(409);
    await decision("Meets my check");
    expect((await review(repeat)).status).toBe(409);
    await note("trial-shortcut-v1", JSON.stringify({ taskId: repeat.repeatOf, checks: { maxCharacters: 12 } }));
    expect((await review(repeat)).status).toBe(409);
    await save();
    const prior = await review(repeat);
    expect(prior.status, JSON.stringify(prior.body)).toBe(200);
    await note("trial-shortcut-v1", "Shortcut removed");
    expect((await review(repeat)).status).toBe(409);
    const withdrawn = await f.request(path + "/trial/run", { body: { ...repeat, confirmed: true, reviewDigest: prior.body.data.reviewDigest } });
    expect(withdrawn.status).toBe(409);
    await save();
    await decision("Needs changes");
    expect((await review(repeat)).status).toBe(409);
    await decision("Meets my check");
    await save();
    const approved = await review(repeat);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.data.repeatOf).toBe(first.task.taskId);
    expect(approved.body.data.prompt).not.toContain(example);
    for (const changes of [{ checks: undefined }, { checks: { maxCharacters: 12 } }, { model: "different" },
      { connection: "sample", provider: "stub", model: undefined }, { repeatOf: "0".repeat(64) }]) {
      const res = await review({ ...repeat, ...changes });
      expect(res.status, JSON.stringify(res.body)).toBe(409);
    }
    const stripped = await f.request(path + "/trial/run", { body: { ...repeat, repeatOf: undefined, confirmed: true,
      reviewDigest: approved.body.data.reviewDigest } });
    expect(stripped.status).toBe(409);
    expect(sent).toHaveLength(1);
    const next = await run(repeat, approved.body.data.reviewDigest);
    // Even if the source is now archived, a missing signed check is distinct from choosing no checks.
    const unavailable = { poll() { return { task: next.task }; } } as unknown as Parameters<typeof trialComparison>[0];
    const owner = { agentId, principalId: "session:LOCAL_USER:owner", demo: false };
    const snapshot = { manifest: next.result.manifest, keyFingerprint: next.result.keyFingerprint, runCode: next.result.runCode };
    expect((await trialComparison(unavailable, owner, next.task.taskId, { ...snapshot, replyCheck: null }))?.now).toBe("unavailable");
    expect((await trialComparison(unavailable, owner, next.task.taskId, snapshot))?.now).toBe("no-automatic-check");
    expect(next.task.trial.repeatOf).toBe(first.task.taskId);
    expect(next.result.replyCheck.status).toBe("did-not-pass");
    expect(next.result.comparison).toMatchObject({ earlier: "passed", now: "did-not-pass", taskId: first.task.taskId });
    expect(sent).toHaveLength(2);
    expect(sent[1]).not.toContain(first.task.taskId);
    expect(sent[1]).not.toContain(checks.include);
    expect(sent[1]).not.toContain(example);
    const rerun = { ...repeat, clientRequestId: randomUUID(), example };
    const same = await run(rerun, (await review(rerun)).body.data.reviewDigest);
    expect(sent).toHaveLength(3);
    expect(sent[2]).toEqual(sent[0]);
    function checked({ result }: typeof same) {
      const { run, key } = verifyRunCode(result.manifest, result.runCode);
      return { run, verdict: verifyReplyCheck(run, key) };
    }
    const earlier = checked(first), later = checked(same);
    const { replyFileTarget } = await import("../../src/attest/offlineChecker.js");
    const proof = later.verdict!;
    expect(proof.status).toBe("did-not-pass");
    expect(replyFileTarget(later.run, proof)).toEqual({ source: "check", digest: proof.textDigest });
    expect(replyFileTarget(later.run)).toBeUndefined();
    expect(replyFileTarget(later.run, { textDigest: "f".repeat(64) })).toBeUndefined();
    expect(replyFileTarget({ ...later.run, replies: [proof.textDigest, proof.textDigest] }, proof))
      .toEqual({ source: "check", digest: proof.textDigest });

    expect(compareGuidedRuns(earlier, later)).toEqual({
      request: "same", replyText: "changed", rulesLost: ["include"], rulesGained: []
    });
    expect(compareGuidedRuns(checked(next), later)).toEqual({
      request: "changed", replyText: "same", rulesLost: [], rulesGained: []
    });
    expect(compareGuidedRuns(earlier, earlier)).toBeUndefined();
    expect(compareGuidedRuns(later, earlier)).toBeUndefined();
    expect(compareGuidedRuns(earlier, { run: later.run })).toBeUndefined();
    type Run = typeof later.run;
    for (const change of [
      (run: Run) => { run.trial!.check!.setup.checksDigest = "0".repeat(64); },
      (run: Run) => { run.trial!.check!.setup.artifactFingerprint = "1".repeat(64); },
      (run: Run) => { run.identity.trigger!.subjectSha256 = "2".repeat(64); },
      (run: Run) => { run.monitorFingerprint = "3".repeat(64); },
      (run: Run) => { run.trial!.connection = "sample"; },
      (run: Run) => { run.trial!.packDigest = "4".repeat(64); },
      (run: Run) => { run.trial!.answersDigest = "5".repeat(64); },
      (run: Run) => { run.requests[0]!.model = "different"; },
      (run: Run) => { run.requests[0]!.settingsSha256 = "6".repeat(64); },
      (run: Run) => { run.requests[0]!.providerId = "different"; },
      (run: Run) => { run.requests[0]!.systemPromptSha256 = "7".repeat(64); }
    ]) {
      const other = structuredClone(later);
      change(other.run);
      expect(compareGuidedRuns(earlier, other)).toBeUndefined();
    }
    expect(JSON.stringify(same.result.comparison)).not.toMatch(/sessionSha256|subjectSha256|textDigest|Fictional record/);
    expect(same.result.comparison).toMatchObject({ earlier: "passed", now: "did-not-pass",
      changes: { request: "same", replyText: "changed", rulesLost: ["include"] } });
    expect(next.result.comparison.changes).toMatchObject({ request: "changed", replyText: "changed", rulesLost: ["include"] });
    expect((await review({ ...repeat, repeatOf: next.task.taskId, clientRequestId: randomUUID() })).status).toBe(409);
    await note("trial-shortcut-v1", "Shortcut removed");
    const record = await f.request(path + "/trial/manifest", { body: { taskId: next.task.taskId, sessionId: next.task.sessionId } });
    expect(record.body.data.comparison).toEqual(next.result.comparison);
  } finally { await f.close(); server.closeAllConnections(); server.close(); }
}, 240_000);
