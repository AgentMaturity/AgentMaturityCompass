/** The tool programs of a chat on the page: names in, a signed entry, and back into the program that answers. */
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { describeReportedCall } from "../src/setup/nativeApprovalPreview.js";
import { mcpTimingOf, saveMcpTiming } from "../src/mcp/mcpTiming.js";
import { listScopedMcpConfigs, scopedMcpDirs } from "../src/mcp/mcpScopes.js";
import { fenceUntrusted } from "../src/utils/untrustedFence.js";
import { mcpResultWords, mcpToolWords } from "../src/mcp/mcpToolWords.js";
import { chatMcpNames, chatMcpSchema, type ChatMcp } from "../src/mcp/chatMcpRecord.js";
import { assertChatServers, chatServerOptions, serverNeeded, serversForChat, serversLeftOut } from "../src/mcp/chatServers.js";
import { nativeMcpToolName } from "../src/mcp/nativeMcpClient.js";
import { AMCNativeStartupRefusedError } from "../src/sdk/nativeAgentErrors.js";
import type { NativeTaskView } from "../src/studio/nativeTaskTypes.js";
import { loadVerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { mcpFolders } from "./helpers/mcpFolder.js";
import { publicTaskHttpFixture } from "./helpers/publicTaskHttpFixture.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

let f: ReturnType<typeof mcpFolders>;
afterEach(() => f.end());

test("names become an entry of the record, and the entry starts exactly those programs again", async () => {
  f = mcpFolders(); const folder = f.folder("chat");
  await f.add(folder, "notes"); await f.add(folder, "db", "--scope", "project");
  expect(() => serversForChat(folder, ["project:db"], f.home)).toThrow("db belongs to this folder, and nobody here has said yet that AMC may trust the folder. Take it out of this chat.");
  trustFolderForTest(folder); await f.amc(folder, "on", "db", "--must");
  const mcp = serversForChat(folder, ["user:notes", "project:db"], f.home);
  expect(mcp).toEqual([
    { id: "user:notes", sha256: expect.stringMatching(/^[a-f0-9]{64}$/), must: false, tools: [{ name: "add_note", as: nativeMcpToolName("notes", "add_note"), kind: "WRITE_HIGH" }] },
    { id: "project:db", sha256: expect.stringMatching(/^[a-f0-9]{64}$/), must: true, tools: [{ name: "add_note", as: nativeMcpToolName("db", "add_note"), kind: "WRITE_HIGH" }] }]);
  expect(chatMcpSchema.parse(mcp)).toEqual(mcp);
  // A person reads the name that the program gave its tool, and a name that no saved program has stays as it is.
  expect(mcpToolWords(folder, "read", f.home)).toBeNull();
  expect(mcpToolWords(folder, mcp[1]!.tools[0]!.as, f.home)).toBe("add_note of db");
  expect(describeReportedCall(folder, { toolName: mcp[1]!.tools[0]!.as, arguments: { text: "milk" } })).toMatchObject({ title: "Use add_note of db", complete: true });
  expect(describeReportedCall(folder, { toolName: "mcp_db_0000000000000000", arguments: {} }).title).toBe('Call the tool "mcp_db_0000000000000000"');
  // What is a must is kept with the chat. Today's list no longer matters to it.
  await f.amc(folder, "off", "db");
  expect(chatServerOptions(folder, mcp, f.home)).toEqual({
    options: { mcpConfig: [join(f.home, "mcp", "notes.json"), join(folder, ".amc", "mcp", "db.json")], mcpConfigSha256: mcp.map(({ sha256 }) => sha256) },
    env: { AMC_NATIVE_MCP_NEEDS: JSON.stringify({ notes: "may-fail", db: "must" }) } });
  expect(() => assertChatServers(folder, mcp, f.home)).not.toThrow();

  // Other tools were allowed since: this chat stays with what it began with, so it ends here.
  writeFileSync(join(folder, "tools.json"), JSON.stringify(["add_note", "delete_note"]));
  expect((await f.amc(folder, "review", "notes", "--yes")).code).toBe(0);
  expect(() => assertChatServers(folder, mcp, f.home)).toThrow("notes was looked at again after this chat began. Start a new chat to use it.");
  expect(serversForChat(folder, ["user:notes"], f.home)[0]!.tools.map(({ name }) => name)).toEqual(["add_note", "delete_note"]);
  await f.amc(folder, "remove", "notes", "--scope", "user");
  expect(() => assertChatServers(folder, mcp, f.home)).toThrow("notes is not saved any more, and this chat began with it. Start a new chat.");
}, 60_000);

test("a program without a yes, a changed one and two of one name stay out, each with a sentence", async () => {
  f = mcpFolders(); const folder = f.folder("first"), other = f.folder("second");
  await f.add(folder, "notes"); await f.add(folder, "db", "--scope", "project");
  trustFolderForTest(folder);
  const why = (where: string, ...names: string[]) => { try { serversForChat(where, names, f.home); return ""; } catch (error) { return (error as Error).message; } };
  expect(why(other, "user:notes")).toBe("notes is not allowed in this folder yet. Look at it under Connections, Tool programs.");
  expect(why(folder, "user:shop")).toBe("shop is not saved any more. Take it out of this chat.");
  expect(why(folder, "user:notes", "project:notes")).toBe("notes is there twice, for this folder and only for you. Choose one of them.");
  const file = join(folder, ".amc", "mcp", "db.json");
  writeFileSync(file, readFileSync(file, "utf8").replace("add_note", "all_notes"));
  expect(why(folder, "project:db")).toBe("db changed since somebody allowed it. Look at it under Connections, Tool programs.");
  // Nothing but names comes in.
  for (const bad of ["notes", "user:../notes", "user:notes/x", "/etc/passwd", "all:notes"]) expect(chatMcpNames.safeParse([bad]).success).toBe(false);
  expect(chatMcpNames.safeParse(["user:notes", "user:notes"]).success).toBe(false);
}, 60_000);

test("too many tools for one record are refused before the chat starts", async () => {
  f = mcpFolders(); const folder = f.folder("many");
  writeFileSync(join(folder, "tools.json"), JSON.stringify(Array.from({ length: 110 }, (_, at) => `a_tool_with_a_long_name_${at}`)));
  await f.add(folder, "notes");
  expect(() => serversForChat(folder, ["user:notes"], f.home)).toThrow("These tool programs have more tools than one chat can keep. Take one of them out of this chat.");
}, 60_000);

test("a chat names the programs that did not start, and one that it needs ends the start", async () => {
  f = mcpFolders();
  const one = (id: string, must: boolean): ChatMcp[number] => ({ id, must, sha256: "a".repeat(64), tools: [{ name: "t", as: "mcp_x_1", kind: "READ_ONLY" }] });
  const client = (servers: unknown) => ({ mcpStatus: async () => { if (servers === null) throw new Error("gone"); return { servers }; } }) as never;
  expect(await serversLeftOut(client([{ serverId: "notes" }]), "s", [one("user:notes", false), one("user:db", false)])).toEqual(["user:db"]);
  expect(await serversLeftOut(client(null), "s", [one("user:db", false)])).toEqual([]);
  const stopped = new AMCNativeStartupRefusedError("mcp-server-needed", "db did not start. Last words of the program: password=1234");
  expect(serverNeeded([one("user:notes", false), one("user:db", true)], stopped)?.message).toBe("db did not start, and a chat here needs it. Look at it under Connections, Tool programs.");
  expect(serverNeeded([one("user:db", true)], new Error("other"))).toBeUndefined();
});

test("a chat of the page starts with the programs of its owner, keeps them in a copy, and nobody else can name one", async () => {
  f = mcpFolders();
  const studio = await publicTaskHttpFixture("success", "sqlite", { otherAsOperator: true });
  try {
    const { workspace } = studio, post = (body: object, identity = "owner") => studio.request("/api/v1/native-tasks", { body, identity });
    await f.add(workspace, "notes"); await f.add(workspace, "db");
    writeFileSync(join(workspace, "db.broken"), ""); writeFileSync(join(workspace, "program.log"), "");
    const list = (await studio.request("/api/v1/mcp/servers")).body.data.servers;
    expect(list.map(({ id, use, kinds }: Record<string, unknown>) => [id, use, kinds])).toEqual([["db", "on", ["WRITE_HIGH"]], ["notes", "on", ["WRITE_HIGH"]]]);

    const names = ["user:notes", "user:db"], toolsDigest = loadVerifiedToolsConfigSnapshot(workspace).digestSha256!;
    // Discover the available note tool. Calling add_note itself needs a separate approval.
    const ask = { ...studio.input(JSON.stringify({ tool: "tool_search", arguments: { query: "add_note" } })), tools: "workspace", toolsDigest, toolNames: ["tool_search"], mcp: names };
    expect((await post(ask, "other")).body).toMatchObject({ code: "NATIVE_MCP_OWNER" });
    expect((await post({ ...ask, mcp: [{ command: "node" }] })).status).toBe(400);
    expect((await post({ ...studio.input("Add a note."), mcp: names })).body).toMatchObject({ code: "NATIVE_MCP_WATCHED", error: "Tool programs work in a chat of your own that a person watches." });

    const started = await post(ask), task = started.body.data as NativeTaskView;
    expect([started.status, task.error]).toEqual([202, null]);
    expect(task.toolNames).toEqual(["tool_search"]);
    expect(task.mcp?.map(({ id, out, tools }) => [id, out, tools[0]!.name])).toEqual([["user:notes", undefined, "add_note"], ["user:db", true, "add_note"]]);
    expect(f.log(workspace)).toEqual(expect.arrayContaining(["notes start", "db start"]));
    const ready = await studio.settle(task.taskId);
    expect(ready.state).toBe("idle");

    const use = join(studio.root, "operator-home/state/mcp-use/this-computer.json");
    const saved = readFileSync(use);
    const admission = (step: string, extra = {}) => studio.request(studio.taskPath(task.taskId, step), {
      body: { expectedRevision: ready.revision, ...extra }
    });
    expect((await admission("release", { intent: "rest" })).status).toBe(200);
    for (const broken of [false, true]) {
      if (broken) writeFileSync(use, "{");
      else expect((await f.amc(workspace, "off", "notes", "--everywhere")).code).toBe(0);
      const reason = broken ? "AMC cannot read which tool programs are off in all your folders, so notes does not start" : "notes is off in all your folders";
      const fresh = await post({ ...ask, clientRequestId: randomUUID() });
      expect(fresh).toMatchObject({ status: 409, body: { code: "NATIVE_MCP_NOT_READY", error: expect.stringContaining(reason) } });
      for (const step of ["resume", "turn", "fork"]) {
        const refused = await admission(step, step === "resume" ? {} : { clientRequestId: randomUUID(), ...(step === "turn" ? { prompt: "Again" } : {}) });
        const error = expect.stringContaining(reason + ", and this chat began with it.");
        if (step === "resume") {
          expect(refused).toMatchObject({ status: 200, body: { data: { taskId: task.taskId, state: "failed", revision: ready.revision, error } } });
        } else expect(refused).toMatchObject({ status: 409, body: { code: "NATIVE_MCP_CHANGED", error } });
      }
      writeFileSync(use, saved);
    }
    expect(await admission("resume")).toMatchObject({ status: 200, body: { data: { taskId: task.taskId, state: "idle", error: null } } });

    const copy = await studio.request(studio.taskPath(task.taskId, "fork"), { body: { clientRequestId: randomUUID(), expectedRevision: ready.revision, } });
    expect(copy.status, JSON.stringify(copy.body)).toBe(202);
    expect((copy.body.data as NativeTaskView).mcp?.map(({ id }) => id)).toEqual(names);

    // A new yes signs the list of tools again too. The person hears the reason that they know.
    expect((await f.amc(workspace, "review", "db")).code).not.toBe(0);
    await f.amc(workspace, "remove", "db", "--scope", "user");
    const next = await studio.request(studio.taskPath(task.taskId, "turn"), { body: { clientRequestId: randomUUID(), expectedRevision: ready.revision, prompt: "And another." } });
    expect(next.body).toMatchObject({ code: "NATIVE_MCP_CHANGED", error: "db is not saved any more, and this chat began with it. Start a new chat." });
    await vi.waitFor(() => { const log = f.log(workspace); expect(log.filter(line => line.endsWith("end")).length).toBeGreaterThan(0); });
  } finally { await studio.close(); }
}, 300_000);

test("saving time limits signs the next review and keeps the approved tools", async () => {
  f = mcpFolders();
  const workspace = f.folder("timing"), dirs = scopedMcpDirs(workspace, f.home);
  await f.add(workspace, "notes", "--scope", "project");
  trustFolderForTest(workspace);
  const current = () => listScopedMcpConfigs(workspace, dirs).entries[0]!;
  const before = current();
  expect(mcpTimingOf(before.config)).toEqual({ callMs: 30_000, allMs: 300_000, loading: "by-itself" });
  const choice = { callMs: 2_000, allMs: 9_000, loading: "when-needed" as const };
  await saveMcpTiming({ workspace, dirs }, before, loadVerifiedToolsConfigSnapshot(workspace).config!, choice);
  const after = current();
  expect(mcpTimingOf(after.config)).toEqual(choice);
  expect(after).toMatchObject({ signatureValid: true, here: "allowed", config: { grants: before.config.grants } });
  expect(after.sha256).not.toBe(before.sha256);
  expect(after.config.reviewGeneration).toBeGreaterThan(before.config.reviewGeneration ?? 0);
  await saveMcpTiming({ workspace, dirs }, after, loadVerifiedToolsConfigSnapshot(workspace).config!, { ...choice, loading: "by-itself" });
  expect(current().config.server).not.toHaveProperty("loading");
});

test("people see text once and keep extra fields, while mixed results stay intact", () => {
  f = mcpFolders();
  const frame = (body: string) => fenceUntrusted("result of MCP tool mcp_notes_ab", "external data", body);
  const content = [{ type: "text", text: "one" }, { type: "text", text: "two" }];
  const words = (structuredContent?: unknown) => mcpResultWords(frame(JSON.stringify({ content, structuredContent })));
  expect(words()).toBe("one\ntwo");
  expect(words({ result: "one\ntwo" })).toBe("one\ntwo");
  expect(words({ count: 2 })).toBe('one\ntwo\n{\n  "count": 2\n}');
  expect(mcpResultWords("ordinary")).toBeNull();
  expect(mcpResultWords(frame("{"))).toBeNull();
  expect(mcpResultWords(frame(JSON.stringify({ content: [...content, { type: "image" }] })))).toBeNull();
});
