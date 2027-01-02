import { expect, test, vi } from "vitest";
import { assertWay, wayEnvironment, wayNow, waysHere, withWay } from "../../src/studio/chatWay.js";
import { assertSmallChanges, letSmallChangesRun, letSmallChangesRunIn, smallChangesHere } from "../../src/studio/chatSmallChanges.js";
import { watchClosedChats } from "../../src/studio/closedChatWords.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "../../src/studio/nativeTaskDescriptors.js";
import { openFromAnother } from "../../src/studio/openFromAnother.js";
import { at, leave, ownHome, PERSON } from "../settings/home.js";

const fixtures = vi.hoisted(() => ({ grant: vi.fn(), end: vi.fn(), remove: vi.fn(), ordinary: vi.fn(() => true), manifest: vi.fn(() => ({ boundManifest: null })) }));
vi.mock("../../src/studio/regulatedWorkspace.js", () => ({ ordinaryWorkspace: fixtures.ordinary }));
vi.mock("../../src/lifecycle/governanceLifecycle.js", () => ({ lifecycleView: fixtures.manifest }));
vi.mock("../../src/approvals/standing/grant.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/approvals/standing/grant.js")>(),
  StandingRefusal: class extends Error {}, giveSmallChangesAhead: fixtures.grant, endYesesOfChat: fixtures.end, smallChangesAheadRefusal: () => null
}));
vi.mock("../../src/auth/authApi.js", () => ({
  activeUserRecord: (_: string, userId: string) => ({ userId, username: "Ana", roles: ["OWNER"] }),
  listVerifiedUsers: () => ({ users: [{ userId: "3f0c2a52-6d1f-4c0a-9a53-0f3c5f1d2b77", status: "ACTIVE" }] })
}));
vi.mock("../../src/studio/nativeTaskDelete.js", () => ({ deleteChatWords: fixtures.remove, earlierParts: () => [], cannotSign: () => false }));
ownHome();
const actor = { principalId: "session:LOCAL_USER:" + PERSON, agentId: "default" };
const chat = { ...actor, taskId: "task", sessionId: "chat", tools: "workspace", approvalMode: "default" } as NativeTaskDescriptor;

test("a chat can plan only in a folder with the person present", () => {
  const here = at.project;
  expect(waysHere(here, "default")).toEqual(["plan", "read", "ask-all"]);
  expect(() => assertWay(here, "plan", { ...chat, tools: "none" })).toThrow(/Planning needs/);
  expect(() => assertWay(here, "read", { ...chat, detached: true })).toThrow(/background/);
  expect(() => assertWay(here, "plan", { ...chat, validation: {} })).toThrow(/checks/);
  expect(() => assertWay(here, "ask-all", { ...chat, approvalMode: "plan" })).toThrow(/only reads/);
  expect(() => assertWay(here, "ask-all", { agentId: "default", tools: "workspace" })).toThrow(/already asks/);
  fixtures.ordinary.mockReturnValueOnce(false);
  expect(() => assertWay(here, "ask-all", chat)).toThrow(/rules of this folder/);
  const plan = withWay({ ...chat, way: "ask-all" }, "plan");
  expect(plan.wayBefore).toBe("ask-all");
  expect(withWay(plan, undefined)).toEqual(chat);
  expect(wayNow({ descriptor: plan } as Parameters<typeof wayNow>[0])).toBe("plan");
  expect(wayEnvironment("usual")).toEqual({});
  expect(Object.values(wayEnvironment("read"))).toEqual(["read"]);
});

test("small changes require the same person's open chat under ordinary approval rules", async () => {
  const here = at.project, guest = { ...actor, principalId: "demo" };
  expect(smallChangesHere(here, actor)).toEqual({ smallChanges: true });
  expect(() => assertSmallChanges(here, guest, true)).toThrow(/Sign in/);
  for (const changes of [{ closed: true }, { principalId: "someone" }, { tools: "none" }, { way: "ask-all" }, { wayBefore: "ask-all" }])
    await expect(letSmallChangesRun(here, actor, { ...chat, ...changes } as NativeTaskDescriptor)).rejects.toThrow();
  expect(fixtures.grant).not.toHaveBeenCalled();
  vi.spyOn(NativeTaskDescriptors.prototype, "scan").mockImplementation(function* () { yield chat; });
  await expect(letSmallChangesRunIn(here, "other", "chat")).rejects.toThrow(/not yours/);
  await letSmallChangesRunIn(here, actor.principalId, "chat");
  expect(fixtures.grant).toHaveBeenCalledWith(here, { agentId: "default", sessionId: "chat" }, expect.objectContaining({ username: "Ana" }));
});

test("the retention timer handles only due archives and defers a held chat", async () => {
  leave({ "list.words-go-after": "30" });
  const old = { ...chat, archivedAt: 1 };
  vi.spyOn(NativeTaskDescriptors.prototype, "list").mockReturnValue([old, { ...old, taskId: "live", archivedAt: Date.now() },
    { ...old, taskId: "other", principalId: "someone" }, { ...old, taskId: "demo", demo: true }] as NativeTaskDescriptor[]);
  fixtures.remove.mockImplementationOnce((_workspace, _task, { still }) => { still(); throw new Error("held"); });
  vi.useFakeTimers();
  const stop = watchClosedChats(at.project, () => true);
  try {
    await vi.advanceTimersByTimeAsync(3600000);
    expect(fixtures.remove).toHaveBeenCalledTimes(1);
    expect(fixtures.remove.mock.calls[0]?.[1]).toMatchObject({ number: "task", sessionId: "chat" });
  } finally { stop(); vi.useRealTimers(); }
});

test("the words of a private chat that its person ended go also when the page was left, and without a choice in the settings", async () => {
  leave({});
  fixtures.remove.mockClear();
  const now = Date.now(), ended = { ...chat, taskId: "ended", settings: { "chat.private": true }, archivedAt: now }, open = { ...ended, taskId: "open", archivedAt: undefined };
  vi.spyOn(NativeTaskDescriptors.prototype, "list").mockReturnValue([ended, open, { ...ended, taskId: "ordinary", settings: {}, archivedAt: 1 }] as NativeTaskDescriptor[]);
  fixtures.remove.mockImplementationOnce(() => { throw new Error("held"); });
  vi.useFakeTimers({ now: now + 60_000 });
  const stop = watchClosedChats(at.project, () => true);
  try {
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(fixtures.remove.mock.calls.map(([, one]) => (one as { number: string }).number)).toEqual(["ended"]);
  } finally { stop(); vi.useRealTimers(); }
});

test("remote opening instructions use the server address and a safe fallback for an unknown login", () => {
  const base = "http://localhost:3300";
  expect(openFromAnother(base, {})).toEqual([]);
  expect(openFromAnother(base, { SSH_CONNECTION: "x 1 192.0.2.1 22", USER: "ana" })[0]).toContain("ana@192.0.2.1");
  expect(openFromAnother(base, { SSH_TTY: "tty", USER: "bad name" }).join(" ")).toMatch(/you@server.*AMC_STUDIO_PORT=3301/);
});
