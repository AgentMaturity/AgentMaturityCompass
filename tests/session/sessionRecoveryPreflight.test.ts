import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { openSessionEventStore } from "../../src/persistence/openSessionEventStore.js";
import { recoverSession } from "../../src/session/sessionRecovery.js";
import { markSessionJournal } from "../../src/session/writerFence.js";
import { SessionService } from "../../src/session/sessionService.js";
import { cleanupGovernanceFixtures, governanceFixture } from "../governor/governanceFixture.js";
import { startOwnerProcess } from "../helpers/sessionOwnerProcess.js";

const LOADED_MS = 120_000;
const claimant = { pid: process.pid, hostId: "fixture", bootId: randomUUID(), startedAt: Date.now() };

afterEach(cleanupGovernanceFixtures);

test("missing, fresh and closed sessions need no recovery writes", () => {
  const { workspace } = governanceFixture();
  const store = openSessionEventStore(workspace);
  const writer = new SessionService(workspace);
  try {
    const absent = randomUUID();
    expect(recoverSession({ workspace, sessionId: absent, claimant })).toMatchObject({
      verdict: "INDETERMINATE", reason: "no events for session", wonClaim: false,
    });
    expect(store.readSessionEvents(absent)).toHaveLength(0);
    writer.open({ agentId: "default", harnessVersion: "preflight", compositionDigest: "a".repeat(64), policyDigest: "b".repeat(64) });
    const sessionId = writer.sessionId;
    const request = { workspace, sessionId, claimant };
    writer.recordSystemPrompt("stay local");
    const before = store.readSessionEvents(sessionId);
    expect(recoverSession({ ...request, staleAfterMs: LOADED_MS })).toMatchObject({
      verdict: "INDETERMINATE", reason: expect.stringContaining("session is not stale"), claimEventId: null,
    });
    expect(store.readSessionEvents(sessionId)).toEqual(before);
    writer.close({ reason: "closed" });
    const closed = store.readSessionEvents(sessionId);
    expect(recoverSession({ ...request, close: true, force: true })).toMatchObject({
      verdict: "RECOVERED", closed: true, wonClaim: false, reason: "session already closed",
    });
    expect(store.readSessionEvents(sessionId)).toEqual(closed);
  } finally {
    writer.disposeWithoutClosing();
    store.close();
  }
}, LOADED_MS);

test("a borrowed store returning stale or incomplete rows cannot authorize synthetic events", async () => {
  const { workspace } = governanceFixture();
  const owner = await startOwnerProcess(workspace, "tool");
  await owner.kill();
  const sessionId = String(owner.ready.sessionId);
  const store = openSessionEventStore(workspace);
  try {
    const rows = store.readSessionEvents(sessionId);
    const request = { workspace, sessionId, store, claimant, force: true };
    markSessionJournal(workspace, sessionId, rows.at(-1)!);
    const read = vi.spyOn(store, "readSessionEvents");
    read.mockReturnValueOnce(rows.slice(0, -1));
    expect(recoverSession(request)).toMatchObject({
      verdict: "TAMPERED", wonClaim: false, reason: expect.stringContaining("ROLLBACK_DETECTED"),
    });
    // The accepted head still matches, but the store lost an earlier row.
    read.mockReturnValueOnce(rows.slice(1));
    expect(recoverSession(request)).toMatchObject({
      verdict: "TAMPERED", wonClaim: false, reason: "per-session chain broken",
    });
    expect(store.readSessionEvents(sessionId)).toEqual(rows);

    // Another writer wins after preflight but before our first append.
    // A missing session index row still leaves the signed runtime on the event.
    vi.spyOn(store, "readSessionRecord").mockReturnValueOnce(null);
    const append = store.appendSessionEvent.bind(store);
    vi.spyOn(store, "appendSessionEvent").mockImplementationOnce(input => {
      expect(recoverSession({ workspace, sessionId, claimant, force: true }).wonClaim).toBe(true);
      return append(input);
    });
    expect(recoverSession(request)).toMatchObject({ verdict: "INDETERMINATE", wonClaim: false, claimEventId: null });
    const after = store.readSessionEvents(sessionId);
    expect(after.filter(row => row.event_type === "session/recovery-claim")).toHaveLength(1);
    expect(after.filter(row => row.event_type === "tool/result")).toHaveLength(1);
  } finally {
    store.close();
  }
}, LOADED_MS);
