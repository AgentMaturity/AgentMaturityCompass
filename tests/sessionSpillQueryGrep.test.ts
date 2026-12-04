import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { SessionService } from "../src/session/sessionService.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { extractSpillRef } from "../src/session/spill/spillTypes.js";
import { lockVault } from "../src/vault/vault.js";
import { initBlobKey } from "../src/storage/blobs/blobKeys.js";
import { sha256Hex } from "../src/utils/hash.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import { scanTextLines } from "../src/tools/builtin/grepScan.js";
// grep runs in the built search worker, so the tool loads from dist at run time (as tests/searchTools.test.ts does).
const { sessionSpillQueryTools } = await import(new URL("../dist/tools/builtin/sessionSpillQueryTools.js", import.meta.url).href) as typeof import("../src/tools/builtin/sessionSpillQueryTools.js");

/** HL-21: session.spill_query grep runs over decrypted text in the search worker, under its deadline. */
const ENV = ["AMC_VAULT_PASSPHRASE", "AMC_NO_SIGN", "AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT"] as const;
let workspace: string;
let prior: Record<string, string | undefined>;
beforeEach(() => {
  prior = Object.fromEntries(ENV.map(key => [key, process.env[key]]));
  for (const key of ENV) delete process.env[key];
  process.env.AMC_VAULT_PASSPHRASE = "synthetic-spill-grep-passphrase";
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-spill-grep-")));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  initBlobKey(workspace);
});
afterEach(() => {
  lockVault(workspace); rmSync(workspace, { recursive: true, force: true });
  for (const key of ENV) { if (prior[key] === undefined) delete process.env[key]; else process.env[key] = prior[key]; }
});

function spill(content: Buffer): string {
  const service = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
  try {
    service.open({ sessionId: "origin", agentId: "default", harnessVersion: "synthetic-fixture", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
    service.startTurn({ trigger: "user" }); service.startStep();
    service.recordToolCall({ toolCallId: "call", toolName: "grep", args: "{}", dispatch: "native", parentToken: null });
    service.recordToolResult({ toolCallId: "call", outcome: "OK", exitCode: 0, timedOut: false, denied: false, content });
  } finally { service.disposeWithoutClosing(); }
  return extractSpillRef(readNativeSessionEvents(workspace, "origin").find(row => row.event_type === "tool/spill-commitment")!.meta_json)!.locator!;
}
async function grep(args: Record<string, unknown>) {
  const tool = sessionSpillQueryTools({ workspace, agentId: "default", sessionId: "origin" }).find(candidate => candidate.name === "session.spill_query")!;
  const execution = { token: "t", callId: "q", rootCallId: "q", name: tool.name, agentId: "default", workspace, actionClass: "READ_ONLY",
    requestedMode: "EXECUTE", effectiveMode: "EXECUTE", arguments: { op: "grep", ...args }, parentToken: null } as ToolExecution;
  return tool.body(execution);
}

describe("session.spill_query grep", () => {
  it("returns numbered matching lines, at most `lines` of them, from text past 2 MB", async () => {
    const text = Buffer.from(`${"filler line\n".repeat(200_000)}NEEDLE one\nfiller\nneedle two\n`);
    const locator = spill(text);
    const result = await grep({ locator, pattern: "needle", flags: "i" });
    expect(result.ok).toBe(true);
    const content = JSON.parse(result.output).content as string;
    expect(content).toContain("200001:NEEDLE one");
    expect(content).toContain("200003:needle two");
    const capped = JSON.parse((await grep({ locator, pattern: "filler", lines: 3 })).output);
    expect(capped).toMatchObject({ matches: 3, truncated: true });
  });

  it("stops a catastrophic pattern at the deadline while the main thread keeps running", async () => {
    const locator = spill(Buffer.from(`${"a".repeat(40)}b\n`.repeat(2_000)));
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 50);
    const started = Date.now();
    try {
      const result = await grep({ locator, pattern: "^(a+)+$" });
      const elapsed = Date.now() - started;
      expect(result.ok).toBe(false);
      expect(result.output).toContain("exceeded");
      expect(elapsed).toBeGreaterThanOrEqual(1_900);
      expect(elapsed).toBeLessThan(15_000);
      expect(ticks, "the decrypted text is never regex-scanned on the main thread").toBeGreaterThan(10);
      console.log(`catastrophic pattern stopped after ${elapsed} ms (deadline 2000 ms; this machine, under load)`);
    } finally { clearInterval(timer); }
  }, 30_000);
});

describe("the in-worker line scan", () => {
  it("numbers matches, clips long lines and stops at the cap", () => {
    expect(scanTextLines("a\nb a\nc", { pattern: "a", flags: "", maxMatches: 10 })).toEqual({ lines: ["1:a", "2:b a"], matches: 2, truncated: false });
    expect(scanTextLines("a\na\na", { pattern: "a", flags: "", maxMatches: 2 })).toEqual({ lines: ["1:a", "2:a"], matches: 2, truncated: true });
    expect((scanTextLines(`${"x".repeat(500)}`, { pattern: "x", flags: "", maxMatches: 1 }) as { lines: string[] }).lines[0]).toMatch(/^1:x{400}\[amc: line clipped\]$/);
    expect(scanTextLines("a", { pattern: "(", flags: "", maxMatches: 1 })).toMatchObject({ error: expect.stringContaining("invalid search pattern") });
  });
});
