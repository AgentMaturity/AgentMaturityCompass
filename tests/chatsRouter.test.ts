/** /api/v1/chats/marks through Studio's entrance: whose marks it changes, and whom it refuses. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { setApiLogSink } from "../src/api/requestContext.js";
import { chatsEntrance, someone, type ChatsEntrance } from "./helpers/chatsEntrance.js";
import { at, ownHome, PERSON, SOMEBODY } from "./settings/home.js";

ownHome();
const A = "a".repeat(64), away = { chats: { [A]: { away: 2 } } };
let studio: ChatsEntrance;
beforeEach(async () => { setApiLogSink(() => {}); studio = await chatsEntrance(at.project, someone(PERSON)); });
afterEach(async () => { setApiLogSink(null); await studio.close(); });

test("a person puts a chat away and brings it back, and a colleague's list stays as it is", async () => {
  expect((await studio.send("GET", "/marks?agentId=default")).data).toEqual({ marks: {}, problem: null, closed: 0 });
  expect(await studio.send("POST", "/marks", away)).toMatchObject({ status: 200, data: { marks: { [A]: { away: 2 } } } });
  studio.who = someone(SOMEBODY, "OPERATOR");
  expect((await studio.send("GET", "/marks")).data.marks).toEqual({});
  expect(await studio.send("POST", "/marks", { chats: { [A]: { pinned: true } } })).toMatchObject({ status: 200, data: { marks: { [A]: { pinned: true } } } });
  expect(await studio.send("POST", "/marks", { chats: { [A]: { pinned: false } } })).toMatchObject({ status: 400 });
  await studio.send("POST", "/marks", { chats: { [A]: { pinned: null } } });
  studio.who = someone(PERSON);
  expect((await studio.send("GET", "/marks")).data.marks).toEqual({ [A]: { away: 2 } });
});

test("nobody else gets in: no sign-in, a reader, the demo, an agent, another computer, another page", async () => {
  const page = studio.page;
  for (const [who, status] of [[null, 401], [someone(PERSON, "VIEWER"), 403], [someone("local-demo", "OPERATOR"), 403], [{ ...someone(PERSON), agentId: "default" }, 403],
    [{ ...someone(PERSON), isAdmin: true }, 403]] as const) {
    studio.who = who;
    expect((await studio.send("GET", "/marks")).status).toBe(status);
    expect((await studio.send("POST", "/marks", away)).status).toBe(status);
  }
  studio.who = someone(PERSON);
  expect(await studio.send("GET", "/marks", undefined, { ...page, "x-forwarded-for": "10.0.0.7" })).toMatchObject({ status: 403, code: "CHAT_PRIVATE", error: "Sign in on this computer to use this chat." });
  for (const headers of [{}, { origin: studio.origin }, { ...page, origin: "http://evil.example" }] as Record<string, string>[])
    expect((await studio.send("POST", "/marks", away, headers)).status).toBe(403);
  vi.stubEnv("CLAUDECODE", "1");
  expect((await studio.send("POST", "/marks", away)).status).toBe(403);
  expect(existsSync(join(at.home, "state", "chats"))).toBe(false);
});

test("a body that is not a change changes nothing", async () => {
  const many = Object.fromEntries(Array.from({ length: 201 }, (_, index) => [String(index).padStart(64, "0"), { away: 1 }]));
  for (const body of [{}, { chats: {} }, { chats: many }, { chats: { "../x": { away: 1 } } }, { chats: { [A]: { away: -1 } } }, { chats: { [A]: { away: 1, words: "x" } } }, { ...away, person: SOMEBODY }])
    expect((await studio.send("POST", "/marks", body)).status, JSON.stringify(body).slice(0, 80)).toBe(400);
  expect((await studio.send("POST", "/marks?agentId=default", away)).status).toBe(400);
  expect((await studio.send("GET", "/elsewhere")).status).toBe(404);
  expect((await studio.send("GET", "/marks")).data.marks).toEqual({});
});

test("imported chats stay private and deletion needs a confirmation", async () => {
  const chat = { program: "codex", title: "Trip", folder: "Maps", source: "one", at: 100, cut: false, turns: [{ who: "you", text: "Where is Lima?" }] };
  expect(await studio.send("POST", "/brought", { chats: [chat] })).toMatchObject({ status: 200, data: { brought: 1 } });
  const listed = await studio.send("GET", "/brought");
  const [{ id }] = listed.data.chats;
  expect((await studio.send("GET", "/brought/" + id)).data.turns).toEqual(chat.turns);
  expect((await studio.send("POST", "/brought/search", { words: "Lima" })).data.hits).toMatchObject([{ id }]);
  studio.who = someone(SOMEBODY);
  expect((await studio.send("GET", "/brought")).data.chats).toEqual([]);
  studio.who = someone(PERSON);
  expect((await studio.send("POST", "/brought/delete", { chats: [id] })).status).toBe(400);
  expect((await studio.send("POST", "/brought/delete", { chats: [id], confirmed: true })).data.deleted).toBe(1);
});
