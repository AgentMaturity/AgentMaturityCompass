import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { publicTaskHttpFixture, type PublicTaskFixture } from "../helpers/publicTaskHttpFixture.js";

let f: PublicTaskFixture, id: string;
beforeAll(async () => {
  clearAgentMarkersForTest();
  f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  const start = await f.request("/api/v1/native-tasks", { body: f.input("Write a short summary") });
  expect(start.status).toBe(202);
  id = start.body.data.taskId;
  await f.settle(id);
}, 240_000);
afterAll(async () => { await f?.close(); }, 60_000);

test("the chat and command controls require the current person and a request from this page", async () => {
  const list = f.taskPath(id, "background"), stop = f.taskPath(id, "background/stop"), fork = f.taskPath(id, "fork");
  const command = { command: "finished" }, copy = { clientRequestId: randomUUID(), expectedRevision: 1, words: true };
  expect(await f.request(list)).toMatchObject({ status: 200, body: { data: { commands: [] } } });
  for (const [identity, denied] of [["nobody", 401], ["viewer", 403], ["other", 404]] as const) {
    expect((await f.request(list, { identity })).status).toBe(denied);
    expect((await f.request(stop, { identity, body: command })).status).toBe(denied);
    expect((await f.request(fork, { identity, body: copy })).status).toBe(denied);
  }
  for (const [path, body] of [[stop, command], [fork, copy], ["/api/v1/folders/start", { id: "0".repeat(16), password: "wrong" }]] as const) {
    const owner = f.identities.owner!;
    const denied = await fetch(f.base + path, { method: "POST", headers: {
      origin: "http://elsewhere.invalid", cookie: owner.cookie, "content-type": "application/json",
      "x-amc-native-csrf": owner.csrf, "x-amc-native-intent": "task-workspace-v1"
    }, body: JSON.stringify(body), signal: AbortSignal.timeout(40_000) });
    expect(denied.status).toBe(403);
    expect(await denied.text()).toBe("CORS origin denied");
    for (const headers of [{ origin: undefined }, { "x-amc-native-csrf": undefined }, { "x-amc-native-intent": undefined }])
      expect((await f.request(path, { body, headers })).status, path).toBe(403);
  }
  for (const body of [{}, { command: "" }, { command: "a".repeat(257) }, { ...command, extra: 1 }])
    expect((await f.request(stop, { body })).status).toBe(400);
  expect((await f.request(list + "&agentId=default")).status).toBe(400);
  expect((await f.request(stop, { body: command })).status).toBe(409);
  expect((await f.request(fork, { body: { ...copy, expectedRevision: 2 } })).status).toBe(409);
  expect((await f.request(fork, { body: { ...copy, upTo: 2 } })).status).toBe(400);
}, 120_000);

test("a page reads nine cards and the folder start accepts only an owner's listed choice", async () => {
  const cards = "/api/v1/surfaces", start = "/api/v1/folders/start", body = { id: "0".repeat(16), password: "wrong" };
  expect((await f.request(cards, { identity: "nobody" })).status).toBe(401);
  expect((await f.request(cards, { identity: "viewer" })).body.data.cards).toHaveLength(9);
  expect((await f.request(cards + "/fleet?view=counts")).body.data.card.facts[1].value).toMatch(/^\d+$/);
  expect((await f.request(start, { identity: "nobody", body })).status).toBe(401);
  expect((await f.request(start, { identity: "viewer", body })).status).toBe(403);
  expect((await f.request(start, { body: { ...body, password: "" } })).status).toBe(400);
  expect((await f.request(start, { body: { ...body, path: f.workspace } })).status).toBe(400);
  expect((await f.request(start, { body })).status).toBe(409);
}, 120_000);
