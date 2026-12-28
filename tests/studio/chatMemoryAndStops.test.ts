import { afterEach, expect, test, vi } from "vitest";
import { assertNoStop, goPast, stopOf, type StopCause } from "../../src/studio/nativeTaskStop.js";
import { nearLimit } from "../../src/studio/nativeTaskNear.js";
import { readChatMemory } from "../../src/studio/nativeTaskMemory.js";
import { assertShortForm, placeShortForm } from "../../src/studio/nativeTaskShorten.js";
import { assertSkillStarts } from "../../src/studio/nativeTaskSkill.js";
import { nativeTaskReads, SETTLE_MS, UNSETTLED } from "../../src/studio/nativeTaskReads.js";
import type { Entry } from "../../src/studio/nativeTaskEntry.js";
import type { NativeTaskProjection } from "../../src/studio/nativeTaskProjection.js";
import { SessionHistoryRefused } from "../../src/session/sessionHistoryReader.js";

const io = vi.hoisted(() => ({
  source: vi.fn(), notice: vi.fn(), month: vi.fn(), budget: vi.fn(), history: vi.fn(), words: vi.fn(), snapshot: vi.fn(),
  pieces: vi.fn(), drop: vi.fn(), skill: vi.fn(), read: vi.fn()
}));
vi.mock("../../src/auth/authApi.js", () => ({ usersConfigPath: () => "no-accounts", listVerifiedUsers: () => ({ users: [] }) }));
vi.mock("../../src/auth/firstPerson.js", () => ({ firstPerson: () => null }));
vi.mock("../../src/leases/regulatedProfile.js", () => ({ regulatedLeaseProfile: () => ({ regulated: false }) }));
vi.mock("../../src/settings/register.js", () => ({ settingAt: () => ({ control: { kind: "number", max: 1000 } }) }));
vi.mock("../../src/settings/settingsStore.js", () => ({ settingsFrom: () => ({ source: io.source }), settingsOf: () => ({ get: io.notice }) }));
vi.mock("../../src/studio/personMonth.js", () => ({ monthPercent: io.month }));
vi.mock("../../src/budgets/budgets.js", () => ({ evaluateBudgetStatus: io.budget }));
vi.mock("../../src/sdk/amcEvidence.js", () => ({ redactSdkText: (text: string) => text.replace("secret", "hidden") }));
vi.mock("../../src/session/memoryParts.js", () => ({ memoryParts: () => ["system"], shortFormWords: io.words,
  placedReason: (message: number, index: number, total: number) => [message, index, total] }));
vi.mock("../../src/session/shortenParts.js", () => ({ FEWEST_ANSWERS: 2, shortenParts: io.pieces }));
vi.mock("../../src/session/sessionCompactionWorkflow.js", () => ({ snapshotReleasedSession: io.snapshot,
  withReleasedNativeWriter: (_w: string, _s: string, _rows: unknown, _head: string, _error: string, run: (writer: object) => void) => run({ dropSurfaceRange: io.drop }) }));
vi.mock("../../src/studio/nativeTaskProjection.js", () => ({ authenticatedHistory: io.history, readNativeTaskProjection: io.read, ChatTooLongError: class extends Error {}, TOO_LONG: "too long" }));
vi.mock("../../src/execution/executionStatus.js", () => ({ sessionReceipts: () => ["receipt"] }));
vi.mock("../../src/session/sessionHistoryReader.js", () => ({ SessionHistoryRefused: class extends Error { code = "CHANGED"; } }));
vi.mock("../../src/skills/skillTurn.js", () => ({ prepareSkillTurn: io.skill }));
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

test("a chat can extend the chosen stop in equal steps, but cannot raise a fixed or unmeasured limit", () => {
  const chat = { settings: { "chat.stop-usd": 2.25, "chat.style": "short" } };
  const cause: StopCause = { kind: "limit", condition: "max-cost-usd", bound: 2.25, about: true };
  expect(stopOf(chat, null)).toBeUndefined();
  expect(stopOf(chat, { ...cause, condition: "deadline" })?.holds).toBe(false);
  expect(stopOf({}, cause)).toMatchObject({ condition: "month", holds: false, about: true });
  expect(() => assertNoStop(chat, cause)).toThrow(/reached the limit/);
  const more = goPast(chat, cause, "more");
  expect(more.settings["chat.stop-usd"]).toBe(4.5);
  expect(stopOf(more, cause)).toBeUndefined();
  expect(() => goPast(more, cause, "more")).toThrow(/not stopped/);
  expect(goPast(chat, cause, "none").settings).toEqual({ "chat.style": "short" });
  expect(() => goPast(chat, { ...cause, unmeasured: true }, "more")).toThrow(/does not help/);
  io.source.mockReturnValue("organisation");
  expect(() => goPast(chat, cause, "none")).toThrow(/organisation/);
});

