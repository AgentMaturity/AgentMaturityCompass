/** The chat routes over real HTTP, with the real chat service and its records: what a request may hold, and that a lost sign-in reaches no chat. */
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { bodyJsonSchema, handleNativeTasksRoute, type NativeTaskApiContext } from "../../src/api/nativeTasksRouter.js";
import { AMCNativeClient } from "../../src/sdk/nativeAgentClient.js";
import { trustWorkspace } from "../../src/security/workspaceTrust.js";
import { createNativeTaskService } from "../../src/studio/nativeTaskService.js";
import type { NativeTaskPoll, NativeTaskView } from "../../src/studio/nativeTaskTypes.js";
import { cleanupGovernanceFixtures, governanceFixture } from "../governor/governanceFixture.js";

const LOADED_MS = 120_000;
afterEach(cleanupGovernanceFixtures);
const LIST = "/api/v1/native-tasks";
/** A read answers the chat and its events, a change answers the chat alone. */
type Answer = { status: number; data?: NativeTaskPoll & NativeTaskView; error?: string; code?: string };

async function chats() {
  const { workspace } = governanceFixture();
  trustWorkspace(workspace, "command");
  const keys = join(process.env.AMC_HOME!, "keys");
  mkdirSync(keys, { recursive: true, mode: 0o700 }); // AMC reads no keys from a folder that others can open
  // The program behind a chat lies next to the built launcher, not next to the source. Everything else is the real service.
  const start = AMCNativeClient.start.bind(AMCNativeClient);
  const started = vi.spyOn(AMCNativeClient, "start").mockImplementation(options => start(Object.assign(options, { command: [process.execPath, resolve("dist/cli.js")] })));
  const service = createNativeTaskService({ workspace, credentialsHome: process.env.AMC_HOME, credentialsFile: join(keys, "credentials.yaml"),
    environment: { HOME: process.env.HOME, PATH: process.env.PATH, AMC_HOME: process.env.AMC_HOME, AMC_VAULT_PASSPHRASE: process.env.AMC_VAULT_PASSPHRASE } });
  const native: NativeTaskApiContext = { service, principalId: "session:LOCAL_USER:ann", demo: false, nativeCsrfToken: "page",
    admissionActor: { userId: "ann", isAdmin: false, nativeCsrfToken: "page" }, executionAllowed: () => true };
  const state = { current: true, native };
  const server = createServer((req, res) => {
    void handleNativeTasksRoute(req.url!.split("?")[0]!, req.method!, req, res, { workspace, nativeTasks: state.native,
      revalidateAuthority: () => { if (!state.current) res.writeHead(401).end(JSON.stringify({ code: "SIGN_IN" })); return state.current; } });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ask = async (path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<Answer> => {
    const response = await fetch(origin + path, { method, ...(body === undefined ? {} : { body: body instanceof Uint8Array ? Buffer.from(body) : JSON.stringify(body) }) });
    return { status: response.status, ...await response.json() as Omit<Answer, "status"> };
  };
  /** The chat once its program has answered and waits for the next message. */
  const rested = async (path: string): Promise<NativeTaskPoll> => {
    let page: Answer | undefined;
    await expect.poll(async () => { page = await ask(path); return [page.status, page.data?.task.state, page.data?.task.turnEndReason, page.data?.task.error ?? null]; },
      { timeout: 60_000, interval: 100 }).toEqual([200, "idle", "complete", null]);
    return page!.data!;
  };
  return { workspace, state, started, ask, rested, async open() {
    const body = { clientRequestId: randomUUID(), agentId: "default", provider: "stub", tools: "none", prompt: "Hello." };
    const answer = await ask(LIST, body);
    expect(answer, JSON.stringify(answer)).toMatchObject({ status: 202 });
    const path = `${LIST}/${answer.data!.taskId}`;
    return { path, view: (await rested(path)).task };
  }, async close() {
    await service.close();
    await new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); });
  } };
}
const turn = (expectedRevision = 1) => ({ expectedRevision, clientRequestId: randomUUID(), prompt: "Shorter, please." });
const fork = (expectedRevision = 1) => ({ expectedRevision, clientRequestId: randomUUID() });

