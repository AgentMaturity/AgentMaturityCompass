import { randomUUID } from "node:crypto";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { NativeTaskView } from "../src/studio/nativeTaskTypes.js";
import { lmStudioStandIn, type ModelRequest } from "./helpers/lmStudioStandIn.js";
import { publicTaskHttpFixture, type PublicTaskFixture } from "./helpers/publicTaskHttpFixture.js";

/**
 * Several chats at the same time: the built Studio, each chat's own process, one store. While one AI writes a long answer,
 * its record grows a few times a second. All other chats must work as if it were not there.
 */
let f: PublicTaskFixture, model: Awaited<ReturnType<typeof lmStudioStandIn>>;
beforeAll(async () => { model = await lmStudioStandIn(); f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true }); }, 420_000);
afterAll(async () => { try { await f?.close(); } finally { model?.close(); } }, 60_000);

const lmStudio = { provider: "lmstudio", model: "fixture" };
const start = async (prompt: string, ai: object = {}): Promise<string> => {
  const made = await f.request("/api/v1/native-tasks", { body: { ...f.input(prompt), ...ai } });
  expect(made.status, JSON.stringify(made.body)).toBe(202);
  return made.body.data.taskId as string;
};
const ask = (id: string, expectedRevision: number, prompt: string) =>
  f.request(f.taskPath(id, "turn"), { body: { clientRequestId: randomUUID(), expectedRevision, prompt } });
const task = async (id: string): Promise<NativeTaskView> => (await f.poll(id)).task;

/** How many rows all chats have written together. */
function rowsWritten(): number {
  const db = new Database(join(f.workspace, ".amc", "evidence.sqlite"), { readonly: true });
  try { return db.prepare("SELECT count(*) FROM evidence_events").pluck().get() as number; } finally { db.close(); }
}

/** An answer that goes on until the test ends it: a new piece every 20 ms. */
async function longAnswer(request: Promise<ModelRequest>): Promise<{ pieces(): number; end(): void }> {
  const answer = await request; let count = 0;
  const timer = setInterval(() => { answer.write(`This is sentence number ${++count} of a long answer. `); }, 20);
  return { pieces: () => count, end: () => { clearInterval(timer); answer.finish("The end."); } };
}

describe("while another AI writes a long answer", () => {
  test("a chat wakes, answers, shows its words and goes on in a new chat", async () => {
    const quiet = await start("One.");
    await f.settle(quiet);
    expect((await f.control(quiet, "release", 1)).body.data.state).toBe("released");

    const asked = model.next(), busy = await start("Write a long text.", lmStudio), writing = await longAnswer(asked);
    try {
      await vi.waitFor(() => { expect(writing.pieces()).toBeGreaterThan(50); }, { timeout: 20_000 });
      const before = rowsWritten();
      await vi.waitFor(() => { expect(rowsWritten(), "the long answer is being recorded").toBeGreaterThan(before + 3); }, { timeout: 20_000 });

      const began = Date.now(), sent = await ask(quiet, 1, "Two.");
      expect(sent.status, JSON.stringify(sent.body)).toBe(202);
      expect(await f.settle(quiet)).toMatchObject({ state: "idle", turnEndReason: "complete", error: null, history: { status: "authenticated" } });
      expect(Date.now() - began, "the woken chat answers without waiting for the other one").toBeLessThan(20_000);
      expect((await f.poll(quiet)).events.filter(event => event.kind === "user").map(event => event.text)).toEqual(["One.", "Two."]);

      const next = await f.request(f.taskPath(quiet, "fork"), { body: { clientRequestId: randomUUID(), expectedRevision: 2, words: true } });
      expect(next.status, JSON.stringify(next.body)).toBe(202);
      expect(next.body.data).toMatchObject({ state: "idle", error: null });

      expect((await task(busy)).state).toBe("running");
    } finally { writing.end(); }
    expect(await f.settle(busy)).toMatchObject({ state: "idle", turnEndReason: "complete" });
    expect((await f.poll(busy)).events.at(-1)?.text).toContain(`This is sentence number ${writing.pieces()} of a long answer.`);
  }, 240_000);
});
