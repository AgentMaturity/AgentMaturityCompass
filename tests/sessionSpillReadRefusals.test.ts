/**
 * Refusal branches of spillRead.ts not reached by sessionSpillRead.test.ts: the whole-object read (HL-21) and the
 * input checks that run before any authentication. Disposable signed native history, fixture as in that file.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { SessionService } from "../src/session/sessionService.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { extractSpillRef } from "../src/session/spill/spillTypes.js";
import { readSessionSpillObject, readSessionSpillRange } from "../src/session/spill/spillRead.js";
import { lockVault } from "../src/vault/vault.js";
import { sha256Hex } from "../src/utils/hash.js";
import type { EvidenceEvent } from "../src/types.js";

const FULL = Buffer.from("retained-output-line\n".repeat(200));
const ENV = ["AMC_VAULT_PASSPHRASE", "AMC_NO_SIGN", "AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT"] as const;

describe("spill read refusals and whole-object read", () => {
  let base: string, workspace: string;
  let prior: Record<string, string | undefined>;
  beforeEach(() => {
    prior = Object.fromEntries(ENV.map(key => [key, process.env[key]]));
    for (const key of ENV) delete process.env[key];
    process.env.AMC_VAULT_PASSPHRASE = "synthetic-spill-refusal-passphrase";
    base = mkdtempSync(join(tmpdir(), "amc-spill-refuse-")); workspace = join(base, "workspace");
  });
  afterEach(() => {
    lockVault(workspace); rmSync(base, { recursive: true, force: true });
    for (const key of ENV) { if (prior[key] === undefined) delete process.env[key]; else process.env[key] = prior[key]; }
  });

  function fixture() {
    initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
    const service = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"),
      { maxInlineBytes: 1024, previewHeadBytes: 32, previewTailBytes: 16 });
    try {
      service.open({ sessionId: "object-origin", agentId: "default", harnessVersion: "synthetic-fixture",
        compositionDigest: sha256Hex("fixture-composition"), policyDigest: sha256Hex("fixture-policy") });
      service.startTurn({ trigger: "user" }); service.startStep();
      service.recordToolCall({ toolCallId: "obj-fixture", toolName: "fixture", args: "{}", dispatch: "native", parentToken: null });
      service.recordToolResult({ toolCallId: "obj-fixture", outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: FULL });
    } finally { service.disposeWithoutClosing(); }
    const reader = openSessionEventStore(workspace, "sqlite", { readOnly: true });
    let events: readonly EvidenceEvent[];
    try { events = reader.readAllEvents(); } finally { reader.close(); }
    const locator = extractSpillRef(events.find(event => event.event_type === "tool/result")!.meta_json)!.locator!;
    return { events, locator };
  }

  it("returns the whole verified object within the cap and refuses it above the cap before decrypting", () => {
    const f = fixture();
    const object = readSessionSpillObject({ workspace, events: f.events, locator: f.locator, maxBytes: FULL.length });
    expect(object.bytes).toEqual(FULL);
    expect(object.contentSha256).toBe(sha256Hex(FULL));
    expect(() => readSessionSpillObject({ workspace, events: f.events, locator: f.locator, maxBytes: FULL.length - 1 }))
      .toThrow(`Spill object is larger than ${FULL.length - 1} bytes; read it by range with session.spill_read.`);
  });

  it("refuses a malformed locator and an empty history on the whole-object read", () => {
    const f = fixture();
    expect(() => readSessionSpillObject({ workspace, events: f.events, locator: "not-a-locator", maxBytes: 10 }))
      .toThrow(/Invalid spill locator/);
    expect(() => readSessionSpillObject({ workspace, events: [], locator: f.locator, maxBytes: 10 }))
      .toThrow(/No signed session history is available/);
  });

  it("refuses a malformed locator, a bad offset and an empty history on the range read", () => {
    const f = fixture();
    expect(() => readSessionSpillRange({ workspace, events: f.events, locator: "spill:nope" })).toThrow(/Invalid spill locator/);
    for (const offset of [-1, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => readSessionSpillRange({ workspace, events: f.events, locator: f.locator, offset })).toThrow(/nonnegative safe integer/);
    }
    expect(() => readSessionSpillRange({ workspace, events: [], locator: f.locator })).toThrow(/No signed session history/);
  });
});