test("a message goes on in its chat, a copy becomes its own chat, and a released chat can be opened again", async () => {
  const { ask, open, rested, started, close } = await chats();
  try {
    const { path, view } = await open(), message = turn(view.revision);
    expect(await ask(path + "/turn", message)).toMatchObject({ status: 202, data: { taskId: view.taskId, lastClientRequestId: message.clientRequestId } });
    const { task: second, events } = await rested(path);
    expect(second).toMatchObject({ sessionId: view.sessionId, revision: view.revision + 1 });
    expect(JSON.stringify(events)).toContain("Shorter, please.");
    // The same message sent again is one message, and one that knows an older chat is refused.
    expect(await ask(path + "/turn", message)).toMatchObject({ status: 202, data: { revision: second.revision } });
    expect(await ask(path + "/turn", turn(view.revision))).toMatchObject({ status: 409, code: "NATIVE_STALE_REVISION" });

    const copied = await ask(path + "/fork", fork(second.revision));
    expect(copied).toMatchObject({ status: 202, data: { forkedFrom: view.taskId } });
    expect(copied.data!.taskId).not.toBe(view.taskId);
    await expect.poll(async () => (await ask(`${LIST}/${copied.data!.taskId}`)).data?.task.state, { timeout: 60_000 }).toBe("idle");
    expect((await ask(path)).data!.task).toMatchObject({ revision: second.revision, sessionId: view.sessionId });
    expect(started).toHaveBeenCalledTimes(2);

    const known = { expectedRevision: second.revision };
    // Only a permission that was left behind can be ended this way. The running chat is not stopped by mistake.
    expect(await ask(path + "/release", { ...known, intent: "end-permission" })).toMatchObject({ status: 409, code: "NATIVE_TASK_CHANGED" });
    expect((await ask(path)).data!.task.state).toBe("idle");
    expect(await ask(path + "/release", known)).toMatchObject({ status: 200, data: { state: "released" } });
    expect(await ask(path + "/resume", known)).toMatchObject({ status: 200, data: { state: "idle", sessionId: view.sessionId } });
    expect(started).toHaveBeenCalledTimes(3);
  } finally { await close(); }
}, LOADED_MS);

test("a sign-in that ended while the request was read changes no chat", async () => {
  const { ask, open, started, state, close } = await chats();
  try {
    const { path, view } = await open(), revision = { expectedRevision: view.revision };
    state.current = false;
    const start = { clientRequestId: randomUUID(), agentId: "default", provider: "stub", tools: "none", prompt: "Hello." };
    for (const [address, body] of [[LIST, start], [path + "/turn", turn(view.revision)], [path + "/fork", fork(view.revision)], [path + "/title", { title: "Trip" }],
      [path + "/steer", { ...revision, text: "Stop." }], [path + "/cancel", revision], [path + "/release", revision], [path + "/resume", revision],
      [path + "/timeline", undefined]] as const)
      expect([address, await ask(address, body)]).toMatchObject([address, { status: 401, code: "SIGN_IN" }]);
    state.current = true;
    expect((await ask(path)).data!.task).toMatchObject({ state: "idle", revision: view.revision, title: view.title, updatedAt: view.updatedAt });
    expect((await ask(LIST)).data).toMatchObject({ tasks: [{ taskId: view.taskId }] });
    expect(started).toHaveBeenCalledTimes(1);
  } finally { await close(); }
}, LOADED_MS);

test("a body that is too large, not text, or not JSON is refused before the chat sees it", async () => {
  const { ask, open, close } = await chats();
  try {
    const { path, view } = await open(), message = turn(view.revision);
    expect(await ask(path + "/turn", { ...message, prompt: "x".repeat(1024 * 1024) })).toMatchObject({ status: 413, code: "NATIVE_INPUT_TOO_LARGE" });
    expect(await ask(path + "/turn", Uint8Array.from([0x22, 0xff, 0x22]))).toMatchObject({ status: 400, code: "NATIVE_INPUT_INVALID", error: expect.stringContaining("UTF-8") });
    expect(await ask(path + "/turn", Buffer.from("{"))).toMatchObject({ status: 400, error: expect.stringContaining("must be JSON") });
    expect(await ask(path + "/turn", { ...message, asAdmin: true })).toMatchObject({ status: 400 });
    expect((await ask(path)).data!.task).toMatchObject({ revision: view.revision, lastClientRequestId: view.clientRequestId });
  } finally { await close(); }
}, LOADED_MS);

