import { randomUUID } from "node:crypto";
import { get, type IncomingMessage } from "node:http";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { LiveEvent } from "../src/studio/nativeTaskLive.js";
import { lmStudioStandIn } from "./helpers/lmStudioStandIn.js";
import { publicTaskHttpFixture, type PublicTaskFixture } from "./helpers/publicTaskHttpFixture.js";

/**
 * Live words from end to end: the built Studio, a real sign-in, the chat's own process with its signed record, and a
 * model server on this machine that writes only when the test says so.
 */
let model: Awaited<ReturnType<typeof lmStudioStandIn>>;
let f: PublicTaskFixture;
beforeAll(async () => {
  model = await lmStudioStandIn();
  f = await publicTaskHttpFixture();
}, 420_000);
afterAll(async () => { try { await f?.close(); } finally { model?.close(); } }, 60_000);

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
  const next = model.next(), { status, body } = await f.request("/api/v1/native-tasks", { body: { ...f.input(prompt), provider: "lmstudio", model: "fixture" } });
  expect(status, JSON.stringify(body)).toBe(202);
  return { id: body.data.taskId as string, answer: await next };
}
const answers = async (id: string): Promise<string[]> => (await f.poll(id)).events.filter(event => event.kind === "assistant").map(event => event.text ?? "");

describe("live words of a chat in Studio", () => {
  test("appear while the model still writes, reach a page that comes later, and are what the record holds", async () => {
    const { id, answer } = await chat("Say two words."), first = await page(id);
    expect(first.status).toBe(200);
    await first.says({ event: "words", data: { turn: 1, from: 0, text: "" } });
    answer.write("Two ");
    await first.shows(1, "Two "); // The model has sent nothing else and waits.
    const second = await page(id);
    await second.shows(1, "Two ");
    answer.finish("words.");
    await first.says({ event: "end", data: { turn: 1, matches: true } });
    await second.says({ event: "end", data: { turn: 1, matches: true } });
    expect([first.shown(1), second.shown(1)]).toEqual(["Two words.", "Two words."]);
    // `end` comes after the outcome is recorded: one read of the chat is enough.
    const { task } = await f.poll(id);
    expect(task).toMatchObject({ state: "idle", revision: 1 });
    expect(await answers(id)).toEqual(["Two words."]);

    // The same stream goes on with the next message. The model breaks off, and AMC asks it again.
    const broken = model.next();
    expect((await f.request(f.taskPath(id, "turn"), { body: { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Say more." } })).status).toBe(202);
    const cut = await broken, repeat = model.next();
    cut.write("Mor");
    await first.shows(2, "Mor");
    cut.breakOff();
    (await repeat).finish("More words.");
    await first.says({ event: "end", data: { turn: 2, matches: true } });
    expect(first.events().filter(item => item.event !== "idle" && item.data.turn === 2)).toEqual([
      { event: "words", data: { turn: 2, from: 0, text: "Mor" } }, { event: "again", data: { turn: 2 } },
      { event: "words", data: { turn: 2, from: 0, text: "More words." } }, { event: "end", data: { turn: 2, matches: true } }]);
    expect(await answers(id)).toEqual(["Two words.", "More words."]);
  }, 180_000);

  test("end for a person who signs out in the middle of an answer, and are closed to everybody else", async () => {
    const { id, answer } = await chat("Say something long."), open = await page(id);
    for (const identity of ["other", "viewer"]) {
      expect((await page(id, identity)).status).toBe(404);
      expect((await f.request(f.taskPath(id), { identity })).status, "as for reading the chat").toBe(404);
    }
    answer.write("Before. ");
    await open.shows(1, "Before. ");
    const { cookie } = f.identities.owner!;
    expect((await f.request("/auth/logout", { method: "POST" })).status).toBe(200);
    await new Promise(resolve => setTimeout(resolve, 600));
    answer.write("After.");
    await vi.waitFor(() => { expect(open.ended()).toBe(true); }, { timeout: 60_000 });
    expect(open.body()).not.toContain("After.");
    f.identities.owner!.cookie = cookie;
    expect((await page(id)).status, "the old sign-in opens nothing").toBe(401);
    answer.finish();
  }, 180_000);
});