test("the fullest qualifying limit wins and notices can be turned off", () => {
  const chat = { principalId: "bootstrap-admin", agentId: "default", settings: { "chat.stop-usd": 10 } };
  io.notice.mockReturnValue("80");
  io.month.mockReturnValue(85);
  io.budget.mockReturnValue({ nearest: { what: "tokens", percent: 83 } });
  expect(nearLimit("w", chat, 9.04)).toEqual({ what: "chat", percent: 90 });
  expect(nearLimit("w", chat, null)).toEqual({ what: "month", percent: 85 });
  io.notice.mockReturnValue("never");
  expect(nearLimit("w", chat, 10)).toBeUndefined();
});

test("memory is shown only from authenticated history and the short form is redacted", () => {
  io.history.mockReturnValue({ stored: [], events: [] });
  expect(readChatMemory("w", "s", "a", null)).toEqual({ parts: ["system"] });
  io.words.mockReturnValueOnce("a secret").mockReturnValue(null);
  expect(readChatMemory("w", "s", "a", "row")).toEqual({ words: "a hidden" });
  expect(() => readChatMemory("w", "s", "a", "gone")).toThrow(/could not read/);
  io.history.mockImplementation(() => { throw new Error("private"); });
  expect(() => readChatMemory("w", "s", "a", null)).toThrow(/could not check/);
});

test("only the final completed summary can replace older text, with a reason on each part", () => {
  const projection = { messages: new Map([["first", 1], ["wish", 4], ["tool", null]]), memory: {}, ending: "complete" } as unknown as NativeTaskProjection;
  expect(() => assertShortForm(projection, 1)).toThrow(/went on/);
  expect(assertShortForm(projection, 4)).toBe(false);
  expect(assertShortForm({ ...projection, memory: { ...projection.memory, placed: 4 } }, 4)).toBe(true);
  expect(() => assertShortForm({ ...projection, memory: { ...projection.memory, placed: 3 } }, 4)).toThrow(/not much/);
  const snapshot = { backend: "sqlite", record: { ended_ts: null, session_seal_sig: null }, head: { id: "head" }, rows: [],
    entries: [{ originEventId: "wish" }, { role: "assistant", kind: "text" }] };
  const place = () => placeShortForm("w", "s", projection, 4, {} as Parameters<typeof placeShortForm>[4]);
  io.snapshot.mockReturnValueOnce({ ...snapshot, backend: "file" }).mockReturnValueOnce({ ...snapshot, interrupted: true }).mockReturnValue(snapshot);
  expect(place).toThrow(/cannot shorten/);
  expect(place).toThrow(/did not come/);
  io.pieces.mockReturnValueOnce(null).mockReturnValueOnce([]).mockReturnValue([["a", "b"], ["c"]]);
  expect(place).toThrow(/gone/);
  expect(place).toThrow(/not much/);
  expect(io.drop).not.toHaveBeenCalled();
  place();
  expect(io.drop.mock.calls).toEqual([[{ originEventIds: ["a", "b"], reason: [4, 1, 2] }], [{ originEventIds: ["c"], reason: [4, 2, 2] }]]);
});

test("skills must start the message and an unknown command can suggest a trusted spelling", () => {
  assertSkillStarts("w", { prompt: "Use /notes" });
  expect(io.skill).not.toHaveBeenCalled();
  io.skill.mockReturnValueOnce({ ok: true }).mockReturnValueOnce({ ok: false, reason: "Closed" })
    .mockReturnValue({ ok: false, unknown: { name: "note", known: ["notes"], untrusted: true } });
  assertSkillStarts("w", { prompt: "/notes" });
  expect(() => assertSkillStarts("w", { prompt: "/closed" })).toThrow(/Closed/);
  expect(() => assertSkillStarts("w", { input: { format: "amc-image-input@2", parts: [{ type: "text", text: "/note" }] } })).toThrow(/Did you mean .*notes.*trusts/);
});

test("a moving history keeps a display snapshot briefly and never supplies a fresh verdict", async () => {
  vi.useFakeTimers();
  const entry = { descriptor: { sessionId: "s", taskId: "id", agentId: "agent", trial: {} }, verification: "verified", verificationStoreHead: "prior" } as unknown as Entry;
  const reads = nativeTaskReads("w"), view = { storeHeadEventHash: "new", events: ["earlier"], closed: true, ending: "complete" };
  io.read.mockReturnValue(view);
  expect(await reads.observedTrialClose(entry)).toBe(true);
  expect(entry.verification).toBe("not-verified");
  expect(reads.earlier(entry, 4)).toEqual(["earlier"]);
  io.read.mockImplementation(() => { throw new SessionHistoryRefused("CHANGED", "moving"); });
  expect(reads.refresh(entry)).toBe(false);
  expect(entry.projection).toBe(view);
  vi.advanceTimersByTime(SETTLE_MS);
  const settled = reads.settledRefresh(entry);
  await vi.advanceTimersByTimeAsync(SETTLE_MS);
  expect(await settled).toBe(false);
  expect(entry.projection).toBeUndefined();
  expect(entry.projectionError).toBe(UNSETTLED);
  expect(() => reads.earlier(entry, 2)).toThrow(/earlier part/);
});
