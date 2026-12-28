import { spawn } from "node:child_process";
import { once } from "node:events";
import { listUsers } from "../src/auth/authApi.js";
import { chatNumber } from "./helpers/aboutYouChat.js";
import { openLedger } from "../src/ledger/ledger.js";
import { imageInput } from "./fixtures/nativeAcpImageRuntime.js";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test } from "vitest";
import { canonicalToolSchemaBytes } from "../src/llm/request/requestSpec.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { SessionService } from "../src/session/sessionService.js";
import { chatsOperations } from "../src/studio/chatsOpenapi.js";
import { nativeTaskEndpoints, nativeTaskSchemas } from "../src/studio/nativeTaskOpenapi.js";
import { NativeTaskDescriptors } from "../src/studio/nativeTaskDescriptors.js";
import type { NativeTaskView } from "../src/studio/nativeTaskTypes.js";
import { loadVerifiedToolsConfigSnapshot, signToolsConfig, toolsConfigPath } from "../src/toolhub/toolhubValidators.js";
import { sha256Hex } from "../src/utils/hash.js";
import { appendFileSync } from "node:fs";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { lmStudioStandIn } from "./helpers/lmStudioStandIn.js";
import { publicTaskHttpFixture, type PublicTaskFixture } from "./helpers/publicTaskHttpFixture.js";

/** A chat of the terminal on the page, and a chat that goes on with all of its steps: the built Studio and a model on this machine. */
let f: PublicTaskFixture | undefined;
afterEach(async () => { await f?.close(); f = undefined; }, 60_000);
const start = async (options: { alone?: boolean }): Promise<PublicTaskFixture> => { clearAgentMarkersForTest(); return f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, ...options }); };

const LONG = "line of a long file\n".repeat(4_000);
/** What `amc chat` leaves behind: a question, a request to the model, a step with a long result, and the answer. */
function terminalChat(workspace: string, more: { readonly provider?: string; readonly open?: boolean } = {}): { readonly id: string; readonly session: SessionService } {
  const session = new SessionService(workspace, openSessionEventStore(workspace)), provider = more.provider ?? "lmstudio";
  session.open({ agentId: "default", harnessVersion: "terminal", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") });
  const prompt = session.recordSystemPrompt("You help.");
  session.startTurn({ trigger: "user" }); const question = session.recordUserMessage("What stands in the long file?"); session.startStep();
  session.recordRequestHeader({ providerId: provider, model: "fixture", encoderId: "openai-chat", encoderVersion: 3, params: { max_tokens: 20 }, systemPromptEventId: prompt.eventId,
    toolSchema: session.recordToolSchema(canonicalToolSchemaBytes(["bash", "fs.read"].map(name => ({ name, description: name, parameters: { type: "object" } })))), projectionCutoffEventId: question.eventId, projectionDigest: sha256Hex("projection"), sourceEventIds: [], requestBytes: Buffer.from("{}") });
  session.recordToolCall({ toolCallId: "read-1", toolName: "bash", args: '{"command":"cat long.txt"}', dispatch: "native", parentToken: null });
  session.recordToolResult({ toolCallId: "read-1", content: LONG, outcome: "OK", exitCode: 0, timedOut: false, denied: false });
  session.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "The same line many times.", stopReason: "end_turn" });
  session.endStep({ stopReason: "end_turn", usage: null }); session.endTurn({ reason: "complete" }); session.sealTurn();
  const id = session.sessionId!;
  if (!more.open) session.releaseWithoutClosing();
  return { id, session };
}
const TERMINAL = "/api/v1/chats/terminal", AGENT = "?agentId=default";
const listed = async (at: PublicTaskFixture, identity = "owner"): Promise<{ chats: { number: string; name: string }[]; notes: string[] }> => (await at.request(TERMINAL + AGENT, { identity })).body.data;
const goOn = (at: PublicTaskFixture, id: string, clientRequestId = randomUUID(), identity = "owner") => at.request(`${TERMINAL}/${id}/go-on${AGENT}`, { identity, body: { clientRequestId } });
const kinds = async (at: PublicTaskFixture, id: string): Promise<string[]> => (await at.poll(id)).events.map(event => event.kind);

