import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { projectSessionUpdates } from "../src/acp/acpProjection.js";
import { handleNativeTasksRoute, type NativeTaskApiContext } from "../src/api/nativeTasksRouter.js";
import * as payloads from "../src/session/eventPayload.js";
import { SessionService } from "../src/session/sessionService.js";
import { isThisComputerRoute } from "../src/studio/nativeAdmission.js";
import { readNativeTaskProjection, readNativeTimeline } from "../src/studio/nativeTaskProjection.js";
import { initWorkspace } from "../src/workspace.js";

/** What an AI was thinking before one answer. It comes only when a person asks for that answer of that chat. */
vi.mock("../src/session/eventPayload.js", async original => ({ ...await original<object>() }));
const SECRET = `sk-ant-api03-${"a1B2".repeat(20)}`, LONG = "é".repeat(30_000); // 60 KB, and one block of the record holds 64 KB
let folder = "";
let chat: SessionService, other: SessionService;

function open(sessionId: string): SessionService {
  const session = new SessionService(folder);
  session.open({ sessionId, agentId: "default", harnessVersion: "test", compositionDigest: "a".repeat(64), policyDigest: "b".repeat(64) });
  return session;
}
function turn(session: SessionService, question: string, ...blocks: ["thinking" | "text", string][]): void {
  session.recordUserMessage(question);
  session.startTurn({ trigger: "user" });
  session.startStep();
  for (const [index, [blockKind, content]] of blocks.entries()) session.recordAssistantBlock({ blockIndex: index, blockKind, stopReason: null, content });
  session.endTurn({ reason: "complete" });
  session.sealTurn();
}
const read = (session: SessionService, answer?: string) => readNativeTimeline(folder, session.sessionId, "default", answer);
const ends = (session: SessionService) => read(session).events.filter(({ type }) => type === "turn/end");

beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "chat-thoughts");
  folder = mkdtempSync(join(tmpdir(), "amc-chat-thoughts-"));
  initWorkspace({ workspacePath: folder, agentId: "default", trustBoundaryMode: "isolated" });
  chat = open("chat-with-thoughts");
});
afterEach(() => {
  chat.disposeWithoutClosing();
  other?.disposeWithoutClosing();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

test("the timeline says which answers have thinking, and gives the words of the one that is asked for", () => {
  turn(chat, "One?", ["thinking", "first idea"], ["text", "One."], ["thinking", "second idea"], ["text", "Done."]);
  turn(chat, "Two?", ["text", "Two."]);
  turn(chat, "Three?", ["thinking", "a third idea"], ["text", "Three."]);
  turn(chat, "Four?", ["thinking", ""], ["text", "Four."]); // the company kept it back: there is nothing to read
  const [one, two, three, four] = ends(chat);
  expect([one, two, three, four].map(end => end!.thinking)).toEqual([true, undefined, true, undefined]);
  expect("thoughts" in read(chat)).toBe(false);
  expect(read(chat, one!.eventHash).thoughts).toEqual({ text: "first idea\n\nsecond idea", cut: false, gone: false });
  expect(read(chat, three!.eventHash).thoughts!.text).toBe("a third idea");
  expect(read(chat, two!.eventHash).thoughts!.text).toBe("");
});

test("an answer of another chat, and a row that is no end of an answer, give nothing", () => {
  turn(chat, "One?", ["thinking", "mine"], ["text", "One."]);
  other = open("another-chat");
  turn(other, "One?", ["thinking", "of the other chat"], ["text", "One."]);
  expect(read(chat, ends(other)[0]!.eventHash).thoughts).toBeNull();
  expect(read(chat, read(chat).events.find(({ type }) => type === "turn/start")!.eventHash).thoughts).toBeNull();
});

test("a key stays hidden, a very long text ends at 256 KB, and what AMC deleted is said", () => {
  turn(chat, "One?", ["thinking", `I use ${SECRET} here`], ["text", "One."]);
  turn(chat, "Two?", ...Array.from({ length: 6 }, (): ["thinking", string] => ["thinking", `x${LONG}`]), ["text", "Two."]);
  const [one, two] = ends(chat).map(({ eventHash }) => read(chat, eventHash).thoughts!);
  expect(one!.text).toContain("I use ");
  expect(one!.text).not.toContain(SECRET.slice(0, 20));
  expect(two!.cut).toBe(true);
  expect(256 * 1024 - Buffer.byteLength(two!.text)).toBeOneOf([0, 1]); // never half a letter
  expect(two!.text).toMatch(/^[xé\n]+$/);
  const real = payloads.readEventPayload;
  vi.spyOn(payloads, "readEventPayload").mockImplementation(((workspace: string, row: Parameters<typeof real>[1]) =>
    row.meta_json.includes('"thinking"') ? { status: "pruned" } : real(workspace, row)) as typeof real);
  expect(read(chat, ends(chat)[0]!.eventHash).thoughts).toEqual({ text: "", cut: false, gone: true });
});

test("the parts of a chat stay without the thinking", () => {
  turn(chat, "One?", ["thinking", "only on request"], ["text", "One."]);
  expect(JSON.stringify(readNativeTaskProjection(folder, chat.sessionId, "default"))).not.toContain("only on request");
  expect(JSON.stringify(projectSessionUpdates(folder, chat.readEvents(), 0))).not.toContain("only on request");
});

test("over the address: only the chat that this person opened, and nothing but a number of a row", async () => {
  turn(chat, "One?", ["thinking", "seen by its owner"], ["text", "One."]);
  const hash = ends(chat)[0]!.eventHash, id = "c".repeat(64), asked: unknown[] = [];
  const poll = (actor: { principalId: string }, taskId: string) => {
    asked.push([actor.principalId, taskId]);
    if (actor.principalId !== "mine") throw new Error("not found");
    return { task: { sessionId: chat.sessionId } };
  };
  let principalId = "mine";
  const server = createServer((req, res) => {
    void handleNativeTasksRoute(new URL(req.url!, "http://fixture.invalid").pathname, req.method!, req, res,
      { workspace: folder, nativeTasks: { service: { poll }, principalId, demo: false } as unknown as NativeTaskApiContext });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const get = async (more: string) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1/native-tasks/${id}/timeline?agentId=default${more}`);
    return { status: response.status, body: await response.json() as { data?: { thoughts?: unknown }; code?: string } };
  };
  try {
    expect((await get(`&answer=${hash}`)).body.data!.thoughts).toEqual({ text: "seen by its owner", cut: false, gone: false });
    expect((await get("")).body.data).not.toHaveProperty("thoughts");
    expect(await get(`&answer=${"d".repeat(64)}`)).toMatchObject({ status: 404, body: { code: "ANSWER_UNKNOWN" } });
    asked.length = 0;
    for (const bad of ["&answer=", "&answer=../x", `&answer=${hash}&answer=${hash}`, `&answer=${hash}&sessionId=x`]) expect((await get(bad)).status, bad).toBe(400);
    expect(asked).toEqual([]);
    principalId = "somebody else";
    const refused = await get(`&answer=${hash}`);
    expect(refused.status).toBe(500);
    expect(JSON.stringify(refused.body)).not.toContain("seen by");
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  // The person at this computer without an account reads the own chat over the same address.
  expect(isThisComputerRoute(`/api/v1/native-tasks/${id}/timeline`, "GET", `/api/v1/native-tasks/${id}/timeline?agentId=default&answer=${hash}`)).toBe(true);
});
