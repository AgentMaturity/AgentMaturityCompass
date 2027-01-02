import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { programStudio } from "../programHarness.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import * as child from "../../src/acp/client/helperProcess.js";
import * as helpers from "../../src/acp/client/helpers.js";
import { helperEnv } from "../../src/acp/client/helperMac.js";
import { helperFailures } from "../../src/llm/aiFailures.js";
import { reviewMcpExecutable } from "../../src/mcp/mcpExecutablePin.js";
import { SessionService } from "../../src/session/sessionService.js";
import { authenticatedHistory } from "../../src/studio/nativeTaskProjection.js";
import { programId, save, writer, type ProgramChat } from "../../src/studio/programHistory.js";
import { endProgramChats, superviseProgram } from "../../src/studio/programTasks.js";

const LOADED_MS = 120_000;
afterEach(cleanupGovernanceFixtures);

async function fixture() {
  const studio = await programStudio();
  // Advertise only the harness child. The real Mac app and its signature check
  // are outside this test. Re-pin the fixture file at every installation check.
  const enabled = helpers.enabledHelper;
  vi.spyOn(helpers, "enabledHelper").mockImplementation(id => id === "codex" ? helpers.helpers[0] : enabled(id));
  vi.spyOn(helpers, "installation").mockImplementation(() => {
    const pin = reviewMcpExecutable({ command: studio.path, cwd: "/", args: [], env: helperEnv(studio.home) }, false);
    return pin.kind === "files" ? pin : null;
  });
  const inputs: unknown[] = [];
  const version = vi.spyOn(child, "signedInVersion").mockResolvedValue("1.2.3");
  vi.spyOn(child, "answer").mockImplementation(async ({ signal }, question) => {
    const lines = JSON.parse(question.prepared.toBytes().toString("utf8"));
    inputs.push(lines);
    question.sent();
    const prompt = lines.at(-1).text;
    if (prompt === "hold") {
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      throw new child.ProgramFailure("STOPPED");
    }
    const frames = [
      { type: "thread.started", thread_id: "fixture" },
      { type: "turn.started" },
      { type: "item.completed", item: { id: "1", type: prompt === "action" ? "file_change" : "agent_message",
        text: prompt === "action" ? "private details" : "One\u202e answer." } },
      { type: "turn.completed", usage: { input_tokens: 8, cached_input_tokens: 2, output_tokens: 3 } },
    ];
    return { text: frames.map(frame => JSON.stringify(frame)).join("\n") + "\n", retained: false };
  });
  const review = async () => {
    const digest = helpers.installation()!.executable.sha256;
    const result = await studio.call("/helpers/codex/review", { digest });
    expect(result).toMatchObject({ status: 200, data: { reviewId: expect.any(String) } });
    return { reviewId: String(result.data.reviewId), digest: String(result.data.digest) };
  };
  const start = async (prompt: string) => ({
    ...await review(), clientRequestId: randomUUID(), helperId: "codex", prompt,
  });
  const waitFor = async (path: string, state: string) => {
    await vi.waitFor(async () => {
      expect(await studio.call(path)).toMatchObject({ status: 200, data: { task: { state } } });
    }, { timeout: LOADED_MS / 2 });
  };
  return { ...studio, review, start, waitFor, inputs, version };
}

test("review binds the installed file and a live local owner before any program starts", async () => {
  const s = await fixture();
  try {
    const { call, current, person } = s;
    expect(await call("")).toMatchObject({ status: 200, data: { tasks: [] } });
    expect(await call("", undefined, { "x-api-key": "fixture" })).toMatchObject({ status: 403 });
    current.writable = false;
    expect(await call("")).toMatchObject({ status: 403 });
    current.writable = true;
    current.auth = { ...person, roles: new Set(["OPERATOR"]) };
    expect(await call("")).toMatchObject({ status: 403, code: "PERSON_ONLY" });
    current.auth = person;
    const path = "/helpers/codex/review";
    expect(await call(path, { digest: "0".repeat(64) })).toMatchObject({ status: 409, code: "PROGRAM_CHANGED" });
    const digest = helpers.installation()!.executable.sha256;
    vi.stubEnv("AMC_NO_SIGN", "1");
    expect(await call(path, { digest })).toMatchObject({ status: 403, code: "POLICY_BLOCKED" });
    vi.stubEnv("AMC_NO_SIGN", "0");
    const start = await s.start("never sent");
    appendFileSync(s.path, "an update");
    expect(helpers.installation()).toMatchObject({ kind: "files" });
    expect(await call("", start)).toMatchObject({ status: 409, code: "PROGRAM_CHANGED" });
    expect(s.version).not.toHaveBeenCalled();
    expect(s.inputs).toHaveLength(0);
    expect(await call("")).toMatchObject({ data: { tasks: [] } });
  } finally {
    await endProgramChats(s.workspace);
    await s.close();
  }
}, LOADED_MS);

