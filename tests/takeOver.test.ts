import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { expect, test } from "vitest";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { lmStudioStandIn } from "./helpers/lmStudioStandIn.js";
import { publicTaskHttpFixture } from "./helpers/publicTaskHttpFixture.js";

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
