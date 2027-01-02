/**
 * Review M1-1/M1-3: the client's turn clock admits a person-wait pause only while it is justified, resumes the work
 * clock the moment it is not, and caps all waits of one turn. Fake timers; the wall clock is injected.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { admitPersonWait, NativeTurnClock } from "../src/sdk/nativeTurnClock.js";
import { AMCNativeUnresponsiveError } from "../src/sdk/nativeAgentErrors.js";

const HEARTBEAT = 100, WORK = 400, MINUTE = 60_000;
let wall = 0;
function clock(capMs = 10 * MINUTE) {
  const turn = new NativeTurnClock(HEARTBEAT, capMs, () => wall);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const errors: Error[] = [];
  turn.start(WORK, handle => { clearTimeout(timer); timer = handle; }, error => { errors.push(error); });
  return { turn, errors, stop: () => clearTimeout(timer) };
}
const wait = (id = "apr_1", expiresTs = wall + 5 * MINUTE) => ({ kind: "approval" as const, approvalRequestId: id, expiresTs });
const advance = async (ms: number) => { wall += ms; await vi.advanceTimersByTimeAsync(ms); };

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }); wall = 1_000_000; });
afterEach(() => { vi.useRealTimers(); });

describe("admitting a notice", () => {
  test("a malformed wait is read as invalid, not as a protocol violation; no session means nothing to apply it to", () => {
    expect(admitPersonWait({ sessionId: "s", wait: { kind: "approval", approvalRequestId: "a", expiresTs: 1 } })).toEqual({ sessionId: "s", wait: { kind: "approval", approvalRequestId: "a", expiresTs: 1 } });
    expect(admitPersonWait({ sessionId: "s", wait: null })).toEqual({ sessionId: "s", wait: null });
    for (const bad of [{ kind: "approval", approvalRequestId: "a" }, { kind: "approval", approvalRequestId: "a", expiresTs: "soon" }, { kind: "other", approvalRequestId: "a", expiresTs: 1 },
      { kind: "approval", approvalRequestId: "", expiresTs: 1 }, { kind: "approval", approvalRequestId: "x".repeat(257), expiresTs: 1 }, "wait"]) {
      expect(admitPersonWait({ sessionId: "s", wait: bad })).toEqual({ sessionId: "s", wait: "invalid" });
    }
    expect(admitPersonWait({ wait: null })).toBeNull();
    expect(admitPersonWait(null)).toBeNull();
  });
});

describe("the pause", () => {
  test("a justified wait stops the work clock for longer than the work limit", async () => {
    const { turn, errors, stop } = clock();
    for (let i = 0; i < 20; i++) { turn.notice(wait()); await advance(HEARTBEAT); }
    expect(errors).toEqual([]);
    expect(turn.waited()).toBe(20 * HEARTBEAT);
    stop();
  });

  test("a notice past its expiry by more than the grace, malformed, or refused by the caller's check resumes the work clock at once", async () => {
    // MUTATION: drop the expiry test in NativeTurnClock.notice AND the expiry timer in waiting() (each alone still holds) and this goes red.
    for (const notice of [{ wait: wait("apr_1", wall - 61_000), trusted: true }, { wait: "invalid" as const, trusted: true }, { wait: wait(), trusted: false }]) {
      const { turn, errors, stop } = clock();
      turn.notice(wait()); await advance(200);
      turn.notice(notice.wait, notice.trusted);
      for (let i = 0; i < 4; i++) { await advance(HEARTBEAT); turn.notice(notice.wait, notice.trusted); }
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ name: "AMCNativeUnresponsiveError", during: "work", limitMs: WORK });
      stop();
    }
  });

  test("a different approval with no wait: null in between is not a heartbeat; after null it is", async () => {
    // MUTATION: drop the approval-id comparison and the switched notice keeps the turn paused.
    const { turn, errors, stop } = clock();
    turn.notice(wait("apr_1")); await advance(HEARTBEAT);
    for (let i = 0; i < 5; i++) { turn.notice(wait("apr_2")); await advance(HEARTBEAT); }
    expect(errors[0]).toMatchObject({ during: "work" });
    stop();
    const second = clock();
    second.turn.notice(wait("apr_1")); await advance(HEARTBEAT);
    second.turn.notice(null); await advance(50);
    for (let i = 0; i < 10; i++) { second.turn.notice(wait("apr_2")); await advance(HEARTBEAT); }
    expect(second.errors).toEqual([]);
    second.stop();
  });

  test("the approval's own expiry (plus the grace) ends the pause even while notices keep coming", async () => {
    const { turn, errors, stop } = clock();
    const expiring = wait("apr_1", wall + 1_000);
    for (let i = 0; i < 700 && errors.length === 0; i++) { turn.notice(expiring); await advance(HEARTBEAT); }
    expect(errors[0]).toMatchObject({ during: "work", limitMs: WORK });
    expect(turn.waited()).toBe(61_000);
    stop();
  });

  test("all waits of one turn are capped, and the turn then ends with that named reason", async () => {
    // MUTATION: drop the cap timer in NativeTurnClock.waiting and the turn waits past its cap.
    const { turn, errors, stop } = clock(2_000);
    for (let i = 0; i < 15; i++) { turn.notice(wait("apr_1")); await advance(HEARTBEAT); }
    turn.notice(null); await advance(10);
    for (let i = 0; i < 15 && errors.length === 0; i++) { turn.notice(wait("apr_2")); await advance(HEARTBEAT); }
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(AMCNativeUnresponsiveError);
    expect(errors[0]).toMatchObject({ during: "person-wait-limit", limitMs: 2_000,
      message: "The native turn waited on people for 1 minute in total, the most this workspace's approval lifetimes allow one turn, so the client stopped it." });
    stop();
  });

  test("with no wait allowed at all (cap 0), a notice never pauses the turn", async () => {
    const { turn, errors, stop } = clock(0);
    for (let i = 0; i < 6; i++) { turn.notice(wait()); await advance(HEARTBEAT); }
    expect(errors[0]).toMatchObject({ during: "work" });
    stop();
  });

  test("notices that stop coming still stop the runtime as unresponsive", async () => {
    const { turn, errors, stop } = clock();
    turn.notice(wait()); await advance(3 * HEARTBEAT + 1);
    expect(errors[0]).toMatchObject({ during: "person-wait", limitMs: 3 * HEARTBEAT });
    stop();
  });
});

test("the Studio work limit asks the chat to stop before ending an unresponsive process", async () => {
  const cancel = vi.fn(), expire = vi.fn();
  const turn = new NativeTurnClock(HEARTBEAT, MINUTE);
  turn.start(WORK, () => {}, expire, cancel);
  await advance(WORK);
  expect(cancel).toHaveBeenCalledOnce();
  expect(expire).not.toHaveBeenCalled();
  turn.notice(wait(), true);
  await advance(5_000);
  expect(expire).toHaveBeenCalledOnce();
});