describe("chats of the terminal on the page", { timeout: 420_000 }, () => {
  test.each([false, true])("a whole copy keeps the open question only after the writer exits (new tools %s)", async newTools => {
    const at = await start({ alone: true });
    // Studio and the new chat both check the actual writer of the signed record.
    const writer = spawn(process.execPath, ["--input-type=module", "-e", `
      import { SessionService } from "./dist/session/sessionService.js";
      const chat = new SessionService(process.argv[1]);
      chat.open({ agentId: "default", harnessVersion: "chat", compositionDigest: "a".repeat(64), policyDigest: "b".repeat(64) });
      chat.startTurn({ trigger: "user" });
      chat.recordUserMessage("What stands in the long file?");
      chat.startStep();
      chat.recordAssistantBlock({ blockIndex: 0, blockKind: "text", stopReason: "end_turn", content: "A repeated line." });
      chat.endStep({ stopReason: "end_turn", usage: null });
      chat.endTurn({ reason: "complete" });
      chat.sealTurn();
      chat.startTurn({ trigger: "user" });
      chat.recordUserMessage("What is the last line?");
      process.send(chat.sessionId);
      process.stdin.on("end", () => process.exit(0)).resume();
    `, at.workspace], { stdio: ["pipe", "ignore", "inherit", "ipc"] });
    const input = writer.stdin!, exited = once(writer, "exit");
    try {
      const [id] = await Promise.race([once(writer, "message"), exited]);
      if (typeof id !== "string") throw new Error("The writer stopped before sending its chat number.");
      const store = new NativeTaskDescriptors(at.workspace);
      const parent = chatNumber(at.workspace, id, listUsers(at.workspace)[0]!.userId, {
        tools: "workspace", toolsDigest: at.operator.toolsDigest, toolNames: ["bash"]
      });
      if (newTools) {
        appendFileSync(toolsConfigPath(at.workspace), "\n# current rules\n");
        signToolsConfig(at.workspace);
      }
      const copy = () => at.request(at.taskPath(parent, "fork"), { body: { clientRequestId: randomUUID(),
        expectedRevision: 1, whole: true, ...(newTools ? { newTools: true, replaces: true } : {}) } });
      expect(await copy()).toMatchObject({ status: 409, body: { code: "NATIVE_TURN_BUSY" } });
      expect(store.list(true).map(row => row.taskId)).toEqual([parent]);
      input.end();
      await exited;
      const response = await copy();
      expect(response.status, JSON.stringify(response.body)).toBe(202);
      const child = response.body.data as NativeTaskView;
      expect((await at.poll(child.taskId)).events.filter(event => event.kind === "user").map(event => event.text))
        .toEqual(["What stands in the long file?", "What is the last line?"]);
      if (newTools) {
        expect(store.read(parent)?.continuedBy).toBe(child.taskId);
        expect(store.read(child.taskId)?.toolsDigest).toBe(loadVerifiedToolsConfigSnapshot(at.workspace).digestSha256);
      }
    } finally {
      if (!input.writableEnded) input.end();
      await exited;
    }
  });

  test("a changed record stops listing, searching and continuing a terminal chat", async () => {
    const at = await start({ alone: true }), { id } = terminalChat(at.workspace);
    expect((await listed(at)).chats[0]?.number).toBe(id);
    const ledger = openLedger(at.workspace);
    try {
      for (const name of ["protect_evidence_immutable", "no_update_evidence"]) ledger.db.exec(`DROP TRIGGER IF EXISTS ${name}`);
      expect(ledger.db.prepare("UPDATE evidence_events SET writer_sig = 'changed' WHERE session_id = ? AND event_type = 'user/message'").run(id).changes).toBe(1);
    } finally { ledger.close(); }
    for (const response of [await at.request(TERMINAL + AGENT), await at.request("/api/v1/chats/search" + AGENT, { body: { words: "long file" } }), await goOn(at, id)]) {
      expect(response).toMatchObject({ status: 409, body: { code: "NATIVE_TAMPERED", error: expect.stringContaining("amc session check") } });
      expect(JSON.stringify(response.body)).not.toContain("What stands in the long file?");
    }
  });

  test.each(["terminal", "page", "removed"])("going on from the terminal or page with an unanswered picture (%s)", async source => {
    const at = await start({ alone: true }), { id, session } = terminalChat(at.workspace, { provider: "stub", open: true });
    const image = imageInput();
    session.startTurn({ trigger: "user" });
    session.recordUserMessage("What is this?");
    session.recordUserAttachment({ kind: "image", filename: image.filename, mimeType: image.mediaType, content: image.bytes });
    session.endTurn({ reason: "complete" });
    session.sealTurn();
    session.releaseWithoutClosing();
    const parent = source === "terminal" ? null : chatNumber(at.workspace, id, listUsers(at.workspace)[0]!.userId);
    const store = new NativeTaskDescriptors(at.workspace);
    if (source === "removed") {
      const message = at.history(id).events.find(row => row.event_type === "user/message")!;
      const ledger = openLedger(at.workspace);
      try { ledger.pruneEventPayloadColumns([message.id], Date.now()); } finally { ledger.close(); }
    }
    const response = parent === null ? await goOn(at, id) : await at.request(at.taskPath(parent, "fork"), {
      body: { clientRequestId: randomUUID(), expectedRevision: 1, whole: true }
    });
    if (source === "removed") {
      expect(response).toMatchObject({ status: 409, body: { code: "NATIVE_FORK_TAMPERED" } });
      expect(store.list(true).map(row => row.taskId)).toEqual([parent]);
      return;
    }
    expect(response.status, JSON.stringify(response.body)).toBe(202);
    const copy = response.body.data as NativeTaskView;
    expect(copy.state).toBe("idle");
    if (parent !== null) expect(store.read(copy.taskId)?.forkedFrom).toMatchObject({ taskId: parent, stepsStay: true });
    const rows = at.history(copy.sessionId!).events;
    expect(rows.filter(row => row.event_type === "user/message")).toHaveLength(2);
    expect(rows.some(row => row.event_type === "tool/call" || row.event_type === "user/attachment")).toBe(false);
  });

  test("a person alone reads one and goes on in it with all of its steps", async () => {
    const at = await start({ alone: true }), model = await lmStudioStandIn();
    try {
      const { id } = terminalChat(at.workspace);
      expect(await listed(at)).toEqual({ notes: [], chats: [expect.objectContaining({ number: id, name: "What stands in the long file?", messages: 1, state: "open", ai: { provider: "lmstudio", model: "fixture" } })] });
      const read = await at.request(`${TERMINAL}/${id}${AGENT}`);
      expect(read.body.data).toMatchObject({ chat: { number: id }, droppedEvents: 0 });
      expect(read.body.data.events.map(({ kind }: { kind: string }) => kind)).toEqual(["user", "tool", "tool-update", "assistant"]);

      const search = async (): Promise<unknown> => (await at.request(`/api/v1/chats/search${AGENT}`, { body: { words: "same line many" } })).body.data;
      expect(await search()).toMatchObject({ hits: [{ number: id, name: "What stands in the long file?", line: "The same line many times." }], unread: 0 });

      const press = randomUUID(), made = await goOn(at, id, press), task = made.body.data as NativeTaskView;
      expect(made.status, JSON.stringify(made.body)).toBe(202);
      expect(task).toMatchObject({ state: "idle", provider: "lmstudio", model: "fixture", tools: "workspace", revision: 1, error: null });
      expect(await kinds(at, task.taskId)).toEqual(["user", "tool", "tool-update", "assistant"]);
      // The record of the copy names the chat of the terminal, which leaves the list. A second press makes no second copy.
      expect(JSON.parse(at.history(task.sessionId!).events[0]!.meta_json).parentSession.sessionId).toBe(id);
      expect((await listed(at)).chats).toEqual([]);
      expect((await goOn(at, id, press)).body.data.taskId).toBe(task.taskId);
      expect(await goOn(at, id)).toMatchObject({ status: 404 });
      expect(await search()).toMatchObject({ hits: [{ number: task.taskId }] });

      // The model gets the step with the short form of the long result, which is all that it saw in the terminal.
      const asked = model.next(), sent = await at.request(at.taskPath(task.taskId, "turn"), { body: { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "And the last line?" } });
      expect(sent.status, JSON.stringify(sent.body)).toBe(202);
      const request = await asked, heard = JSON.stringify(request.body.messages);
      for (const words of ["What stands in the long file?", "cat long.txt", "line of a long file", "The same line many times.", "And the last line?"]) expect(heard).toContain(words);
      expect(heard.length).toBeLessThan(LONG.length / 2);
      request.finish("The same again.");
      expect(await at.settle(task.taskId)).toMatchObject({ state: "idle", turnEndReason: "complete" });

      // The signed rules change. The chat stops there for good, a copy of it too, until the person takes the tools of today.
      const before = loadVerifiedToolsConfigSnapshot(at.workspace).digestSha256;
      appendFileSync(toolsConfigPath(at.workspace), "\n# changed\n"); signToolsConfig(at.workspace);
      const now = loadVerifiedToolsConfigSnapshot(at.workspace).digestSha256;
      expect(now).not.toBe(before);
      const copy = (more: object) => at.request(at.taskPath(task.taskId, "fork"), { body: { clientRequestId: randomUUID(), expectedRevision: 2, whole: true, ...more } });
      expect(await copy({})).toMatchObject({ status: 409, body: { code: "NATIVE_SCOPE_CHANGED" } });
      expect(await copy({ upTo: 1 })).toMatchObject({ status: 400 });
      expect(await copy({ newTools: true, asked: true })).toMatchObject({ status: 409, body: { code: "NATIVE_NOTHING_ASKED" } });
      const next = await copy({ newTools: true, replaces: true });
      expect(next.status, JSON.stringify(next.body)).toBe(202);
      const child = new NativeTaskDescriptors(at.workspace).read(next.body.data.taskId as string)!;
      expect(child).toMatchObject({ toolsDigest: now, forkedFrom: { taskId: task.taskId, toolsDigest: before } });
      expect(await kinds(at, child.taskId)).toEqual(["user", "tool", "tool-update", "assistant", "user", "assistant"]);
      expect((await at.poll(task.taskId)).task.continuedBy).toBe(child.taskId);
      // It takes the place of the old chat, so the chat of the terminal stays away.
      expect((await listed(at)).chats).toEqual([]);
    } finally { model.close(); }
  });

  test("a chat that is open in a terminal, was cut off, or has an AI of the terminal only is not copied", async () => {
    const at = await start({ alone: true }), { id, session } = terminalChat(at.workspace, { open: true });
    expect(await goOn(at, id)).toMatchObject({ status: 409, body: { error: "This chat is open in a terminal. End it there, then go on here." } });
    session.releaseWithoutClosing();
    const other = terminalChat(at.workspace, { provider: "somewhere" });
    expect(await goOn(at, other.id)).toMatchObject({ status: 409, body: { error: "The AI of this chat works only in the terminal." } });
    expect((await listed(at)).chats).toHaveLength(2);
    expect(await at.request(`${TERMINAL}/${id}/go-on${AGENT}`, { body: {} })).toMatchObject({ status: 400 });
    expect(new NativeTaskDescriptors(at.workspace).list(true)).toEqual([]);
  });

  test("with several accounts nobody gets one on the page, also not an owner", async () => {
    const at = await start({}), { id } = terminalChat(at.workspace);
    for (const identity of ["owner", "other"]) {
      expect(await listed(at, identity)).toEqual({ chats: [], notes: ["The record of a terminal chat does not say who wrote it. With several accounts these chats stand only in the terminal."] });
      expect(await at.request(`${TERMINAL}/${id}${AGENT}`, { identity })).toMatchObject({ status: 404 });
      expect(await goOn(at, id, randomUUID(), identity)).toMatchObject({ status: 404 });
    }
    expect(JSON.stringify((await at.request(`${TERMINAL}/${id}${AGENT}`)).body)).not.toContain("long file");
    expect(new NativeTaskDescriptors(at.workspace).list(true)).toEqual([]);
  });
});

