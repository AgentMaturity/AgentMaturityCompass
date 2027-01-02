import { expect, test, vi } from "vitest";
import { personNotices } from "../../src/integrations/personNews.js";

const news = vi.hoisted(() => ({ chats: vi.fn(), events: vi.fn(), audits: vi.fn(), ended: vi.fn(), source: vi.fn(), close: vi.fn() }));
vi.mock("../../src/auth/authApi.js", () => ({ usersConfigPath: () => "no-accounts", listVerifiedUsers: () => ({ users: [] }) }));
vi.mock("../../src/auth/firstPerson.js", () => ({ firstPerson: () => null }));
vi.mock("../../src/leases/regulatedProfile.js", () => ({ regulatedLeaseProfile: () => ({ regulated: false }) }));
vi.mock("../../src/studio/nativeTaskDescriptors.js", () => ({ NativeTaskDescriptors: class { scan = news.chats; } }));
vi.mock("../../src/studio/nativeTaskPrivate.js", () => ({ isPrivate: (chat: { private: boolean }) => chat.private }));
vi.mock("../../src/studio/nativeWorkflow.js", () => ({ completed: () => false }));
vi.mock("../../src/studio/taskQueueStore.js", () => ({ taskQueue: () => ({ ended: news.ended }) }));
vi.mock("../../src/settings/settingsStore.js", () => ({ settingsOf: () => ({ source: news.source, get: () => ["answers", "questions", "schedules", "tests"] }) }));
vi.mock("../../src/crypto/keys.js", () => ({ verifyHexDigestAny: () => true }));
vi.mock("../../src/keys/operationalLedgerReader.js", () => ({ createOperationalEvidenceVerifier: () => () => [], legacyLedgerRowKeys: vi.fn() }));
vi.mock("../../src/ledger/encryption/ledgerCipher.js", () => ({ recomputeEventHash: () => "checked", evidenceWithOpenedMetadata: (_w: string, row: unknown) => row }));
vi.mock("../../src/ledger/ledger.js", () => ({ openLedger: () => ({ close: news.close, db: { prepare: () => ({ get: news.events, all: news.audits }) } }) }));
vi.mock("../../src/session/turnLifecycleMeta.js", () => ({ readTurnEndMeta: JSON.parse }));

const person = "3f0c2a52-6d1f-4c0a-9a53-0f3c5f1d2b77", principalId = "session:LOCAL_USER:" + person;
const now = 2_000_000, event = { id: "row", ts: now, event_hash: "checked", event_type: "turn/end", meta_json: '{"reason":"complete","text":"secret"}' };
const chat = { principalId, taskId: "task", sessionId: "s", agentId: "a", revision: 1 };
test("only verified public chat outcomes and waiting steps send news and no message contains the text or person", () => {
  news.source.mockReturnValue("you"); news.ended.mockReturnValue([]); news.audits.mockReturnValue([]);
  news.chats.mockReturnValue([{ ...chat, private: true }, { ...chat, trial: true }, { ...chat, demo: true }, { ...chat, detached: true },
    { ...chat, wordsDeletedAt: now }, chat, chat, chat, { ...chat, pendingTurn: true }, { ...chat, handed: {} },
    { ...chat, pendingTurn: true, lastFailure: { revision: 2 }, revision: 2, updatedAt: now }]);
  news.events.mockReturnValueOnce(event).mockReturnValueOnce({ ...event, event_hash: "wrong" })
    .mockReturnValueOnce({ ...event, meta_json: '{"cancelCause":{"kind":"user"}}' })
    .mockReturnValueOnce({ ...event, event_type: "approval/request" }).mockReturnValueOnce(event);
  const notices = personNotices("first", () => true, now);
  expect(notices).toMatchObject([{ status: "ANSWERED" }, { status: "PENDING", step: true }, { status: "PENDING" }, { status: "FAILED", id: "task/2" }]);
  expect(JSON.stringify(notices)).not.toContain("secret");
  expect(JSON.stringify(notices)).not.toContain(person);
  expect(news.events).toHaveBeenCalledTimes(5);
});

test("a fixed setting never opts someone in and opting in later does not send earlier events", () => {
  news.source.mockReturnValue("organisation");
  const job = { admission: { principalId, scheduleId: "plan", input: {} }, taskId: "a", eventId: "plan", state: "VERIFIED", ts: now - 10 };
  news.ended.mockReturnValue([job, { ...job, state: "CANCELLED" }, { ...job, ts: now + 5 }]);
  news.audits.mockReturnValue([{ ...event, ts: now + 5, meta_json: JSON.stringify({ auditType: "NIGHT_TESTS_ENDED", result: "unfinished", signedBy: person, agentId: "a" }) }]);
  const read = (time: number) => personNotices("second", kind => kind === "SCHEDULE_ENDED" || kind === "TEST_FAILED", time);
  expect(read(now)).toEqual([]);
  news.source.mockReturnValue("you");
  expect(read(now + 10)).toMatchObject([{ kind: "SCHEDULE_ENDED", since: now + 5, status: "ANSWERED" }, { kind: "TEST_FAILED", status: "STOPPED" }]);
});
