import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { publicTaskHttpFixture } from "../helpers/publicTaskHttpFixture.js";
import { loadSessionEventHistory } from "../../src/session/sessionEventHistory.js";
import { readEventPayload } from "../../src/session/eventPayload.js";
import { foldSurfaceEntries } from "../../src/session/surfaceProjection.js";
import { aspireAnswers } from "./a4Harness.js";

test("real Studio admits a new A4 draft through its own owner session and verifies a tool-free sample without a second dispatch", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const create = await f.request("/api/v1/a4/projects", { body: { clientRequestId: randomUUID(), name: "Invoice desk", expertise: "novice" } });
    expect(create.status, JSON.stringify(create.body)).toBe(201);
    const { projectId, agentId } = create.body.data;
    const path = "/api/v1/a4/projects/" + projectId;
    const save = await f.request(path + "/stages/aspire/answers",
      { body: { clientRequestId: randomUUID(), expectedHeadSeq: create.body.data.seq, answers: aspireAnswers() } });
    expect(save.status, JSON.stringify(save.body)).toBe(201);
    const body = { expectedHeadSeq: save.body.data.seq, clientRequestId: randomUUID(), provider: "stub",
      connection: "sample", example: "A fictional invoice is missing a date." };
    for (const headers of [{ "x-amc-native-csrf": undefined }, { "x-forwarded-for": "127.0.0.1" }]) {
      expect((await f.request(path + "/trial/review", { body, headers })).status).toBe(403);
    }
    const review = await f.request(path + "/trial/review", { body });
    expect(review.status, JSON.stringify(review.body)).toBe(200);
    const run = () => f.request(path + "/trial/run", { body: { ...body, confirmed: true, reviewDigest: review.body.data.reviewDigest } });
    const start = await run();
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const task = start.body.data.task;
    expect(task.error, JSON.stringify(task)).toBeNull();
    expect(task).toMatchObject({ agentId, tools: "none", maxSteps: 1, trial: { projectId, reviewDigest: review.body.data.reviewDigest } });
    expect((await run()).body.data.task.taskId).toBe(task.taskId);
    const taskPath = "/api/v1/native-tasks/" + task.taskId;
    const query = "?agentId=" + agentId;
    const poll = () => f.request(taskPath + query);
    await expect.poll(async () => (await poll()).body.data?.task.state, { timeout: 25_000 }).toBe("closed");
    const closed = await f.request(taskPath + "/verify" + query, { body: { expectedRevision: 1 } });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(closed.body.data.verification, JSON.stringify(closed.body.data)).toMatch(/^(externally-anchored|anchored-prefix)$/);
    const { task: current, events } = (await poll()).body.data;
    expect(current.state).toBe("closed");
    const history = loadSessionEventHistory({ workspace: f.workspace, sessionId: current.sessionId, agentId, requireSealed: true });
    const submitted = foldSurfaceEntries(history.events).filter(entry => entry.role === "system" || entry.role === "user")
      .map(entry => {
        const payload = readEventPayload(f.workspace, history.events.find(row => row.id === entry.sourceEventId)!);
        return [entry.role, payload.status === "ok" ? payload.bytes.toString("utf8") : null];
      });
    expect(submitted).toEqual([["system", review.body.data.systemPrompt], ["user", review.body.data.prompt]]);
    expect(events.some((event: { kind: string }) => event.kind === "assistant")).toBe(true);
    expect(events.some((event: { kind: string }) => event.kind === "tool")).toBe(false);
    expect((await f.request("/api/v1/native-tasks" + query)).body.data.tasks).toHaveLength(1);
    expect((await f.request(path)).body.data.headSeq).toBe(save.body.data.seq);
  } finally { await f.close(); }
}, 90_000);

test("leaving Studio closes a pending ChatGPT browser sign-in", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const start = await f.request("/api/v1/a4/connections/chatgpt", { body: { action: "begin" } });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const auth = new URL(start.body.data.authorizeUrl);
    const redirect = new URL(auth.searchParams.get("redirect_uri")!);
    redirect.search = new URLSearchParams({ state: auth.searchParams.get("state")!, error: "access_denied" }).toString();
    expect((await f.request("/auth/logout", { body: {} })).status).toBe(200);
    await expect(fetch(redirect, { signal: AbortSignal.timeout(2000) })).rejects.toThrow();
  } finally { await f.close(); }
}, 60_000);
