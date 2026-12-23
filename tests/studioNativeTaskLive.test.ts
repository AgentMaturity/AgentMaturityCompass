import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, get, type IncomingMessage, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { LiveEvent } from "../src/studio/nativeTaskLive.js";
import { publicTaskHttpFixture, type PublicTaskFixture } from "./helpers/publicTaskHttpFixture.js";

/**
 * Live words from end to end: the built Studio, a real sign-in, the chat's own process with its signed record, and a
 * model server on this machine that writes only when the test says so.
 */
const PORT = 1234; // the fixed address of the local provider "lmstudio"
const asked: ServerResponse[] = [];
const model = createServer((req, res) => {
  req.resume().on("end", () => { res.writeHead(200, { "content-type": "text/event-stream" }); asked.push(res); });
});
const frame = (res: ServerResponse, value: unknown): void => { res.write(`data: ${JSON.stringify({ model: "fixture", ...value as object })}\n\n`); };
const write = (res: ServerResponse, content: string): void => { frame(res, { choices: [{ index: 0, delta: { content } }] }); };
const finish = (res: ServerResponse): void => {
  frame(res, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
  frame(res, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
  res.end("data: [DONE]\n\n");
};
/** The chat's next request to the model. */
const request = async (): Promise<ServerResponse> => {
  const before = asked.length;
  return vi.waitFor(() => { expect(asked.length).toBeGreaterThan(before); return asked[before]!; }, { timeout: 60_000, interval: 20 });
};

let f: PublicTaskFixture;
beforeAll(async () => {
  model.listen({ host: "127.0.0.1", port: PORT, exclusive: true });
  await once(model, "listening");
  f = await publicTaskHttpFixture();
}, 120_000);
afterAll(async () => { try { await f?.close(); } finally { model.closeAllConnections(); model.close(); } }, 60_000);

async function page(id: string, identity = "owner") {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get(f.base + f.taskPath(id, "live"), { headers: { cookie: f.identities[identity]!.cookie } }, resolve).on("error", reject);
  });
  let body = "", ended = false;
  response.setEncoding("utf8").on("data", (chunk: string) => { body += chunk; }).on("close", () => { ended = true; }).on("error", () => {});
  const events = (): LiveEvent[] => [...body.matchAll(/^event: (\w+)\ndata: (.*)$/gm)].map(([, event, data]) => ({ event, data: JSON.parse(data!) }) as LiveEvent);
  /** What the page shows: `again` empties it, a piece from 0 replaces it. */
  const shown = (turn: number): string => events().reduce((text, item) => item.event === "idle" || item.data.turn !== turn ? text
    : item.event === "again" ? "" : item.event === "words" ? text.slice(0, item.data.from) + item.data.text : text, "");
  const until = (check: () => void) => vi.waitFor(check, { timeout: 60_000, interval: 10 });
  return { status: response.statusCode, body: () => body, events, shown, ended: () => ended,
    shows: (turn: number, text: string) => until(() => { expect(shown(turn)).toBe(text); }),
    says: (event: LiveEvent) => until(() => { expect(events().at(-1)).toEqual(event); }) };
}
async function chat(prompt: string) {
  const next = request(), { status, body } = await f.request("/api/v1/native-tasks", { body: { ...f.input(prompt), provider: "lmstudio", model: "fixture" } });
  expect(status, JSON.stringify(body)).toBe(202);
  return { id: body.data.taskId as string, res: await next };
}
const answers = async (id: string): Promise<string[]> => (await f.poll(id)).events.filter(event => event.kind === "assistant").map(event => event.text ?? "");

describe("live words of a chat in Studio", () => {
  test("appear while the model still writes, reach a page that comes later, and are what the record holds", async () => {
    const { id, res } = await chat("Say two words."), first = await page(id);
    expect(first.status).toBe(200);
    await first.says({ event: "words", data: { turn: 1, from: 0, text: "" } });
    write(res, "Two ");
    await first.shows(1, "Two "); // The model has sent nothing else and waits.
    const second = await page(id);
    await second.shows(1, "Two ");
    write(res, "words."); finish(res);
    await first.says({ event: "end", data: { turn: 1, matches: true } });
    await second.says({ event: "end", data: { turn: 1, matches: true } });
    expect([first.shown(1), second.shown(1)]).toEqual(["Two words.", "Two words."]);
    // `end` comes after the outcome is recorded: one read of the chat is enough.
    const { task } = await f.poll(id);
    expect(task).toMatchObject({ state: "idle", revision: 1 });
    expect(await answers(id)).toEqual(["Two words."]);

    // The same stream goes on with the next message. The model breaks off, and AMC asks it again.
    const broken = request();
    expect((await f.request(f.taskPath(id, "turn"), { body: { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Say more." } })).status).toBe(202);
    const cut = await broken, repeat = request();
    write(cut, "Mor");
    await first.shows(2, "Mor");
    cut.destroy();
    const again = await repeat;
    write(again, "More words."); finish(again);
    await first.says({ event: "end", data: { turn: 2, matches: true } });
    expect(first.events().filter(item => item.event !== "idle" && item.data.turn === 2)).toEqual([
      { event: "words", data: { turn: 2, from: 0, text: "Mor" } }, { event: "again", data: { turn: 2 } },
      { event: "words", data: { turn: 2, from: 0, text: "More words." } }, { event: "end", data: { turn: 2, matches: true } }]);
    expect(await answers(id)).toEqual(["Two words.", "More words."]);
  }, 180_000);

  test("end for a person who signs out in the middle of an answer, and are closed to everybody else", async () => {
    const { id, res } = await chat("Say something long."), open = await page(id);
    for (const identity of ["other", "viewer"]) {
      expect((await page(id, identity)).status).toBe(404);
      expect((await f.request(f.taskPath(id), { identity })).status, "as for reading the chat").toBe(404);
    }
    write(res, "Before. ");
    await open.shows(1, "Before. ");
    const { cookie } = f.identities.owner!;
    expect((await f.request("/auth/logout", { method: "POST" })).status).toBe(200);
    await new Promise(resolve => setTimeout(resolve, 600));
    write(res, "After.");
    await vi.waitFor(() => { expect(open.ended()).toBe(true); }, { timeout: 60_000 });
    expect(open.body()).not.toContain("After.");
    f.identities.owner!.cookie = cookie;
    expect((await page(id)).status, "the old sign-in opens nothing").toBe(401);
    finish(res);
  }, 180_000);
});
