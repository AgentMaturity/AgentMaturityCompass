import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { SessionService } from "../src/session/sessionService.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { retrieveSpilledContent } from "../src/session/spill/spillEvidence.js";
import { lockVault } from "../src/vault/vault.js";
import { initBlobKey } from "../src/storage/blobs/blobKeys.js";
import { sha256Hex } from "../src/utils/hash.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
// The capture's redaction runs in the built search worker, so the tool loads from dist (as tests/searchTools.test.ts does).
const { bashTool } = await import(new URL("../dist/tools/builtin/bashTool.js", import.meta.url).href) as typeof import("../src/tools/builtin/bashTool.js");
const { fullCaptures, CAPTURE_REDACTION_DEADLINE_MS } = await import(new URL("../dist/tools/builtin/fullCapture.js", import.meta.url).href) as typeof import("../src/tools/builtin/fullCapture.js");

/** HL-20 fix round: the capture is redacted in a worker, per stream, under a deadline and the call's abort signal. */
const ENV = ["AMC_VAULT_PASSPHRASE", "AMC_NO_SIGN", "AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT"] as const;
const SESSION = "worker-capture";
let workspace: string;
let service: SessionService;
let prior: Record<string, string | undefined>;
beforeEach(() => {
  prior = Object.fromEntries(ENV.map(key => [key, process.env[key]]));
  for (const key of ENV) delete process.env[key];
  process.env.AMC_VAULT_PASSPHRASE = "synthetic-worker-capture-passphrase";
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-worker-capture-")));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  initBlobKey(workspace);
  service = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
  service.open({ sessionId: SESSION, agentId: "default", harnessVersion: "synthetic-fixture", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
  service.startTurn({ trigger: "user" }); service.startStep();
});
afterEach(() => {
  service.disposeWithoutClosing();
  lockVault(workspace); rmSync(workspace, { recursive: true, force: true });
  for (const key of ENV) { if (prior[key] === undefined) delete process.env[key]; else process.env[key] = prior[key]; }
});

async function run(command: string, signal?: AbortSignal): Promise<{ output: string; elapsed: number; maxGap: number }> {
  const tool = bashTool({ fullCapture: fullCaptures({ workspace, sessionId: () => SESSION, writer: () => service }) });
  const execution = { token: "t", callId: `c-${Date.now()}`, rootCallId: "r", name: "bash", agentId: "default", workspace, actionClass: "WRITE_HIGH",
    requestedMode: "EXECUTE", effectiveMode: "EXECUTE", arguments: { command }, parentToken: null, ...(signal ? { signal } : {}) } as ToolExecution;
  let last = Date.now(), maxGap = 0;
  const timer = setInterval(() => { const now = Date.now(); maxGap = Math.max(maxGap, now - last); last = now; }, 50);
  const started = Date.now();
  try {
    const result = await tool.body(execution);
    return { output: result.output, elapsed: Date.now() - started, maxGap };
  } finally { clearInterval(timer); }
}
const captures = () => readNativeSessionEvents(workspace, SESSION)
  .filter(row => row.event_type === "tool/spill-commitment" && JSON.parse(row.meta_json).subject === "tool/full-capture");

describe.skipIf(process.platform === "win32")("the capture's redaction in the worker", () => {
  it("redacts the checker's probe: an AWS key split by a stderr write between two stdout writes", async () => {
    const { output } = await run("printf 'AKIA'; sleep 0.3; printf -- '--progress--\\n' >&2; sleep 0.3; printf 'SYNTHETICKEY0001\\n'; yes A | head -c 200000");
    expect(output).toContain("[amc: full output kept, locator=");
    const object = retrieveSpilledContent(workspace, captures()[0]!).toString("utf8");
    expect(object).not.toContain("SYNTHETICKEY0001");
    expect(object.startsWith("[amc: stdout]\n[AMC_REDACTED:aws_key]\n")).toBe(true);
    expect(object).toContain("\n[amc: stderr]\n--progress--\n");
  });

  it("stops a quadratic redaction (300 KB of eyJ) at the deadline; the main thread keeps running and nothing is kept", async () => {
    const { output, elapsed, maxGap } = await run("yes eyJ | tr -d '\\n' | head -c 300000");
    expect(output).toContain("full output not kept (redaction timed out)");
    expect(elapsed).toBeLessThan(CAPTURE_REDACTION_DEADLINE_MS + 1_000 + 2_000); // the deadline, one second, and the command itself
    expect(maxGap, "a 50 ms timer kept firing during the redaction").toBeLessThan(1_000);
    expect(captures()).toEqual([]);
  }, 30_000);

  it("stops the redaction when the call is aborted, and keeps nothing", async () => {
    const controller = new AbortController();
    const pending = run("yes eyJ | tr -d '\\n' | head -c 300000", controller.signal);
    setTimeout(() => controller.abort(), 2_500);
    const { output } = await pending;
    expect(output).toContain("full output not kept (redaction cancelled)");
    expect(captures()).toEqual([]);
  }, 30_000);
});
