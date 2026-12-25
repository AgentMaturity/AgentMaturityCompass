import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { publicTaskHttpFixture, type PublicTaskFixture } from "./helpers/publicTaskHttpFixture.js";

let f: PublicTaskFixture;
beforeAll(async () => { clearAgentMarkersForTest(); f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true }); }, 420_000);
afterAll(async () => { await f?.close(); }, 60_000);

test("only the person who asked can read a finished draft, without a save or another turn", async () => {
  const prompt = "Write letters\nCost $5. <b>Today</b>\n\nAttached UTF-8 text (reference data included in this prompt, not separate uploaded objects):\nwords";
  const started = await f.request("/api/v1/native-tasks", { body: f.input(prompt) });
  const id = String(started.body.data.taskId), path = f.taskPath(id, "draft");
  await f.settle(id);
  const before = await f.poll(id);
  const answer = before.events.find(e => e.kind === "assistant")!.text;
  const result = await f.request(path);
  expect(result.status).toBe(200);
  expect(result.body.data).toMatchObject({ revision: 1, firstQuestion: prompt, lastAnswer: answer,
    answerSha256: createHash("sha256").update(answer).digest("hex"), folder: null, skills: [] });
  expect((await f.request(path, { identity: "other" })).status).toBe(404);
  expect((await f.request(path, { headers: { forwarded: "for=127.0.0.1" } })).status).toBe(403);
  expect((await f.poll(id)).events).toEqual(before.events);
}, 120_000);

test("a skill is a note about the version used, never a replacement for the person's command", async () => {
  const password = f.identities.owner!.password;
  const saved = await f.request("/api/v1/skills", { body: { name: "letters", about: "Weekly letters", text: "Write a letter.", password } });
  expect(saved.status).toBe(201);
  const digest = String(saved.body.data.digest);
  const prompt = "/letters for Tuesday";
  const started = await f.request("/api/v1/native-tasks", { body: f.input(prompt) });
  const id = String(started.body.data.taskId), path = f.taskPath(id, "draft");
  await f.settle(id);
  expect((await f.request(path)).body.data).toMatchObject({ firstQuestion: prompt, skills: [{ name: "letters", digest }] });
  expect((await f.request("/api/v1/skills/letters/decision", { body: { password, digest, decision: "remove" } })).status).toBe(200);
  expect((await f.request(path)).body.data.skills).toEqual([{ name: "letters", digest, review: true }]);
}, 120_000);
