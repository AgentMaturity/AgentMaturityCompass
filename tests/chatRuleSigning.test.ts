import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as residency from "../src/residency/checkEgress.js";
import { initUsersConfig } from "../src/auth/authApi.js";
import { aisKeeper } from "../src/settings/kept/ais.js";
import { createNativeTaskService } from "../src/studio/nativeTaskService.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { fence } from "./helpers/mockFence.js";
import { folder, listText, PASSWORD, press, removeFolders, sign, view } from "./helpers/aiRules.js";

beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "chat-rule-test");
  Object.assign(fence, { there: true, commands: [], end: {} });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); removeFolders(); });

test("switching commands on needs the owner's password even with two approvers", async () => {
  const dir = folder(), change = { commands: true, ownYes: false };
  initUsersConfig({ workspace: dir, username: "robin", password: PASSWORD });
  const before = listText(dir), { data } = await press(dir, change);
  const approval = { approve: data!.digest, confirmed: data!.weaker };
  expect(await press(dir, change, approval)).toMatchObject({ status: 403, code: "PASSWORD_WRONG" });
  expect(listText(dir)).toBe(before);
  expect(data!.password).toBe(true);
  expect(await press(dir, change, { ...approval, password: PASSWORD })).toMatchObject({ status: 201, data: { signed: true } });
}, 60_000);

test("an own yes for an open site still refers to the reviewed list", async () => {
  const dir = folder(), change = { pages: "docs.example.org", ownYesWeb: true };
  initUsersConfig({ workspace: dir, username: "robin", password: PASSWORD });
  await sign(dir, { ...change, ownYesWeb: false });
  const seen = await press(dir, change);
  expect(seen.data).toMatchObject({ signed: false, password: true });
  await sign(dir, { site: { name: "news.example.org", on: true, for: "pages" } });
  const reply = await press(dir, change, { approve: seen.data!.digest, confirmed: seen.data!.weaker, password: PASSWORD });
  expect(reply).toMatchObject({ status: 409, code: "RULES_CHANGED" });
}, 60_000);

test("opening real pages rechecks residency for an already listed site", async () => {
  const dir = folder(), name = "docs.example.org";
  await sign(dir, { site: { name, on: true, for: "pages" } });
  vi.spyOn(residency, "networkToolRefused").mockReturnValue(true);
  expect(await press(dir, { pages: name, ownYesWeb: false })).toMatchObject({ status: 409, code: "NOT_POSSIBLE" });
}, 60_000);

test("signing for web search opens only the named search service", async () => {
  const dir = folder(), change = { pages: "api.openai.com", search: true, ownYesWeb: false };
  initUsersConfig({ workspace: dir, username: "robin", password: PASSWORD });
  await sign(dir, change);
  const { sites } = await view(dir);
  expect(sites?.search).toEqual([change.pages]);
  expect(sites?.pages).not.toContain(change.pages);
  expect(await press(dir, change)).toMatchObject({ code: "NOTHING_TO_CHANGE" });
}, 60_000);

test("a local AI offers signed OpenAI search only while its key is available", async () => {
  const workspace = folder();
  initUsersConfig({ workspace, username: "robin", password: PASSWORD });
  await aisKeeper.open(workspace)!.sign({ "web.search": "openai" }, { note: vi.fn(), checkOwner: vi.fn() });
  trustFolderForTest(workspace);
  await sign(workspace, { pages: "api.openai.com", search: true, ownYesWeb: true });
  const actor = { principalId: "session:LOCAL_USER:robin", agentId: "default", demo: false };
  const offered = async (key?: string) => {
    const service = createNativeTaskService({ workspace, environment: { ...process.env, OPENAI_API_KEY: key } });
    try {
      const options = await service.configuration(actor);
      return options.providers.find(provider => provider.id === "ollama")?.web;
    } finally { await service.close(); }
  };
  expect(await offered("fictional-search-key")).toMatchObject({ available: true, service: true, message: expect.stringMatching(/OpenAI.*one cent/) });
  expect(await offered()).toEqual({ available: false, message: expect.stringMatching(/OpenAI.*does not find its key.*Connections/) });
}, 60_000);

import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { folderWish } from "../src/rules/openFolders.js";
import * as listChange from "../src/rules/listChange.js";
import * as agentRules from "../src/governor/agentRules.js";

test("a folder question shows the same real place for a relative name, a home path and a link", () => {
  const dir = folder(), home = folder(), other = join(home, "work notes");
  mkdirSync(other);
  vi.stubEnv("HOME", home);
  symlinkSync(other, join(dir, "link"));
  for (const path of [relative(dir, other), "~/work notes", "link"]) {
    expect(folderWish(dir, "default", { folder: path, question: "Read?" }, false)).toEqual([{ folder: other, question: "Read?" }]);
  }
});

