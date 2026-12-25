import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { expect, test } from "vitest";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { lmStudioStandIn } from "./helpers/lmStudioStandIn.js";
import { publicTaskHttpFixture } from "./helpers/publicTaskHttpFixture.js";

test("only a press sends a failed question to the next usable AI, exactly once", async () => {
  clearAgentMarkersForTest();
  const first = createServer((req, res) => {
    req.resume();
    res.writeHead(401, { "content-type": "application/json" });
    res.end('{"error":{"message":"not accepted"}}');
  });
  first.listen(9931, "127.0.0.1");
  await once(first, "listening");
  try {
    const second = await lmStudioStandIn();
    try {
      const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
      try {
        const here = { provider: "llamacpp", model: "fixture" }, next = { provider: "lmstudio", model: "fixture" };
        const order = [here, { provider: "openai", model: "missing-key" }, next];
        const preferences = (was: typeof order, is: typeof order) =>
          f.request("/api/v1/about-you", { method: "PATCH", body: { order: { was, is } } });
        expect((await preferences([], order)).status).toBe(200);
        const options = async (identity = "owner") => (await f.request("/api/v1/native-tasks/options?agentId=default", { identity })).body.data.start;
        expect([await options(), await options("other")]).toEqual([{ ais: order }, { ais: [] }]);
        const prompt = "Write one letter";
        const made = await f.request("/api/v1/native-tasks", { body: { ...f.input(prompt), ...here } });
        const id = String(made.body.data.taskId), path = f.taskPath(id, "next");
        expect((await f.settle(id)).failure?.code).toBe("KEY_REFUSED");
        expect(await f.request(path)).toMatchObject({ status: 200, body: { data: { ...next, name: "LM Studio", online: false,
          sentence: "It gets your messages and the finished answers of this chat." } } });
        expect((await f.request(path, { identity: "other" })).status).toBe(404);
        await preferences(order, [here]);
        expect((await f.request(path)).body.data).toBeNull();
        await preferences([here], order);
        expect(second.asked).toHaveLength(0);
        const body = { ...next, words: true, replaces: true, upTo: 0, clientRequestId: randomUUID(), expectedRevision: 1 };
        const denied = await f.request(f.taskPath(id, "fork"), { body, headers: { "x-forwarded-for": "127.0.0.1" } });
        expect(denied.status).toBe(403);
        expect((await f.request(f.taskPath(id, "draft"))).status).toBe(409);
        const fork = await f.request(f.taskPath(id, "fork"), { body });
        expect(fork.status).toBe(202);
        const child = String(fork.body.data.taskId);
        expect(second.asked).toHaveLength(0);
        const asked = second.next();
        await f.request(f.taskPath(child, "turn"), { body: { clientRequestId: randomUUID(), expectedRevision: 1, prompt } });
        const request = await asked;
        request.finish("Done");
        expect(JSON.stringify(request.body.messages).split(prompt)).toHaveLength(2);
        await f.settle(child);
        expect((await f.request(f.taskPath(child, "next"))).body.data).toBeNull();
        expect((await f.request(path)).body.data).toBeNull();
      } finally { await f.close(); }
    } finally { second.close(); }
  } finally { first.closeAllConnections(); first.close(); }
}, 240_000);

// In this file, because both tests need the same two addresses on this computer.
test("the next AI answers without a question only when the person ticked it, and the record says so", async () => {
  clearAgentMarkersForTest();
  const down = createServer((req, res) => { req.resume(); res.writeHead(503, { "content-type": "application/json" }).end('{"error":{"message":"down"}}'); });
  down.listen(9931, "127.0.0.1");
  await once(down, "listening");
  const second = await lmStudioStandIn();
  try {
    const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
    try {
      const here = { provider: "llamacpp", model: "fixture" }, next = { provider: "lmstudio", model: "fixture" };
      const asked = async (method: string, path: string, body: object) => expect((await f.request(path, { method, body })).status).toBe(200);
      await asked("PATCH", "/api/v1/about-you", { order: { was: [], is: [here, next] } });
      const made = await f.request("/api/v1/native-tasks", { body: { ...f.input("Write one letter"), ...here } }), id = String(made.body.data.taskId);
      expect((await f.settle(id)).failure?.code).toBe("AI_BUSY");
      const suggested = async () => (await f.request(f.taskPath(id, "next"))).body.data as object;
      const takeOver = (more: object = {}) => f.request(f.taskPath(id, "fork"), { body: { ...next, words: true, replaces: true, takeOver: true, upTo: 0, clientRequestId: randomUUID(), expectedRevision: 1, ...more } });
      expect(await suggested()).toMatchObject(next);
      expect(await suggested()).not.toHaveProperty("takesOver");
      expect(await takeOver()).toMatchObject({ status: 409, body: { code: "NATIVE_FORK_TAKE_OVER", error: "This AI may not take over without a question. Choose it yourself in the chat." } });

      await asked("PATCH", "/api/v1/settings", { values: { "ai.fallback": ["lmstudio"] } });
      expect(await suggested()).toMatchObject({ ...next, takesOver: 1 });
      expect((await takeOver({ upTo: undefined })).body.code).toBe("NATIVE_FORK_TAKE_OVER");
      expect((await takeOver({ provider: "stub", model: undefined })).body.code).toBe("NATIVE_FORK_TAKE_OVER");
      expect(second.asked).toHaveLength(0);

      const child = await takeOver(), tookOver = { provider: "llamacpp", message: 1 };
      expect(child, JSON.stringify(child.body)).toMatchObject({ status: 202, body: { data: { ...next, tookOver } } });
      const childId = String(child.body.data.taskId), request = second.next();
      await f.request(f.taskPath(childId, "turn"), { body: { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Write one letter" } });
      (await request).finish("Done");
      await f.settle(childId);
      // A later copy keeps the note as long as it holds that message.
      const copy = async (upTo: number) => {
        const made = await f.request(f.taskPath(childId, "fork"), { body: { words: true, upTo, clientRequestId: randomUUID(), expectedRevision: 2 } });
        expect(made.status, JSON.stringify(made.body)).toBe(202);
        return made.body.data;
      };
      expect((await copy(1)).tookOver).toEqual(tookOver);
      expect(await copy(0)).not.toHaveProperty("tookOver");
    } finally { await f.close(); }
  } finally { second.close(); down.closeAllConnections(); down.close(); }
}, 240_000);
