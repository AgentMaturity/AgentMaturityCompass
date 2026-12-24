/** How the record of a chat ends: what happens to its program, its state and its pass, and when a check has to wait. */
import { describe, expect, test, vi } from "vitest";
import type { Entry } from "../src/studio/nativeTaskEntry.js";
import { NativeTaskServiceError } from "../src/studio/nativeTaskTypes.js";

const verdict = vi.hoisted(() => vi.fn());
vi.mock("../src/studio/nativeTaskVerdict.js", () => ({ verifyNativeTaskEvidence: verdict }));
const { nativeTaskSealing } = await import("../src/studio/nativeTaskSealing.js");

/** A chat at rest with a running program, and the parts of the service that the sealing calls. `heads` are the last rows of the store, look by look. */
function chat(over: Record<string, unknown> = {}, closes = true, heads: readonly string[] = []): { entry: Entry; close: ReturnType<typeof vi.fn>; calls: string[]; sealing: ReturnType<typeof nativeTaskSealing> } {
  let look = 0;
  const calls: string[] = [], close = vi.fn(async () => { calls.push("close"); });
  const entry = { state: "idle", client: { close }, session: {}, projectionAt: 5, projection: { closed: closes }, descriptor: { sessionId: "chat-1", closed: false }, ...over } as unknown as Entry;
  const sealing = nativeTaskSealing({
    workspace: "/nowhere",
    operatorTrust: () => { if (!heads.length) throw new Error("no trust here"); return {} as never; },
    persist: (one, patch) => { calls.push(`keep ${JSON.stringify(patch)}`); Object.assign(one.descriptor, patch); },
    retireLease: () => { calls.push("pass ends"); },
    view: one => ({ state: one.state }) as never,
    refresh: one => { const next = heads[look++]; if (next !== undefined) one.projection = { closed: closes, storeHeadEventHash: next } as never; return true; },
    settledRefresh: async () => true, observedTrialClose: async () => false
  });
  return { entry, close, calls, sealing };
}

describe("the end of a chat's record", () => {
  test("a chat that goes on elsewhere is sealed, and its pass ends", async () => {
    const { entry, calls, sealing } = chat();
    await sealing.endFor(entry, "chat-2");
    expect(calls).toEqual(['keep {"continuedBy":"chat-2"}', "close", 'keep {"closed":true}', "pass ends"]);
    expect([entry.state, entry.client, entry.projectionAt]).toEqual(["closed", undefined, 0]);
  });

  test("it stays open when the program could not finish its record", async () => {
    const { entry, sealing } = chat({}, false);
    await sealing.endFor(entry, "chat-2");
    expect(entry.state).toBe("released");
    const broken = chat();
    broken.close.mockRejectedValue(new Error("the program did not end"));
    await expect(broken.sealing.endFor(broken.entry, "chat-2")).rejects.toThrow("did not end");
    expect(broken.entry.state).toBe("released");
    expect(broken.calls.at(-1)).toBe("pass ends");
  });

  test.each([["without a program", { client: undefined }], ["while it finishes", { finishing: true }], ["while it is being checked", { state: "verifying" }]])("only the note is kept %s", async (_, over) => {
    const { entry, calls, sealing } = chat(over), before = entry.state;
    await sealing.endFor(entry, "chat-2");
    expect(calls).toEqual(['keep {"continuedBy":"chat-2"}']);
    expect(entry.state).toBe(before);
  });
});

describe("the check of a chat", () => {
  test("a second check at the same time only shows the first one", async () => {
    const { entry, calls, sealing } = chat({ state: "verifying" });
    expect(await sealing.verifyEntry(entry)).toEqual({ state: "verifying" });
    expect(calls).toEqual([]);
  });

  test.each([["an answer runs", { turn: {} }], ["it ends", { finishing: true }], ["it starts", { state: "starting" }]])("waits while %s", async (_, over) => {
    const { entry, calls, sealing } = chat(over);
    await expect(sealing.verifyEntry(entry)).rejects.toMatchObject({ code: "NATIVE_VERIFY_BUSY", statusCode: 409 });
    expect(calls).toEqual([]);
  });

  test("a chat without a record has nothing to check", async () => {
    const { entry, sealing } = chat({ descriptor: { sessionId: null, closed: false } });
    await expect(sealing.verifyEntry(entry)).rejects.toBeInstanceOf(NativeTaskServiceError);
    expect(entry.state).toBe("idle");
  });

  test("counts only when nobody wrote into the record meanwhile", async () => {
    verdict.mockResolvedValue({ verification: "verified", scope: "chat", error: null });
    const calm = chat({}, true, ["row-9", "row-9"]);
    await calm.sealing.verifyEntry(calm.entry);
    expect([calm.entry.verification, calm.entry.verificationStoreHead, calm.entry.error]).toEqual(["verified", "row-9", null]);
    const busy = chat({}, true, ["row-9", "row-10"]);
    await busy.sealing.verifyEntry(busy.entry);
    expect([busy.entry.verification, busy.entry.verificationStoreHead]).toEqual(["failed", undefined]);
    expect(busy.entry.error).toContain("Recorded history changed during verification.");
  });

  test("keeps the sentence about a missing signer apart from a fault", async () => {
    verdict.mockResolvedValue({ verification: "failed", scope: "chat", verificationReason: "MONITOR_PIN_REQUIRED", error: "Name the signer first." });
    const calm = chat({}, true, ["row-9", "row-9"]);
    await calm.sealing.verifyEntry(calm.entry);
    expect([calm.entry.verification, calm.entry.pinOnlyMessage, calm.entry.error]).toEqual(["failed", "Name the signer first.", null]);
    const busy = chat({}, true, ["row-9", "row-10"]);
    await busy.sealing.verifyEntry(busy.entry);
    expect(busy.entry.pinOnlyMessage).toBeUndefined();
    expect(busy.entry.error).toContain("The signer could not be confirmed.");
  });

  test("says that it failed, and never that all is well, when it cannot be done", async () => {
    const { entry, calls, sealing } = chat();
    await sealing.verifyEntry(entry);
    expect([entry.verification, entry.error, entry.state]).toEqual(["failed", "Cold native verification did not complete. No verified result is claimed.", "closed"]);
    expect(calls.at(-1)).toBe("pass ends");
  });
});