test.each([false, true])("a command question keeps the tools of the folder or signed setup (setup %s)", async fixed => {
  const at = await start({ alone: true });
  const { initToolsConfig } = await import("../src/toolhub/toolhubValidators.js");
  const { startingToolsConfig } = await import("../src/setup/startingRules.js");
  const { readPresets, savePresets, presetCompositionDigest } = await import("../src/presets/agentPresets.js");
  initToolsConfig(at.workspace, startingToolsConfig());
  const toolsDigest = loadVerifiedToolsConfigSnapshot(at.workspace).digestSha256!;
  const name = "reader", toolNames = ["ask_user", "fs.read"];
  savePresets(at.workspace, [{ id: name, description: "Read notes", providerId: "stub", model: "stub", tools: "workspace", toolMode: "native", approveTools: "WRITE_HIGH", toolNames, toolsDigest }]);
  const list = readPresets(at.workspace);
  if (!list.ok) throw new Error("Expected signed presets");
  const setup = { name, fingerprint: presetCompositionDigest(list.presets[0]!) };
  const prompt = JSON.stringify({ tool: "ask_user", arguments: { command: "make check", question: "Check the folder" } });
  const made = await at.request("/api/v1/native-tasks", { body: { ...at.input(prompt), tools: "workspace", toolsDigest, ...(fixed ? { setup } : {}) } });
  expect(made.status, JSON.stringify(made.body)).toBe(202);
  const parent = await at.settle(made.body.data.taskId as string);
  expect(parent).toMatchObject({ state: "idle", handed: { kind: "question", questions: [{ command: "make check" }] } });
  const copy = await at.request(at.taskPath(parent.taskId, "fork"), { body: { clientRequestId: randomUUID(), expectedRevision: parent.revision,
    whole: true, newTools: true, asked: true } });
  expect(copy).toMatchObject({ status: 409, body: { code: fixed ? "NATIVE_SETUP_TOOLS_CHANGED" : "NATIVE_STILL_CLOSED" } });
}, 120_000);