test("retry is idempotent, a new session needs review, and only the owner can read the sealed answer", async () => {
  const s = await fixture();
  try {
    const { call } = s;
    const start = await s.start("First");
    const opened = await call("", start);
    expect(opened).toMatchObject({ status: 202, data: { state: "running", revision: 1 } });
    const id = String(opened.data.taskId), path = "/" + id;
    await s.waitFor(path, "ready");
    expect((await call("", start)).data).toEqual(opened.data);
    expect(await call("", { ...start, prompt: "changed" })).toMatchObject({ status: 409, code: "CHAT_CHANGED" });
    expect(await call(path + "?cursor=1")).toMatchObject({
      data: { nextCursor: 2, events: [{ kind: "answer", cursor: 2, text: "One answer." }] },
    });
    const live = await fetch(s.base + path + "/live");
    expect(live.status).toBe(200);
    await live.body?.cancel();
    await endProgramChats(s.workspace);
    expect(await call("")).toMatchObject({ data: { tasks: [{ taskId: id, state: "stopped" }] } });
    const next = { clientRequestId: randomUUID(), prompt: "Second", expectedRevision: 1 };
    expect(await call(path + "/turn", next)).toMatchObject({ status: 409, code: "CHAT_CHANGED" });
    const decision = await s.review();
    expect(await call(path + "/resume", { ...decision, expectedRevision: 1 })).toMatchObject({ data: { state: "ready" } });
    expect(s.inputs).toHaveLength(1);
    expect(await call(path + "/turn", next)).toMatchObject({ status: 202, data: { revision: 2 } });
    await s.waitFor(path, "ready");
    const first = { role: "user", text: start.prompt };
    expect(s.inputs).toEqual([[first], [first, { role: "assistant", text: "One\u202e answer." }, { role: "user", text: next.prompt }]]);
    expect(await call(path + "/close", { expectedRevision: 1 })).toMatchObject({ status: 409, code: "CHAT_CHANGED" });
    for (let i = 0; i < 2; i++) {
      expect(await call(path + "/close", { expectedRevision: 2 })).toMatchObject({ data: { state: "closed" } });
    }
    expect(await call(path + "/stop", { expectedRevision: 2 })).toMatchObject({ status: 409, code: "CHAT_CHANGED" });
    const file = join(s.workspace, ".amc", "program-chats", id + ".json");
    const envelope = JSON.parse(readFileSync(file, "utf8"));
    const rows = authenticatedHistory(s.workspace, envelope.descriptor.sessionId, "default").events;
    expect(rows.filter(row => row.event_type === "session/close")).toHaveLength(1);
    expect(rows.some(row => JSON.parse(row.meta_json).reviewDigest === decision.digest)).toBe(true);
    s.current.auth = { ...s.person, userId: s.alice.userId };
    expect(await call(path)).toMatchObject({ status: 404, code: "CHAT_NOT_FOUND" });
    expect(await call("")).toMatchObject({ data: { tasks: [] } });
    s.current.auth = s.person;
    writeFileSync(file, JSON.stringify({ ...envelope, signature: "changed" }));
    expect(await call(path)).toMatchObject({ status: 409, code: "HISTORY_UNAVAILABLE" });
  } finally {
    await endProgramChats(s.workspace);
    await s.close();
  }
}, LOADED_MS);

test("a reported action is refused and an open question blocks other turns until stopped", async () => {
  const s = await fixture();
  try {
    const opened = await s.call("", await s.start("action"));
    expect(opened.status).toBe(202);
    const path = "/" + opened.data.taskId;
    await s.waitFor(path, "stopped");
    const refused = await s.call(path);
    expect(refused.data.events.map((row: { kind: string }) => row.kind)).toEqual(["question", "refusal", "failure"]);
    expect(JSON.stringify(refused.data)).not.toContain("private details");
    const waiting = await s.call("", await s.start("hold"));
    expect(waiting.status).toBe(202);
    const active = "/" + waiting.data.taskId;
    expect((await s.call("")).data.tasks.map((row: { state: string }) => row.state)).toEqual(["running", "stopped"]);
    const revision = { expectedRevision: 1 };
    expect(await s.call(active + "/turn", { ...revision, prompt: "late", clientRequestId: randomUUID() }))
      .toMatchObject({ status: 409, code: "CHAT_BUSY" });
    expect(await s.call(active + "/resume", { ...revision, ...await s.review() }))
      .toMatchObject({ status: 409, code: "CHAT_BUSY" });
    expect(await s.call(active + "/stop", revision)).toMatchObject({ data: { state: "stopped" } });
    expect((await s.call(active)).data.events.at(-1)).toMatchObject({ kind: "failure" });
  } finally {
    await endProgramChats(s.workspace);
    await s.close();
  }
}, LOADED_MS);