test("a missing, closed or non-folder name gives the AI the same answer", () => {
  const dir = folder(), outside = folder();
  writeFileSync(join(outside, "note"), "hello");
  mkdirSync(join(outside, ".ssh"));
  for (const path of ["note", "absent", ".ssh"]) expect(folderWish(dir, "default", { folder: join(outside, path) }, true))
    .toBe("AMC cannot open this folder for you. Name another one, or ask the person for what you need.");
});

test("an open folder needs a new chat only when this one has no folder reader", async () => {
  const dir = folder(), path = folder();
  await sign(dir, { folder: { path, agent: "default", on: true } });
  expect(folderWish(dir, "default", { folder: path }, true)).toBe(`This folder is open already. Call folder_read with folder ${path}.`);
  expect(folderWish(dir, "default", { folder: path }, false)).toContain("start a new chat");
});

test("a plan and an agent confined to one folder keep a new folder closed", () => {
  const dir = folder(), wish = { folder: folder() };
  vi.spyOn(listChange, "planFixesList").mockReturnValue(true);
  expect(folderWish(dir, "default", wish, false)).toBe("A signed plan fixes the tools of this folder.");
  vi.spyOn(agentRules, "readAgentRules").mockReturnValue({ state: "signed", rules: { folder: "docs" } } as ReturnType<typeof agentRules.readAgentRules>);
  expect(folderWish(dir, "default", wish, true)).toContain("cannot open this folder");
});

test("closing one folder leaves the other open and closing the last removes the folder reader", async () => {
  const dir = folder(), first = folder(), second = folder();
  const change = (path: string, on: boolean) => sign(dir, { folder: { path, agent: "default", on } });
  await change(first, true);
  await change(second, true);
  const row = (path: string) => ({ path, agent: "default", problem: null });
  expect((await view(dir)).folders?.open).toEqual([row(first), row(second)]);
  await change(first, false);
  expect((await view(dir)).folders?.open).toEqual([row(second)]);
  expect(listText(dir)).toContain("folder_read");
  await change(second, false);
  expect((await view(dir)).folders?.open).toEqual([]);
  expect(listText(dir)).not.toContain("folder_read");
}, 60_000);