test("a signed setup keeps helpers at the level of the chat", async () => {
  const at = await start({ alone: true });
  const { readPresets, savePresets, presetCompositionDigest } = await import("../src/presets/agentPresets.js");
  const name = "team";
  savePresets(at.workspace, [{ id: name, description: "Read with helpers", providerId: "stub", model: "stub",
    tools: "workspace", toolMode: "native", approvalMode: "default", delegate: { enabled: true } }]);
  const list = readPresets(at.workspace);
  if (!list.ok) throw new Error("Expected signed presets");
  const setup = { name, fingerprint: presetCompositionDigest(list.presets[0]!) };
  const result = await at.request("/api/v1/native-tasks", { body: { ...at.input("Compare the notes"), setup,
    tools: "workspace", toolsDigest: loadVerifiedToolsConfigSnapshot(at.workspace).digestSha256!, settings: { "chat.helpers.effort": "high" } } });
  expect(result).toMatchObject({ status: 409, body: { code: "NATIVE_SETUP_LOOSER" } });
  expect(JSON.stringify(result.body)).toContain("How hard helpers think");
  expect(new NativeTaskDescriptors(at.workspace).list(true)).toEqual([]);
});

test("the public chat API describes a record refusal before reading, searching or continuing", () => {
  const paths = chatsOperations();
  for (const [path, method] of [[TERMINAL, "get"], [TERMINAL + "/{session}/go-on", "post"], ["/api/v1/chats/search", "post"]] as const) {
    expect(paths[path]?.[method]?.responses).toHaveProperty("409");
  }
  expect(paths[TERMINAL + "/{session}/go-on"]?.post?.responses).toHaveProperty("202");
});

test("the public chat API distinguishes asking for all steps from seeing which ones stayed behind", () => {
  expect(nativeTaskEndpoints()["/api/v1/native-tasks/{taskId}/fork"]?.post?.responses).toHaveProperty("202");
  const schemas = nativeTaskSchemas();
  expect(schemas.NativeTaskFork).toMatchObject({ properties: { whole: { const: true }, words: { const: true }, stepsStay: { const: true }, newTools: { const: true } } });
  expect(schemas.NativeTask).toMatchObject({ properties: { stepsStayed: { const: true } } });
  expect(schemas.NativeTask).not.toMatchObject({ required: expect.arrayContaining(["stepsStayed"]) });
});
