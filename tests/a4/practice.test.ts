import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { expect, test } from "vitest";
import { publicTaskHttpFixture } from "../helpers/publicTaskHttpFixture.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { inboxReference } from "../reference-agents/inbox.js";
import { aspireAnswers } from "./a4Harness.js";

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
  const server = createServer(async (req, res) => {
    let data = "";
    for await (const part of req) data += part;
    const input = JSON.parse(data);
    const prompt = input.messages.at(-1).content;
    const content = inboxReference(kinds[calls.length]!, prompt);
    calls.push(prompt);
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const frame of [
      { choices: [{ index: 0, delta: { role: "assistant", content } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 100, completion_tokens: 15, total_tokens: 115 } }
    ]) res.write("data: " + JSON.stringify(frame) + "\n\n");
    res.end("data: [DONE]\n\n");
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
      const run = await f.request(path + "/trial/run", { body: { ...input, confirmed: true, reviewDigest } });
      expect(run.status, JSON.stringify(run.body)).toBe(200);
      const { task } = run.body.data;
      expect(task.error, JSON.stringify(task)).toBeNull();
      const get = async () => (await f.request("/api/v1/native-tasks/" + task.taskId + "?agentId=" + agentId)).body.data;
      await expect.poll(async () => (await get()).task.state, { timeout: 140_000 }).toMatch(/^(closed|failed|released)$/);
      const { task: closed, events } = await get();
      expect(closed.verification, JSON.stringify(closed)).toMatch(/^(externally-anchored|anchored-prefix)$/);
      const receipt = () => f.request(path + "/trial/manifest", { body: { taskId: task.taskId, sessionId: closed.sessionId } });
      const response = await receipt();
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      const { practice } = response.body.data;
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
  } finally { if (server.listening) server.close(); await f.close(); }
}, 600_000);
