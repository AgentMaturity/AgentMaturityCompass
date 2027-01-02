import { EventEmitter } from "node:events";
import { createServer, get, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { streamLiveWords } from "../src/api/nativeTaskLiveStream.js";
import { handleNativeTasksRoute, type NativeTaskApiContext } from "../src/api/nativeTasksRouter.js";
import { liveDoor, LiveWords } from "../src/studio/nativeTaskLive.js";
import { NativeTaskServiceError, type NativeTaskActor } from "../src/studio/nativeTaskTypes.js";

/** `GET /api/v1/native-tasks/:id/live` over real HTTP. The words come from the real live store; only the chat's process is absent. */
const chatId = "chat-with-live-words", path = `/api/v1/native-tasks/${chatId}/live?agentId=default`;
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.useRealTimers(); });

async function fixture(kind: { trial?: object; detached?: true } = {}) {
  const live = new LiveWords(() => 0), openLive = liveDoor(), asked: NativeTaskActor[] = [];
  let signedIn = true;
  const service = { live(actor: NativeTaskActor, id: string, reader: Parameters<LiveWords["open"]>[0]) {
    asked.push(actor);
    if (id !== chatId) throw new NativeTaskServiceError("TASK_NOT_FOUND", 404, "Native task was not found.");
    return openLive(actor, { descriptor: kind as never, live }, reader);
  } };
  const server = createServer((req, res) => {
    void handleNativeTasksRoute(new URL(req.url ?? "/", "http://fixture.invalid").pathname, req.method ?? "GET", req, res, { workspace: "/nowhere",
      nativeTasks: { service, principalId: "session:LOCAL_USER:u1", demo: false } as unknown as NativeTaskApiContext,
      // As in Studio: a refusal writes its own answer, which fails once a stream has begun.
      revalidateAuthority: () => { if (!signedIn) { res.setHeader("content-type", "application/json"); res.end("{}"); } return signedIn; } });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  cleanups.push(() => { server.closeAllConnections(); return new Promise(resolve => server.close(() => resolve())); });
  /** An open page: what it was sent, and whether the stream is over. */
  const open = async () => {
    const response = await new Promise<IncomingMessage>((resolve, reject) => { get(origin + path, resolve).on("error", reject); });
    let body = "", ended = false;
    response.setEncoding("utf8").on("data", (chunk: string) => { body += chunk; }).on("close", () => { ended = true; }).on("error", () => {});
    return { status: response.statusCode, headers: response.headers, text: () => body, ended: () => ended,
      shows: (text: string) => vi.waitFor(() => { expect(body).toContain(text); }) };
  };
  return { origin, live, open, asked, signOut: () => { signedIn = false; } };
}
const say = (live: LiveWords, text: string): void => { live.take({ sessionId: "s", headerEventId: "r1", text }); };

describe("the live words of a chat over HTTP", () => {
  test("is an event stream: idle, the words piece by piece, and the end", async () => {
    const f = await fixture(), page = await f.open();
    expect(page.status).toBe(200);
    expect(page.headers).toMatchObject({ "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" });
    await page.shows("idle");
    f.live.begin(3); say(f.live, "Two\n"); say(f.live, "words.");
    const late = await f.open();
    await late.shows("words.");
    f.live.end(true);
    await page.shows("event: end");
    expect(page.text()).toBe("retry: 3000\n\nevent: idle\ndata: {}\n\n"
      + 'event: words\ndata: {"turn":3,"from":0,"text":"Two\\n"}\n\nevent: words\ndata: {"turn":3,"from":4,"text":"words."}\n\nevent: end\ndata: {"turn":3,"matches":true}\n\n');
    await late.shows("event: end");
    expect(late.text()).toBe('retry: 3000\n\nevent: words\ndata: {"turn":3,"from":0,"text":"Two\\nwords."}\n\nevent: end\ndata: {"turn":3,"matches":true}\n\n');
    expect(page.ended(), "the stream stays for the next message").toBe(false);
    expect(f.asked[0]).toEqual({ principalId: "session:LOCAL_USER:u1", agentId: "default", demo: false });
  });

  test("ends when the person signs out, before another word is sent", async () => {
    const f = await fixture(), page = await f.open();
    f.live.begin(1); say(f.live, "Before.");
    await page.shows("Before.");
    f.signOut();
    say(f.live, " After.");
    await vi.waitFor(() => { expect(page.ended()).toBe(true); });
    expect(page.text()).not.toContain("After.");
  });

  test("refuses in words what it does not do", async () => {
    const f = await fixture();
    expect(await (await fetch(f.origin + path.replace(chatId, "another-chat"))).json()).toMatchObject({ ok: false, code: "NATIVE_TASK_NOT_FOUND" });
    expect((await fetch(f.origin + path, { method: "POST" })).status).toBe(405);
    expect((await fetch(`${f.origin}${path}&cursor=1`)).status).toBe(400);
    for (const kind of [{ trial: {} }, { detached: true as const }]) {
      const refused = await fetch((await fixture(kind)).origin + path);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({ ok: false, code: "NATIVE_LIVE_UNAVAILABLE",
        error: "This chat does not show its answer word by word. Read the chat to see the answer." });
    }
  });

  test("refuses a fifth page and keeps all four open", async () => {
    const f = await fixture(), pages = [await f.open()];
    while (pages.length < 4) pages.push(await f.open());
    const fifth = await f.open();
    expect(fifth.status).toBe(503);
    await fifth.shows("NATIVE_LIVE_BUSY");
    expect(pages.every(page => !page.ended())).toBe(true);
  });
});

describe("one open page", () => {
  /** Node's response, reduced to what the stream uses: `room` says whether the page takes its data. Its "close" is told by the test alone. */
  class Page extends EventEmitter {
    sent: string[] = []; room = true; over = false; cut = false;
    setHeader(): this { return this; } flushHeaders(): void {}
    write(text: string): boolean { this.sent.push(text); return this.room; }
    end(): this { this.over = true; return this; }
    destroy(): this { this.cut = true; return this; }
  }
  const open = (live: LiveWords, mayRead = () => true) => {
    const page = new Page();
    streamLiveWords(page as unknown as ServerResponse, reader => live.open(reader), mayRead);
    return page;
  };
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] }); });

  test("a comment every 15 seconds keeps it open, and finds a person who has signed out", () => {
    let signedIn = true;
    const page = open(new LiveWords(), () => { if (!signedIn) throw new Error("headers were sent"); return true; }), before = page.sent.length;
    vi.advanceTimersByTime(14_999); expect(page.sent).toHaveLength(before);
    vi.advanceTimersByTime(1); expect(page.sent.at(-1)).toBe(": \n\n");
    signedIn = false;
    vi.advanceTimersByTime(15_000);
    expect(page).toMatchObject({ over: true, cut: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a page that takes its data slowly gets the rest in one piece; one that takes nothing is let go", () => {
    const live = new LiveWords(() => 0), slow = open(live), dead = open(live), quick = open(live);
    slow.room = false; dead.room = false;
    live.begin(1);
    for (const piece of ["One ", "two ", "three ", "four."]) say(live, piece);
    expect(quick.sent.slice(-4).join("")).toContain("four.");
    expect(slow.sent.join("")).toContain("One "); expect(slow.sent.join("")).not.toContain("two ");
    slow.room = true; slow.emit("drain");
    expect(slow.sent.at(-1)).toBe('event: words\ndata: {"turn":1,"from":4,"text":"two three four."}\n\n');
    vi.advanceTimersByTime(29_999); expect(dead.cut).toBe(false);
    vi.advanceTimersByTime(1); expect(dead.cut).toBe(true);
    expect(slow).toMatchObject({ over: false, cut: false });
    slow.emit("close"); // It went away by itself.
    const sent = [dead.sent.length, slow.sent.length];
    say(live, " Five."); expect([dead.sent.length, slow.sent.length]).toEqual(sent);
    expect(vi.getTimerCount(), "only the quick page is left").toBe(1);
  });

  test("Studio's stop sends what was written and closes; a page that takes nothing is cut", () => {
    const live = new LiveWords(() => 0), page = open(live), dead = open(live);
    dead.room = false;
    live.begin(1); say(live, "Half an ans"); live.end(false); live.close();
    expect(page).toMatchObject({ over: true, cut: false });
    expect(page.sent.at(-1)).toBe('event: end\ndata: {"turn":1,"matches":false}\n\n');
    expect(dead).toMatchObject({ over: false, cut: true });
  });
});