test.each([["error", "could not be read"], ["aborted", "was interrupted"]])("a request that ends with %s is refused, whatever arrived before", async (event, words) => {
  const req = new EventEmitter();
  const read = bodyJsonSchema(req as IncomingMessage, z.unknown());
  req.emit("data", "{}");
  req.emit(event, new Error("socket"));
  req.emit("data", "{}");
  req.emit("end");
  await expect(read).rejects.toMatchObject({ code: "NATIVE_INPUT_INVALID", statusCode: 400, message: expect.stringContaining(words) });
});

test("an address that names two agents, no chat or the wrong verb is refused", async () => {
  const { ask, open, close } = await chats();
  try {
    const { path, view } = await open();
    expect(await ask(path + "?agentId=default&agentId=other")).toMatchObject({ status: 400, code: "NATIVE_QUERY_INVALID" });
    expect(await ask(path + "?owner=ann")).toMatchObject({ status: 400, code: "NATIVE_QUERY_INVALID" });
    expect(await ask(path + "?agentId=Not%20an%20agent")).toMatchObject({ status: 400 });
    expect(await ask(path + "?agentId=other")).toMatchObject({ status: 404 });
    for (const wrong of ["/short", `/${view.taskId}/unknown`, `/${view.taskId}/turn/again`]) expect(await ask(LIST + wrong)).toMatchObject({ status: 404 });
    expect(await ask(path, {}, "DELETE")).toMatchObject({ status: 405 });
    expect(await ask(path + "/turn")).toMatchObject({ status: 405 });
    expect(await ask(path + "/live", {})).toMatchObject({ status: 405 });
    for (const page of ["?pageCursor=a&cursor=1", "?pageCursor=", "?limit=0", "?limit=257", "?cursor=-1", "?cursor=01"]) expect(await ask(path + page)).toMatchObject({ status: 400 });
    expect(await ask(path + "?limit=1")).toMatchObject({ status: 200 });
    expect((await ask(path)).data!.task).toMatchObject({ revision: view.revision });
  } finally { await close(); }
}, LOADED_MS);

test("a chat whose stored record was changed shows no timeline as if it were checked", async () => {
  const { workspace, ask, open, close } = await chats();
  try {
    const { path, view } = await open();
    expect(await ask(path + "/timeline")).toMatchObject({ status: 200, data: { taskId: view.taskId, eventCount: expect.any(Number) } });
    const records = new Database(join(workspace, ".amc", "evidence.sqlite"));
    try {
      records.exec("DROP TRIGGER IF EXISTS protect_evidence_immutable; DROP TRIGGER IF EXISTS no_update_evidence;");
      expect(records.prepare("UPDATE evidence_events SET payload_sha256 = ? WHERE session_id = ?").run("0".repeat(64), view.sessionId).changes).toBeGreaterThan(0);
    } finally { records.close(); }
    const answer = await ask(path + "/timeline");
    expect(answer).toMatchObject({ status: 409, error: expect.stringContaining("Restore the original record") });
    expect(answer.data).toBeUndefined();
  } finally { await close(); }
}, LOADED_MS);

test("a chat needs a signed-in person, and a failure inside AMC names no detail", async () => {
  const { ask, open, state, close } = await chats();
  try {
    const { path, view } = await open(), signedIn = state.native;
    state.native = { ...signedIn, admissionActor: { userId: null, isAdmin: false, nativeCsrfToken: null } };
    expect(await ask(path + "/turn", turn(view.revision))).toMatchObject({ status: 401, code: "NATIVE_HUMAN_AUTH_REQUIRED" });
    state.native = { ...signedIn, executionAllowed: () => { throw new Error("open /private/records failed"); } };
    const answer = await ask(path + "/turn", turn(view.revision));
    expect(answer).toMatchObject({ status: 500, error: expect.any(String) });
    expect(JSON.stringify(answer)).not.toContain("/private");
    state.native = signedIn;
    expect((await ask(path)).data!.task).toMatchObject({ revision: view.revision });
  } finally { await close(); }
}, LOADED_MS);