test("the list and search name the last successful read in a folder still open to this agent", async () => {
  clearAgentMarkersForTest();
  const { basename } = await import("node:path");
  const { SessionService } = await import("../src/session/sessionService.js");
  const { openSessionEventStore } = await import("../src/persistence/openSessionEventStore.js");
  const { loadSessionEventHistory } = await import("../src/session/sessionEventHistory.js");
  const { stepAnswers } = await import("../src/studio/refusedSteps.js");
  const { readNativeTaskProjection } = await import("../src/studio/nativeTaskProjection.js");
  const { NativeTaskDescriptors, nativeTaskId } = await import("../src/studio/nativeTaskDescriptors.js");
  const { chatsEntrance, someone } = await import("./helpers/chatsEntrance.js");
  const workspace = folder(), path = folder(), other = folder(), sessionId = "folder-reads";
  const { owner } = initUsersConfig({ workspace, username: "robin", password: PASSWORD });
  const change = (on: boolean) => sign(workspace, { folder: { path, agent: "default", on } });
  await sign(workspace, { folder: { path: other, agent: "default", on: true } });
  const { listDigest } = await change(true);
  const session = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
  try {
    session.open({ sessionId, agentId: "default", harnessVersion: "folder-reads", compositionDigest: "a".repeat(64), policyDigest: "b".repeat(64) });
    session.startTurn({ trigger: "user" });
    session.recordUserMessage("Find the garden");
    session.startStep();
    for (const [toolCallId, toolName, args, outcome] of [
      ["file", "folder_read", { folder: path, file: "notes" }, "OK"],
      ["search", "folder_read", { folder: path + "/", search: "prices" }, "OK"],
      ["list", "folder_read", { folder: path }, "OK"],
      ["implicit", "folder_read", {}, "OK"],
      ["other", "fs.read", { folder: path }, "OK"],
      ["failed", "folder_read", { folder: other, file: "missing.md" }, "ERROR"],
      ["closed", "folder_read", { folder: other }, "DENIED"]
    ] as const) {
      session.recordToolCall({ toolCallId, toolName, args: JSON.stringify(args), dispatch: "native", parentToken: null });
      session.recordToolResult({ toolCallId, outcome, exitCode: null, timedOut: false, denied: outcome === "DENIED", content: "another folder" });
    }
    session.endStep({ stopReason: "end_turn", usage: null });
    session.endTurn({ reason: "complete" });
    session.sealTurn();
    session.close({ reason: "completed" });
  } finally { session.disposeWithoutClosing(); }
  const { events } = loadSessionEventHistory({ workspace, sessionId });
  const names = (agent: string) => {
    const answers = stepAnswers(workspace, agent, events);
    return events.filter(row => row.event_type === "tool/result").map(row => {
      const answer = answers.get(row.id);
      return answer && "readFolder" in answer ? answer.readFolder : null;
    });
  };
  expect(names("default")).toEqual([basename(path), basename(path), basename(path), null, null, null, null]);
  expect(names("another")).toEqual(Array(7).fill(null));
  const open = readNativeTaskProjection(workspace, sessionId, "default");
  expect(open.events.filter(event => event.readFolder).map(event => event.readFolder)).toEqual(Array(3).fill(basename(path)));
  const studio = await chatsEntrance(workspace, someone(owner.userId));
  try {
    const list = () => studio.send("GET", "/terminal");
    const search = () => studio.send("POST", "/search", { words: "garden" });
    expect(await list()).toMatchObject({ status: 200, data: { readFolders: { [sessionId]: basename(path) } } });
    const match = await search();
    expect(match).toMatchObject({ status: 200, data: { hits: [{ number: sessionId, readFolder: basename(path) }] } });
    expect(JSON.stringify(match)).not.toContain(path);
    // The same history under a signed browser chat belongs to the account that began it.
    const store = new NativeTaskDescriptors(workspace), principalId = "session:LOCAL_USER:" + owner.userId;
    const clientRequestId = crypto.randomUUID(), taskId = nativeTaskId(principalId, clientRequestId), at = Date.now();
    store.lock(() => store.write({ kind: "amc/studio-native-task/v1", taskId, principalId, agentId: "default", demo: false,
      sessionId, provider: "anthropic", model: null, tools: "workspace", toolsDigest: listDigest, maxSteps: 8, maxTokens: 1024,
      createdAt: at, updatedAt: at, revision: 1, pendingTurn: false, closed: true,
      submissions: [{ clientRequestId, bodyHash: "d".repeat(64), revision: 1 }] }));
    expect((await list()).data.readFolders).toEqual({ [taskId]: basename(path) });
    expect((await search()).data.hits).toMatchObject([{ number: taskId, readFolder: basename(path) }]);
    studio.who = someone(crypto.randomUUID(), "OPERATOR");
    expect((await list()).data).not.toHaveProperty("readFolders");
    expect((await search()).data.hits).toEqual([]);
    studio.who = someone(owner.userId);
    await change(false);
    expect(names("default")).toEqual(Array(7).fill(null));
    expect(readNativeTaskProjection(workspace, sessionId, "default", open).events.some(event => event.readFolder)).toBe(false);
    expect((await list()).data).not.toHaveProperty("readFolders");
    expect((await search()).data.hits[0]).not.toHaveProperty("readFolder");
  } finally { await studio.close(); }
});

test("a chat reuses its folder names only while the same folders stay open", async () => {
  clearAgentMarkersForTest();
  const { basename } = await import("node:path");
  const { SessionService } = await import("../src/session/sessionService.js");
  const { openSessionEventStore } = await import("../src/persistence/openSessionEventStore.js");
  const { readNativeTaskProjection } = await import("../src/studio/nativeTaskProjection.js");
  const workspace = folder(), path = folder(), sessionId = "kept-folder-reads", agentId = "default";
  initUsersConfig({ workspace, username: "robin", password: PASSWORD });
  const change = (on: boolean) => sign(workspace, { folder: { path, agent: agentId, on } });
  await change(true);
  const session = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
  try {
    session.open({ sessionId, agentId, harnessVersion: "folder-reads", compositionDigest: "a".repeat(64), policyDigest: "b".repeat(64) });
    session.startTurn({ trigger: "user" });
    session.recordUserMessage("List the notes");
    session.startStep();
    session.recordToolCall({ toolCallId: "list", toolName: "folder_read", args: JSON.stringify({ folder: path }), dispatch: "native", parentToken: null });
    session.recordToolResult({ toolCallId: "list", outcome: "OK", exitCode: null, timedOut: false, denied: false, content: "notes" });
    session.endStep({ stopReason: "end_turn", usage: null });
    session.endTurn({ reason: "complete" });
    session.sealTurn();
    session.close({ reason: "completed" });
  } finally { session.disposeWithoutClosing(); }
  const look = (last?: ReturnType<typeof readNativeTaskProjection>) => readNativeTaskProjection(workspace, sessionId, agentId, last);
  const open = look();
  expect(open.events.some(event => event.readFolder === basename(path))).toBe(true);
  expect(look(open).events).toBe(open.events);
  await change(false);
  const closed = look(open);
  expect(closed.events.some(event => event.readFolder)).toBe(false);
  expect(look(closed).events).toBe(closed.events);
  await change(true);
  expect(look(closed).events.some(event => event.readFolder === basename(path))).toBe(true);
});
