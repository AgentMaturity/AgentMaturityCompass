import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { SessionService } from "../src/session/sessionService.js";
import { eraseSessionSpills, inventorySessionSpillReferences, restoreSessionSpills } from "../src/session/spill/spillLifecycle.js";
import { inspectSpillObject, readSpilled, removeSpillObject, SessionSpillStore, sessionSpillDirName, spillRoot } from "../src/session/spill/spillStore.js";
import type { SpillRefV2 } from "../src/session/spill/spillTypes.js";
import { blobCurrentKeySigPath, ensureBlobKey, prepareBlobKeyInitializationAsync } from "../src/storage/blobs/blobKeys.js";
import { assertNativeTaskData, assertQueuedInputWithinCap, nativeTaskStartSchema, prepareNativeTaskInput } from "../src/studio/nativeTaskInput.js";
import { NativeTaskServiceError } from "../src/studio/nativeTaskTypes.js";
import { buildSessionRootDescriptor, SessionAnchorError, verifySeal, verifySessionRows } from "../src/transparency/sessionRootDescriptor.js";
import type { EvidenceEvent } from "../src/types.js";
import { sha256Hex } from "../src/utils/hash.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function workspace(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-input-spill-anchor-")));
  roots.push(root);
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  return root;
}

function closedSession(root: string) {
  const service = new SessionService(root);
  service.open({ agentId: "default", harnessVersion: "test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
  const sessionId = service.sessionId;
  service.close({ reason: "complete" });
  const store = openSessionEventStore(root, undefined, { readOnly: true });
  try { return { sessionId, rows: store.readSessionEvents(sessionId), record: store.readSessionRecord(sessionId)! }; } finally { store.close(); }
}

function refusal(run: () => unknown): NativeTaskServiceError {
  try { run(); } catch (error) { expect(error).toBeInstanceOf(NativeTaskServiceError); return error as NativeTaskServiceError; }
  throw new Error("expected a refusal");
}

describe("native task input refusals", () => {
  const start = { clientRequestId: randomUUID(), agentId: "default", provider: "stub", prompt: "do it" };

  it("requires the scope digest exactly when workspace tools are selected", () => {
    const issues = (value: object) => {
      const parsed = nativeTaskStartSchema.safeParse(value);
      return parsed.success ? [] : parsed.error.issues.map(issue => issue.message);
    };
    const message = "Workspace tools require the displayed scope digest; no-tools tasks must omit it.";
    expect(issues({ ...start, tools: "workspace" })).toContain(message);
    expect(issues({ ...start, tools: "none", toolsDigest: "a".repeat(64) })).toContain(message);
    expect(issues({ ...start, tools: "workspace", toolsDigest: "a".repeat(64) })).toEqual([]);
  });

  it("refuses data that is not bounded plain data", () => {
    const deep = [[[[[[[[[["x"]]]]]]]]]];
    const holed = ["a"]; Object.defineProperty(holed, "extra", { value: "b", enumerable: true });
    for (const value of [deep, { run: () => 1 }, new Map(), holed, { big: "x".repeat(1024 * 1024 + 1) }]) {
      const error = refusal(() => assertNativeTaskData(value));
      expect(error.code).toBe("NATIVE_INPUT_INVALID");
      expect(error.statusCode).toBe(400);
    }
    expect(() => assertNativeTaskData({ prompt: "ok", parts: [1, true, null] })).not.toThrow();
  });

  it("refuses an empty prompt, a prompt beside ordered input and input above the queue cap", () => {
    expect(refusal(() => prepareNativeTaskInput({ prompt: "   " }, "stub")).code).toBe("NATIVE_PROMPT_INVALID");
    expect(refusal(() => prepareNativeTaskInput({ prompt: "x", input: { format: "x", parts: [] } } as never, "stub")).code).toBe("NATIVE_INPUT_INVALID");
    const tooLarge = refusal(() => assertQueuedInputWithinCap({ kind: "text", text: "12345" }, 4));
    expect(tooLarge.code).toBe("NATIVE_INPUT_TOO_LARGE");
    expect(tooLarge.statusCode).toBe(413);
    expect(tooLarge.message).toContain("The task input is 5 bytes once queued, above the 4-byte limit");
    expect(() => assertQueuedInputWithinCap({ kind: "text", text: "1234" }, 4)).not.toThrow();
  });
});

describe("spill lifecycle refusals", () => {
  it("refuses an erasure without exact ids, a bounded reason or a scope inside the supplied history", () => {
    const root = workspace(), base = { workspace: root, events: [] as EvidenceEvent[], reason: "subject request" };
    expect(() => eraseSessionSpills({ ...base, scope: { eventIds: "e1" as never } })).toThrow("Spill erasure event IDs must be an array");
    expect(() => eraseSessionSpills({ ...base, scope: { sessionIds: [" s1"] } })).toThrow("Spill erasure requires exact nonempty session IDs");
    expect(() => eraseSessionSpills({ ...base, scope: {} })).toThrow("Spill erasure requires an explicit event or session scope");
    expect(() => eraseSessionSpills({ ...base, reason: " ", scope: { eventIds: ["e1"] } })).toThrow("Spill erasure requires a bounded reason");
    expect(() => eraseSessionSpills({ ...base, reason: "r".repeat(2049), scope: { eventIds: ["e1"] } })).toThrow("Spill erasure requires a bounded reason");
    expect(() => eraseSessionSpills({ ...base, scope: { eventIds: ["e1"] } })).toThrow("Spill erasure event is outside supplied history: e1");
    expect(() => eraseSessionSpills({ ...base, scope: { sessionIds: ["s1"] } })).toThrow("Spill erasure session is outside supplied history: s1");
  });

  it("refuses two different signed rows that claim one event id", () => {
    const root = workspace(), { rows } = closedSession(root), row = rows[0]!;
    const inventory = inventorySessionSpillReferences({ workspace: root, events: [row, { ...row, event_hash: "f".repeat(64) }] });
    expect(inventory.ok).toBe(false);
    expect(inventory.errors).toContain(`${row.id}: conflicting signed event identities`);
  });
});

describe("spill restore refusals", () => {
  it("refuses a transport directory others can write and an index entry of the wrong shape", () => {
    const root = workspace(), source = join(root, "transport");
    mkdirSync(source, { mode: 0o700 });
    chmodSync(source, 0o777);
    expect(() => restoreSessionSpills({ workspace: root, events: [], source }))
      .toThrow("Spill transport requires an operator-owned directory without group or other write access");
    chmodSync(source, 0o700);
    writeFileSync(join(source, "index.json"), JSON.stringify({ format: "amc-spill-export-v1", contentVerification: "not-decrypted",
      entries: [{ ref: { v: 9 }, locator: null, eventIds: [], sessionIds: [], detail: null, status: "exported" }] }), { mode: 0o600 });
    expect(() => restoreSessionSpills({ workspace: root, events: [], source })).toThrow("Invalid spill export entry shape");
  });
});

describe("session root descriptor refusals", () => {
  it("names a missing lifecycle row and a sealed record with no rows", () => {
    const root = workspace(), { sessionId, record } = closedSession(root), errors: string[] = [];
    verifySeal([], null, [], sessionId, errors);
    verifySeal([], record, [], sessionId, errors);
    expect(errors).toEqual([`session ${sessionId} has no lifecycle row`, `session ${sessionId} has no events`]);
  });

  it("refuses to anchor a session with no rows or rows that do not start at session/open", () => {
    const root = workspace(), { sessionId, rows, record } = closedSession(root);
    const anchor = (selected: readonly EvidenceEvent[]) => {
      try { buildSessionRootDescriptor({ workspace: root, sessionId, rows: selected, record }); } catch (error) {
        expect(error).toBeInstanceOf(SessionAnchorError); return (error as SessionAnchorError).errors;
      }
      throw new Error("expected an anchor refusal");
    };
    expect(anchor([])).toContain(`session ${sessionId} has no events`);
    expect(anchor(rows.slice(1))).toContain(`session ${sessionId} does not begin with session/open`);
  });

  it("reports a row whose envelope names another session", () => {
    const root = workspace(), { rows } = closedSession(root), errors: string[] = [];
    verifySessionRows([], [{ ...rows[0]!, session_id: "other-session" }], errors);
    expect(errors).toContain(`Event ${rows[0]!.id} session envelope sessionId mismatch`);
  });
});

describe("session spill store refusals", () => {
  function spilled(root: string, store: SessionSpillStore, text: string): SpillRefV2 {
    const plaintext = Buffer.from(text), object = store.write("fixture", plaintext, () => undefined);
    return { v: 2, format: "amc-blob-v1", locator: object.locator, contentSha256: sha256Hex(plaintext), bytes: plaintext.length,
      previewBytes: 0, maxInlineBytes: 16, retrievalHint: "fixture", unretrievable: null,
      keyVersion: object.keyVersion, encodedBytes: object.encodedBytes, encodedSha256: object.encodedSha256 };
  }

  it("refuses an unsigned or asynchronous commitment and a second publication of one prepared object", () => {
    const root = workspace(); ensureBlobKey(root);
    const store = new SessionSpillStore(root, "spill-session");
    expect(() => store.write("x", Buffer.from("a"), undefined as never)).toThrow("spill write requires a signed commitment callback before publication");
    expect(() => store.write("x", Buffer.from("a"), async () => undefined)).toThrow("spill commitment callback must finish synchronously before publication");
    const prepared = store.prepare("x", Buffer.from("a"));
    prepared.persist();
    expect(() => prepared.persist()).toThrow("prepared spill publication already attempted");
  });

  it("accepts key metadata signed by the config signer and refuses a forged signature over the same digest", async () => {
    const root = workspace();
    await prepareBlobKeyInitializationAsync(root);
    const store = new SessionSpillStore(root, "spill-session");
    expect(store.prepare("config-signed", Buffer.from("payload")).object.keyVersion).toBe(1);
    const sidecar = JSON.parse(readFileSync(blobCurrentKeySigPath(root), "utf8")) as Record<string, unknown>;
    writeFileSync(blobCurrentKeySigPath(root), JSON.stringify({ ...sidecar, signature: Buffer.alloc(64).toString("base64") }));
    expect(() => store.prepare("forged", Buffer.from("payload")))
      .toThrow("encrypted spill key unavailable: blob key metadata signature verification failed");
  });

  it("refuses to encrypt a spill larger than the operations policy allows", () => {
    const root = workspace(); ensureBlobKey(root);
    expect(() => new SessionSpillStore(root, "spill-session").prepare("big", Buffer.alloc(10 * 1024 * 1024 + 1)))
      .toThrow("spill exceeds the operations policy maximum blob size");
  });

  it("reads, inspects and erases only references that match their signed commitment", () => {
    const root = workspace(); ensureBlobKey(root);
    const ref = spilled(root, new SessionSpillStore(root, "spill-session"), "retained output");
    expect(readSpilled(root, ref)).toMatchObject({ status: "ok" });
    expect(readSpilled(root, { ...ref, contentSha256: "0".repeat(64) })).toMatchObject({ status: "tampered", detail: "encrypted spill envelope metadata does not match its signed reference" });
    expect(inspectSpillObject(root, { ...ref, encodedBytes: ref.encodedBytes! + 1 })).toMatchObject({ status: "tampered", detail: "invalid signed encrypted spill size" });
    expect(readSpilled(root, { not: "a ref" } as never)).toMatchObject({ status: "tampered", detail: "invalid spill reference" });
    expect(inspectSpillObject(root, { not: "a ref" } as never)).toMatchObject({ status: "tampered", detail: "invalid spill reference" });
    const gap = { ...ref, locator: null, unretrievable: "store refused" };
    expect(readSpilled(root, gap)).toMatchObject({ status: "unretrievable", detail: "store refused" });
    expect(inspectSpillObject(root, gap)).toMatchObject({ status: "unretrievable", detail: "store refused" });
    expect(removeSpillObject(root, gap)).toBe("missing");
    expect(() => removeSpillObject(root, { not: "a ref" } as never)).toThrow("erasure requires a valid spill reference");
  });

  it("purges a whole session's objects and tolerates a session that has none", () => {
    const root = workspace(); ensureBlobKey(root);
    const store = new SessionSpillStore(root, "spill-session"), ref = spilled(root, store, "to purge");
    const directory = join(spillRoot(root), sessionSpillDirName("spill-session"));
    expect(existsSync(directory)).toBe(true);
    store.purge();
    expect(existsSync(directory)).toBe(false);
    expect(readSpilled(root, ref)).toMatchObject({ status: "missing" });
    expect(() => store.purge()).not.toThrow();
  });
});
