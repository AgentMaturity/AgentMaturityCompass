// The runtime side of a person wait (amc-person-wait-v1): which approval a turn waits on, the notices a negotiated client
// receives while it waits, and the end of confirmation for a wait stuck past its approval's expiry.
import { describe, expect, test, vi } from "vitest";
import * as chain from "../src/approvals/approvalChainStore.js";
import type { ApprovalAsk, ApprovalDecision } from "../src/approvals/seam/approvalSeamTypes.js";
import { negotiatedPersonWaitBeatMs, PERSON_WAIT_STALE_MS, PersonWaits, personWaitBeacon } from "../src/acp/acpPersonWait.js";
import { nativeAcpCapabilities } from "../src/acp/acpRuntimeContracts.js";

const ask = (toolCallId: string) => ({ toolCallId }) as ApprovalAsk;
const decision = { answer: "allow" } as ApprovalDecision;

describe("PersonWaits", () => {
  test("a raised request is the turn's wait until its answer settles, whatever the answer", async () => {
    vi.spyOn(chain, "loadApprovalRequestRecord").mockImplementation(({ approvalRequestId }) =>
      ({ expiresTs: approvalRequestId === "late" ? 2_000 : 1_000 }) as ReturnType<typeof chain.loadApprovalRequestRecord>);
    const waits = new PersonWaits("/workspace", "default");
    let answer!: (value: ApprovalDecision) => void, fail!: (error: Error) => void;
    const seam = waits.track({ request: (value: ApprovalAsk) => value.toolCallId === "a"
      ? new Promise<ApprovalDecision>(resolve => { answer = resolve; }) : new Promise<ApprovalDecision>((_, reject) => { fail = reject; }) });
    const first = seam.request(ask("a")), second = seam.request(ask("b"));
    expect(waits.current()).toBeNull();
    waits.raised({ approvalRequestId: "late", toolCallId: "a" });
    waits.raised({ approvalRequestId: "early", toolCallId: "b" });
    expect(waits.current()).toEqual({ kind: "approval", approvalRequestId: "early", expiresTs: 1_000 });
    fail(new Error("the approval chain did not verify"));
    await expect(second).rejects.toThrow("the approval chain did not verify");
    expect(waits.current()).toEqual({ kind: "approval", approvalRequestId: "late", expiresTs: 2_000 });
    answer(decision);
    await expect(first).resolves.toBe(decision);
    expect(waits.current()).toBeNull();
    vi.restoreAllMocks();
  });

  test("a request that cannot be read is not confirmed as a wait", () => {
    vi.spyOn(chain, "loadApprovalRequestRecord").mockImplementation(() => { throw new Error("invalid approval request signature"); });
    const waits = new PersonWaits("/workspace", "default");
    waits.raised({ approvalRequestId: "torn", toolCallId: "a" });
    expect(waits.current()).toBeNull();
    vi.restoreAllMocks();
  });
});

describe("personWaitBeacon", () => {
  test("announces a wait at once, repeats it every heartbeat, and says when it ends", () => {
    let now = 0, wait: { kind: "approval"; approvalRequestId: string; expiresTs: number } | null = null;
    const sent: unknown[] = [];
    const tick = personWaitBeacon((method, params) => sent.push([method, params]), "s1", 1_000, () => wait, () => now);
    tick(); expect(sent).toEqual([]);
    wait = { kind: "approval", approvalRequestId: "r1", expiresTs: 10_000 };
    tick(); now = 900; tick(); now = 1_000; tick();
    wait = null; now = 1_100; tick(); tick();
    expect(sent).toEqual([["_amc/session/person_wait", { sessionId: "s1", wait: { kind: "approval", approvalRequestId: "r1", expiresTs: 10_000 } }],
      ["_amc/session/person_wait", { sessionId: "s1", wait: { kind: "approval", approvalRequestId: "r1", expiresTs: 10_000 } }],
      ["_amc/session/person_wait", { sessionId: "s1", wait: null }]]);
  });

  test("stops confirming a wait stuck past its approval's expiry, without saying it ended", () => {
    let now = 0;
    const sent: unknown[] = [];
    const tick = personWaitBeacon((method, params) => sent.push(params), "s1", 1_000,
      () => ({ kind: "approval", approvalRequestId: "r1", expiresTs: 5_000 }), () => now);
    tick(); now = 5_000 + PERSON_WAIT_STALE_MS - 1; tick(); now = 5_000 + PERSON_WAIT_STALE_MS; tick(); now += 10_000; tick();
    expect(sent).toHaveLength(2);
  });
});

describe("negotiation", () => {
  test("only a client that opted in with a bounded heartbeat gets notices", () => {
    expect(negotiatedPersonWaitBeatMs({ personWaits: { format: "amc-person-wait-v1", heartbeatMs: 15_000 } })).toBe(15_000);
    expect(negotiatedPersonWaitBeatMs(null)).toBeNull();
    expect(negotiatedPersonWaitBeatMs({ personWaits: { format: "amc-person-wait-v2", heartbeatMs: 1_000 } })).toBeNull();
    expect(negotiatedPersonWaitBeatMs({ personWaits: { format: "amc-person-wait-v1", heartbeatMs: 10 } })).toBeNull();
    expect(negotiatedPersonWaitBeatMs({ personWaits: { format: "amc-person-wait-v1", heartbeatMs: 60_001 } })).toBeNull();
  });

  test("the runtime advertises the contract only when asked to", () => {
    const meta = (personWaits: boolean) => (nativeAcpCapabilities({ loadSession: true, forkSession: false, personWaits })._meta as Record<string, Record<string, unknown>>)["dev.agentmaturity.amc"]!;
    expect(meta(true).personWaits).toBe("amc-person-wait-v1");
    expect(meta(false).personWaits).toBeUndefined();
  });
});
