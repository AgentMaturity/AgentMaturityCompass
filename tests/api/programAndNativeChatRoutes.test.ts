import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { handleProgramTasksRoute } from "../../src/api/programTasksRouter.js";
import { handleNativeTasksRoute, type NativeTaskApiContext } from "../../src/api/nativeTasksRouter.js";
import { handleAgentRoute } from "../../src/api/presetProposalRouter.js";
import { handleMcpServersRoute } from "../../src/api/mcpServersRouter.js";
import { scopedMcpDirs, writeScopedMcpConfig } from "../../src/mcp/mcpScopes.js";
import { SessionService } from "../../src/session/sessionService.js";
import { NativeTaskDescriptors, nativeTaskId } from "../../src/studio/nativeTaskDescriptors.js";
import { programId, save, writer, type ProgramChat } from "../../src/studio/programHistory.js";
import { audit } from "../../src/studio/programTurn.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { createNativeTaskService } from "../../src/studio/nativeTaskService.js";
import { endProgramChats } from "../../src/studio/programTasks.js";
import { a4Workspace } from "../a4/a4Harness.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";

const LOADED_MS = 120_000;
afterEach(cleanupGovernanceFixtures);

async function studio() {
  clearAgentMarkersForTest();
  const { workspace, owner: { userId } } = a4Workspace({ solo: true });
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(workspace, "credentials.yaml"));
  const principalId = "session:LOCAL_USER:" + userId, nativeCsrfToken = randomUUID();
  const roles = new Set(["OWNER"]);
  const service = createNativeTaskService({ workspace, credentialsHome: process.env.AMC_HOME,
    credentialsFile: process.env.AMC_CREDENTIALS_FILE, environment: { HOME: process.env.HOME, PATH: process.env.PATH } });
  const base: NativeTaskApiContext = { principalId, nativeCsrfToken, service, demo: false,
    admissionActor: { userId, isAdmin: false, nativeCsrfToken }, executionAllowed: () => true,
    currentAuth: () => ({ isAdmin: false, roles, agentId: null, username: "a4-owner", userId, nativeCsrfToken, sessionAuthSource: "LOCAL_USER" }) };
  const state = { native: base as NativeTaskApiContext | undefined, owner: true, current: true };
  const server = createServer(async (req, res) => {
    const path = req.url!.split("?")[0]!;
    const context = { workspace, roles, nativeTasks: state.native, browserOwnerId: state.owner ? userId : undefined,
      revalidateAuthority: () => {
        if (state.current) return true;
        res.writeHead(401).end("{}");
        return false;
      } };
    for (const handler of [handleProgramTasksRoute, handleNativeTasksRoute, handleMcpServersRoute, handleAgentRoute])
      if (await handler(path, req.method!, req, res, context)) return;
    res.writeHead(404).end("{}");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Missing port");
  const url = "http://127.0.0.1:" + addr.port + "/api/v1/";
  async function request(path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(url + path, { method: body === undefined ? "GET" : "POST",
      body: body === undefined ? undefined : JSON.stringify(body), headers: { origin: new URL(url).origin, ...headers } });
    return { status: response.status, cache: response.headers.get("cache-control"), ...await response.json() as
      { data?: unknown; error?: string; code?: string } };
  }
  return { workspace, url, request, state, base, async close() {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await endProgramChats(workspace);
    await service.close();
  } };
}

test("program chat rejects ambiguous addresses, missing records, and unreviewed helper commands", async () => {
  const { request, state, base, close } = await studio();
  const path = "program-chats", id = "/" + "a".repeat(64);
  const ask = (suffix: string, body?: unknown) => request(path + suffix, body);
  const review = { reviewId: randomUUID(), digest: "0".repeat(64) };
  const control = { expectedRevision: 1 }, turn = { clientRequestId: randomUUID(), prompt: "Sort these notes." };
  try {
    state.native = undefined;
    expect(await ask("")).toMatchObject({ status: 403, code: "PERSON_ONLY", cache: "no-store" });
    state.native = base;
    expect(await ask("")).toMatchObject({ status: 200, data: { tasks: [] } });
    expect(await ask("/helpers")).toMatchObject({ data: { helpers: expect.arrayContaining([expect.objectContaining({ id: "copilot", enabled: false })]) } });
    for (const suffix of ["/bad", "?cursor=1", id + "?cursor=01", id + "?cursor=1&cursor=2", id + "/live?cursor=0"])
      expect(await ask(suffix)).toMatchObject({ status: 400, code: "INPUT_INVALID" });
    for (const suffix of [id, id + "?cursor=0", id + "/live"])
      expect(await ask(suffix)).toMatchObject({ status: 404, code: "CHAT_NOT_FOUND" });
    for (const verb of ["review", "login", "status"])
      expect(await ask("/helpers/copilot/" + verb, review)).toMatchObject({ status: 403, code: "HELPER_DISABLED" });
    expect(await ask("", { ...turn, ...review, helperId: "copilot" })).toMatchObject({ status: 403, code: "HELPER_DISABLED" });
    expect(await ask("", { ...turn, ...review, helperId: "codex", prompt: "  " })).toMatchObject({ status: 400, code: "INPUT_INVALID" });
    for (const verb of ["turn", "resume", "close", "stop"]) {
      const body = { ...control, ...(verb === "turn" ? turn : verb === "resume" ? review : {}) };
      expect(await ask(id + "/" + verb, body)).toMatchObject({ status: 404, code: "CHAT_NOT_FOUND" });
      expect(await ask(id + "/" + verb, { ...body, extra: true })).toMatchObject({ status: 400, code: "INPUT_INVALID" });
    }
    expect(await ask("")).toMatchObject({ data: { tasks: [] } });
  } finally { await close(); }
}, LOADED_MS);

test("a saved helper chat can be paged and followed without launching the program", async () => {
  const { workspace, url, request, base, close } = await studio();
  const { principalId } = base, clientRequestId = randomUUID(), taskId = programId(principalId, clientRequestId);
  const agentId = "default", digest = sha256Hex("fixture");
  const person = { workspace, principalId, agentId, session: base.nativeCsrfToken!, check() {}, policy() {} };
  const chat: ProgramChat = { v: 1, taskId, principalId, agentId, helperId: "codex", sessionId: randomUUID(),
    version: "fixture", revision: 1, state: "closed", updatedAt: Date.now(),
    pin: { kind: "files", executable: { path: join(workspace, "absent"), sha256: digest } },
    submissions: [{ clientRequestId, revision: 1, bodyHash: digest }] };
  try {
    const session = writer(person, chat, digest);
    session.recordSystemPrompt("Personal helper chat");
    session.startTurn({ trigger: "user" });
    session.startStep();
    session.recordUserMessage("Summarize the note.");
    audit(session, { auditType: "PROGRAM_STOPPED", turn: 1, reason: "STOPPED" });
    session.endStep({ stopReason: "end_turn", usage: null });
    session.endTurn({ reason: "complete" });
    session.sealTurn();
    session.close({ reason: "finished" });
    mkdirSync(join(workspace, ".amc/program-chats"), { recursive: true });
    save(person, null, chat);
    const path = "program-chats/" + taskId;
    expect(await request(path + "?cursor=1")).toMatchObject({ status: 200, data: { events: [{ kind: "failure" }], nextCursor: 2 } });
    const live = await fetch(url + path + "/live");
    const reader = live.body!.getReader();
    try {
      expect(live.headers.get("content-type")).toContain("text/event-stream");
      expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: idle");
      // A person can follow in four pages. A fifth is asked to wait and does not end the others.
      const more = await Promise.all([1, 2, 3].map(() => fetch(url + path + "/live")));
      expect(more.map(page => page.status)).toEqual([200, 200, 200]);
      expect(await request(path + "/live")).toMatchObject({ status: 429, code: "BUSY", error: expect.stringContaining("Close a chat page") });
      await Promise.all(more.map(page => page.body!.cancel()));
    } finally { await reader.cancel(); }
  } finally { await close(); }
}, LOADED_MS);

test("only the direct owner sees saved server names, safe tool names and unreadable config notices", async () => {
  const { workspace, request, state, base, close } = await studio();
  const path = "mcp/servers";
  try {
    const dirs = scopedMcpDirs(workspace);
    const server = { command: process.execPath, args: ["private-argument"], id: "lookup" };
    writeScopedMcpConfig(dirs, "user", { schemaVersion: 1, server });
    writeScopedMcpConfig(dirs, "project", { schemaVersion: 1, server: { ...server, id: "search" },
      expectedCatalogDigest: "a".repeat(64), grants: [{ name: "find", actionClass: "READ_ONLY" }] });
    for (const name of ["broken", "bad name"]) writeFileSync(join(dirs.user, name + ".json"), "{", { mode: 0o600 });
    state.native = undefined;
    expect(await request(path)).toMatchObject({ status: 403 });
    for (const changes of [{ demo: true }, { principalId: "other" }, { executionAllowed: () => false },
      { admissionActor: { ...base.admissionActor, isAdmin: true } }, { admissionActor: { ...base.admissionActor, thisComputer: true as const } }]) {
      state.native = { ...base, ...changes };
      expect(await request(path)).toMatchObject({ status: 403 });
    }
    state.native = base;
    expect(await request(path, undefined, { forwarded: "for=127.0.0.1" })).toMatchObject({ status: 403 });
    const result = await request(path);
    expect(result).toMatchObject({ status: 200, cache: "no-store", data: {
      servers: expect.arrayContaining([expect.objectContaining({ id: "lookup", state: "unreviewed", tools: [] }),
        expect.objectContaining({ id: "search", state: "not-trusted", signatureValid: false, tools: ["find"], kinds: ["READ_ONLY"], runs: `${process.execPath} private-argument` })]),
      problems: expect.arrayContaining([expect.objectContaining({ id: "broken", reasonCode: "CONFIG_UNREADABLE" }),
        expect.objectContaining({ id: null, reasonCode: "CONFIG_UNREADABLE" })]) } });
    expect(JSON.stringify(await request(path, undefined, { forwarded: "for=127.0.0.1" }))).not.toContain("private-argument");
    state.current = false;
    expect(await request(path)).toMatchObject({ status: 401 });
  } finally { await close(); }
}, LOADED_MS);

test("a preset preview cannot authorize changed settings or survive a lost owner session", async () => {
  const { request, state, close } = await studio();
  const propose = (body: unknown) => request("agents/proposals", body);
  const input = { id: "note-review", description: "Read example notes" };
  try {
    state.owner = false;
    expect(await propose(input)).toMatchObject({ status: 403 });
    state.owner = true;
    expect(await propose({ ...input, tools: "workspace" })).toMatchObject({ status: 409, error: expect.stringContaining("overrides") });
    const preview = await propose(input);
    expect(preview).toMatchObject({ status: 200, data: { approved: false, preset: { ...input, tools: "none" } } });
    const { digest: approve } = preview.data as { digest: string };
    expect(await propose({ ...input, description: "Changed", approve })).toMatchObject({ status: 409 });
    state.current = false;
    expect(await propose({ ...input, approve })).toMatchObject({ status: 401 });
    state.current = true;
    expect(await propose({ ...input, approve })).toMatchObject({ status: 200, data: { approved: true } });
    expect(await propose(input)).toMatchObject({ status: 409, error: expect.stringContaining("already exists") });
  } finally { await close(); }
}, LOADED_MS);

test("only a direct chat owner can read the draft or copy its words, even with a valid task ID", async () => {
  const { workspace, request, state, base, close } = await studio();
  const { principalId } = base, clientRequestId = randomUUID(), taskId = nativeTaskId(principalId, clientRequestId);
  const path = "native-tasks/" + taskId, descriptors = new NativeTaskDescriptors(workspace);
  const session = new SessionService(workspace);
  const agentId = "default", now = Date.now();
  try {
    session.open({ agentId, harnessVersion: "draft", compositionDigest: sha256Hex("draft"), policyDigest: sha256Hex("policy") });
    session.startTurn({ trigger: "user" });
    session.recordUserMessage("Summarize the note.");
    session.startStep();
    session.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "Review on Tuesday.", stopReason: "end_turn" });
    session.endStep({ stopReason: "end_turn", usage: null });
    session.endTurn({ reason: "complete" });
    session.sealTurn();
    session.close({ reason: "finished" });
    const descriptor = { kind: "amc/studio-native-task/v1", taskId, principalId, agentId, demo: false,
      sessionId: session.sessionId, provider: "stub", model: null, tools: "none", toolsDigest: null, maxSteps: 2, maxTokens: 64,
      createdAt: now, updatedAt: now, revision: 1, pendingTurn: false, closed: true,
      submissions: [{ clientRequestId, bodyHash: sha256Hex("fixture"), revision: 1 }] } as const;
    descriptors.lock(() => descriptors.write({ ...descriptor, submissions: [...descriptor.submissions] }));
    for (const action of ["draft", "next"]) {
      expect(await request(path + "/" + action, {})).toMatchObject({ status: 405 });
      expect(await request(path + "/" + action, undefined, { "x-forwarded-host": "invalid" })).toMatchObject({ status: 403, code: "CHAT_PRIVATE" });
      state.native = { ...base, executionAllowed: () => false };
      expect(await request("native-tasks/" + "0".repeat(64) + "/" + action)).toMatchObject({ status: 404, code: "CHAT_UNKNOWN" });
      state.native = base;
    }
    expect(await request(path + "/draft")).toMatchObject({ status: 200, data: { firstQuestion: "Summarize the note.",
      lastAnswer: "Review on Tuesday.", answerSha256: sha256Hex("Review on Tuesday.") } });
    expect(await request(path + "/next")).toMatchObject({ status: 200 });
    expect(await request(path + "/timeline")).toMatchObject({ status: 200, data: { taskId, eventCount: expect.any(Number) } });
    const fork = { expectedRevision: 1, clientRequestId: randomUUID(), words: true, replaces: true };
    expect(await request(path + "/fork", fork, { forwarded: "for=127.0.0.1" })).toMatchObject({ status: 403, code: "CHAT_PRIVATE" });
    expect(await request(path + "/title", { title: "Appointment" })).toMatchObject({ status: 200, data: { title: "Appointment" } });
    expect(await request(path + "/timeline", {})).toMatchObject({ status: 405 });
    state.native = { ...base, executionAllowed: () => false };
    expect(await request(path + "/next")).toMatchObject({ status: 200, data: null });
    for (const [action, body] of Object.entries({ fork, turn: { expectedRevision: 1, clientRequestId: randomUUID(), prompt: "Again" },
      steer: { text: "Shorter", expectedRevision: 1 }, resume: { expectedRevision: 1 } }))
      expect(await request(path + "/" + action, body)).toMatchObject({ status: 403, code: "NATIVE_READ_ONLY" });
    state.current = false;
    expect(await request(path + "/draft")).toMatchObject({ status: 401 });
    expect(await request(path + "/timeline")).toMatchObject({ status: 401 });
    state.current = true;
    const pending = { ...descriptor, sessionId: null, pendingTurn: true, closed: false, submissions: [...descriptor.submissions] };
    descriptors.lock(() => descriptors.write(pending));
    expect(await request(path + "/draft")).toMatchObject({ status: 409, code: "CHAT_UNREADABLE" });
    expect(await request(path + "/timeline")).toMatchObject({ status: 200, data: { review: "not-started", events: [] } });
  } finally { await close(); }
}, LOADED_MS);