test("an answer that AMC could not record is not shown, and the chat stops", async () => {
  const s = await fixture();
  try {
    vi.spyOn(SessionService.prototype, "recordRequestOutcome").mockImplementationOnce(() => { throw new Error("disk full"); });
    const opened = await s.call("", await s.start("First"));
    expect(opened.status).toBe(202);
    const path = "/" + opened.data.taskId;
    await s.waitFor(path, "stopped");
    const events = (await s.call(path)).data.events as { kind: string; text: string }[];
    expect(events.map(row => row.kind)).toEqual(["question", "failure"]);
    expect(events[1]!.text).toBe(helperFailures.RECORD_FAILED);
    expect(JSON.stringify(events)).not.toContain("One answer.");
    expect(await s.call(path + "/turn", { expectedRevision: 1, prompt: "Next", clientRequestId: randomUUID() }))
      .toMatchObject({ status: 409, code: "CHAT_CHANGED" });
    expect(s.inputs).toHaveLength(1);
  } finally {
    await endProgramChats(s.workspace);
    await s.close();
  }
}, LOADED_MS);

test("a question left open by an ended AMC warns about usage until the owner stops it for the record", async () => {
  const s = await fixture();
  try {
    const { workspace } = s, principalId = "session:LOCAL_USER:" + s.person.userId, clientRequestId = randomUUID();
    const digest = "0".repeat(64), taskId = programId(principalId, clientRequestId);
    const person = { workspace, principalId, agentId: "default", session: "ended", check() {}, policy() {} };
    const chat: ProgramChat = { v: 1, taskId, principalId, agentId: "default", helperId: "codex", sessionId: randomUUID(),
      version: "1.2.3", revision: 1, state: "running", updatedAt: 0, pin: helpers.installation()!,
      submissions: [{ clientRequestId, revision: 1, bodyHash: digest }] };
    const service = writer(person, chat, digest);
    service.recordSystemPrompt("Personal helper chat");
    service.startTurn({ trigger: "user" });
    service.startStep();
    service.recordUserMessage("Left open");
    // The writer's own end is recovered elsewhere. Here the record only lacks AMC's word on how the question ended.
    service.endStep({ stopReason: "error", usage: null });
    service.endTurn({ reason: "error" });
    service.sealTurn();
    service.releaseWithoutClosing();
    mkdirSync(join(workspace, ".amc", "program-chats"), { recursive: true });
    save(person, null, chat);

    const path = "/" + taskId;
    expect(await s.call(path)).toMatchObject({ data: { task: { state: "stopped" }, events: [
      { kind: "question", text: "Left open" }, { kind: "failure", text: expect.stringContaining("Check your usage") }] } });
    expect(await s.call(path + "/turn", { expectedRevision: 1, prompt: "Next", clientRequestId: randomUUID() }))
      .toMatchObject({ status: 409, code: "CHAT_BUSY" });
    const stops = () => authenticatedHistory(workspace, chat.sessionId, "default").events
      .map(row => JSON.parse(row.meta_json)).filter(meta => meta.auditType === "PROGRAM_STOPPED");
    expect(stops()).toHaveLength(0);
    for (let i = 0; i < 2; i++) {
      expect(await s.call(path + "/stop", { expectedRevision: 1 })).toMatchObject({ status: 200, data: { state: "stopped" } });
    }
    // AMC does not know if the question was sent, and the record says so.
    expect(stops()).toEqual([expect.objectContaining({ turn: 1, reason: "STOPPED", promptSent: null, answerSha256: null })]);
    expect((await s.call(path)).data.events).toMatchObject([{ kind: "question" }, { kind: "failure", text: helperFailures.STOPPED }]);
    expect(s.inputs).toHaveLength(0);
  } finally {
    await endProgramChats(s.workspace);
    await s.close();
  }
}, LOADED_MS);

test("program supervision caps concurrent jobs and shuts down just the selected workspace", async () => {
  const a = randomUUID(), b = randomUUID();
  const controllers = Array.from({ length: 8 }, () => new AbortController());
  const jobs = controllers.map((controller, index) => superviseProgram(index === 0 ? a : b, controller,
    () => new Promise<void>(resolve => controller.signal.addEventListener("abort", () => resolve(), { once: true }))));
  try {
    const start = vi.fn(async () => "started");
    await expect(superviseProgram(b, new AbortController(), start)).rejects.toMatchObject({ status: 429, code: "BUSY" });
    expect(start).not.toHaveBeenCalled();
    await endProgramChats(a);
    expect(controllers.map(c => c.signal.aborted)).toEqual([true, false, false, false, false, false, false, false]);
    await expect(superviseProgram(b, new AbortController(), start)).resolves.toBe("started");
  } finally {
    await endProgramChats(a);
    await endProgramChats(b);
    await Promise.all(jobs);
  }
});
