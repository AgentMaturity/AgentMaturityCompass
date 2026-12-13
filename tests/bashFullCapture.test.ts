import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { SessionService } from "../src/session/sessionService.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { retrieveSpilledContent } from "../src/session/spill/spillEvidence.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { spillPreview } from "../src/session/spill/spillPolicy.js";
import { sessionSpillDirName, spillRoot } from "../src/session/spill/spillStore.js";
import { DEFAULT_SPILL_POLICY, extractSpillRef } from "../src/session/spill/spillTypes.js";
import { lockVault } from "../src/vault/vault.js";
import { initBlobKey } from "../src/storage/blobs/blobKeys.js";
import { sha256Hex } from "../src/utils/hash.js";
import { ToolRegistry } from "../src/tools/toolRegistry.js";
import { ToolPipeline } from "../src/tools/toolPipeline.js";
import { bashTool, type BashToolDeps } from "../src/tools/builtin/bashTool.js";
import { sessionSpillReadTool } from "../src/tools/builtin/sessionSpillReadTool.js";
import { CAPTURE_REDACTION_DEADLINE_MS, FullCapture, fullCaptures, MAX_SESSION_CAPTURE_BYTES, type FullCaptureWriter } from "../src/tools/builtin/fullCapture.js";
import { MAX_FULL_CAPTURE_BYTES, redactCaptureSections, STDERR_HEADER, STDOUT_HEADER } from "../src/tools/builtin/captureRedaction.js";
import { closeSync, openSync, writeSync } from "node:fs";
import { secretRedactionFilter } from "../src/shield/redaction/toolOutputRedaction.js";
import type { SandboxOutcome } from "../src/sandbox/sandboxTypes.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import { redactingSessionFor } from "../src/dataflow/redactingSession.js";
import { initProcessorRegistry } from "../src/dataflow/processorRegistry.js";

/**
 * HL-20: a bash call whose output passes the per-stream cap keeps the whole output (redacted, up to a ceiling) as an
 * encrypted spill object behind a signed `tool/full-capture` commitment, and says where on its first and last line.
 */
const ENV = ["AMC_VAULT_PASSPHRASE", "AMC_NO_SIGN", "AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT"] as const;
const SESSION = "capture-session";
const LINE = /^\[amc: full output kept, locator=(amc-spill:v2:[0-9a-f]{64}:[0-9a-f]{32}-[A-Za-z0-9._-]+), (.+); read with session\.spill_read\]$/;
const AWS = "AKIA" + "SYNTHETICKEY0001";
/** The worker's redaction run in this process (the worker itself loads only from the build: bashFullCaptureWorker.test.ts). */
const inProcess = async (input: Parameters<typeof redactCaptureSections>[0]) => redactCaptureSections(input);
const LEASE = "lease-abcdef0123456789";

let workspace: string;
let service: SessionService;
let prior: Record<string, string | undefined>;
beforeEach(() => {
  prior = Object.fromEntries(ENV.map(key => [key, process.env[key]]));
  for (const key of ENV) delete process.env[key];
  process.env.AMC_VAULT_PASSPHRASE = "synthetic-full-capture-passphrase";
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-full-capture-")));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  initBlobKey(workspace);
  service = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
  service.open({ sessionId: SESSION, agentId: "default", harnessVersion: "synthetic-fixture",
    compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") });
  service.startTurn({ trigger: "user" }); service.startStep();
});
afterEach(() => {
  service.disposeWithoutClosing();
  lockVault(workspace); rmSync(workspace, { recursive: true, force: true });
  for (const key of ENV) { if (prior[key] === undefined) delete process.env[key]; else process.env[key] = prior[key]; }
});

function pipeline(deps: BashToolDeps = {}, writer: FullCaptureWriter | null = service) {
  const registry = new ToolRegistry();
  registry.define(bashTool({ fullCapture: fullCaptures({ workspace, sessionId: () => SESSION, writer: () => writer, redact: inProcess }), ...deps }));
  return new ToolPipeline({ registry, workspace, filters: [secretRedactionFilter] });
}
const run = (command: string, deps: BashToolDeps = {}, writer: FullCaptureWriter | null = service) =>
  pipeline(deps, writer).execute({ name: "bash", agentId: "default", arguments: { command }, requestedMode: "EXECUTE" });

const captures = () => readNativeSessionEvents(workspace, SESSION)
  .filter(row => row.event_type === "tool/spill-commitment" && JSON.parse(row.meta_json).subject === "tool/full-capture");
const scratch = () => { try { return readdirSync(join(spillRoot(workspace), sessionSpillDirName(SESSION))).filter(name => name.endsWith(".tmp")); } catch { return []; } };
function edges(output: string): { locator: string; size: string } {
  const lines = output.split("\n");
  const first = LINE.exec(lines[0]!), last = LINE.exec(lines.at(-1)!);
  expect(first, "the locator is on the first line").not.toBeNull();
  expect(last, "the locator is on the last line").not.toBeNull();
  expect(first![1]).toBe(last![1]);
  return { locator: first![1]!, size: first![2]! };
}

describe.skipIf(process.platform === "win32")("full capture of a host bash call", () => {
  it("keeps 200 KB whole: the locator sits on both edges and session.spill_read returns the dropped middle", async () => {
    const outcome = await run("printf 'FIRST\\n'; yes A | head -c 100000; printf 'MIDDLE-MARK\\n'; yes B | head -c 100000; printf 'LAST\\n'");
    expect(outcome.ok).toBe(true);
    expect(outcome.output).not.toContain("MIDDLE-MARK");
    expect(outcome.output).toMatch(/\[amc: \d+ bytes of output not shown; head and tail retained; the cap is 64000 per stream\]/);
    const { locator, size } = edges(outcome.output);
    expect(size).toBe("200023 bytes");
    const [commitment] = captures();
    expect(extractSpillRef(commitment!.meta_json)).toMatchObject({ locator, bytes: 200_023 + Buffer.byteLength(STDOUT_HEADER) + Buffer.byteLength(STDERR_HEADER) });
    expect(JSON.parse(commitment!.meta_json)).toMatchObject({ subject: "tool/full-capture" });
    const read = await sessionSpillReadTool({ workspace, agentId: "default", sessionId: SESSION }).body({
      token: "t", callId: "read", rootCallId: "read", name: "session.spill_read", agentId: "default", workspace,
      actionClass: "READ_ONLY", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", parentToken: null,
      arguments: { locator, offset: 99_000, limit: 4_096 } });
    expect(read.output).toContain("MIDDLE-MARK");
    expect(scratch(), "no scratch file is left after success").toEqual([]);
    // What the model reads is the recorded spill preview of this string: the locator is on its first and last line too.
    service.recordToolCall({ toolCallId: "long-bash", toolName: "bash", args: "{}", dispatch: "native", parentToken: null });
    const recorded = service.recordToolResult({ toolCallId: "long-bash", outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: outcome.output });
    const row = readNativeSessionEvents(workspace, SESSION).find(event => event.id === recorded.eventId)!;
    const payload = readEventPayload(workspace, row);
    expect(payload.status).toBe("ok");
    const previewLines = (payload as { bytes: Buffer }).bytes.toString("utf8").split("\n");
    expect(previewLines[0]).toMatch(LINE);
    expect(previewLines.at(-1)).toMatch(LINE);
  });

  it("stops at the 2 MiB ceiling for a 9 MiB output, says so, and bounds the stored object", async () => {
    const outcome = await run("head -c 9437184 /dev/zero | tr '\\0' A");
    const { size } = edges(outcome.output);
    expect(size).toMatch(/^9437184 bytes, kept \d+ bytes$/);
    expect(extractSpillRef(captures()[0]!.meta_json)!.bytes).toBeLessThanOrEqual(MAX_FULL_CAPTURE_BYTES);
    expect(scratch()).toEqual([]);
  }, 60_000);

  it("redacts exact-value and pattern secrets printed in the dropped middle before the object is stored", async () => {
    const outcome = await run(`yes A | head -c 100000; printf '\\n${LEASE} ${AWS}\\n'; yes B | head -c 100000`, { scrubValues: [LEASE] });
    edges(outcome.output);
    const full = retrieveSpilledContent(workspace, captures()[0]!).toString("utf8");
    expect(full).not.toContain(LEASE);
    expect(full).not.toContain(AWS);
    expect(full).toContain("[amc:redacted]");
    expect(full).toContain("[AMC_REDACTED:");
  });

  it("keeps stdout and stderr in one object when both pass the cap", async () => {
    const outcome = await run("yes OUT | head -c 100000; printf 'STDOUT-MARK\\n'; yes ERR | head -c 100000 >&2; printf 'STDERR-MARK\\n' >&2; yes ERR | head -c 100000 >&2");
    edges(outcome.output);
    const full = retrieveSpilledContent(workspace, captures()[0]!).toString("utf8");
    expect(full).toContain("STDOUT-MARK");
    expect(full).toContain("STDERR-MARK");
  });

  it("keeps today's notice and says why when the store refuses the object, with no scratch file left", async () => {
    const failing: FullCaptureWriter = { retainOversizeInput: () => { throw Object.assign(new Error("disk full"), { stage: "persist" }); } };
    const outcome = await run("yes A | head -c 200000", {}, failing);
    expect(outcome.output).toMatch(/\[amc: \d+ bytes of output not shown; head and tail retained; the cap is 64000 per stream; full output not kept \(object not published\)\]/);
    expect(outcome.output).not.toContain("full output kept,");
    expect(captures()).toEqual([]);
    expect(scratch()).toEqual([]);
  });

  it("keeps nothing when the secret filter withholds a JSON output it cannot verify", async () => {
    // A JSON object with a duplicate key: the filter returns one placeholder for the whole text, so there is no copy to keep.
    const outcome = await run(`printf '{"a":1,"a":2,"pad":"'; head -c 200000 /dev/zero | tr '\\0' x; printf '"}'`);
    expect(outcome.output).toContain("full output not kept (the secret filter withheld it)");
    expect(captures()).toEqual([]);
  });

  it("keeps no full capture in protected-data mode, and says so", async () => {
    // MUTATION: pass tool/full-capture straight through the redacting session and an untokenised copy is kept.
    initProcessorRegistry(workspace, { schemaVersion: "amc.dataflow-processors/v1", experimental: true,
      processors: [{ processorId: "proc-care", legalName: "Fixture Care Processor",
        contracts: [{ kind: "DPA", reference: "DPA-CARE-1", effective: "2026-01-01", expires: null, dataClasses: ["phi", "pii"] }] }],
      purposes: [{ purposeId: "care", allowedDataClasses: ["phi", "pii"], allowedTools: ["model.request", "bash"], allowedProcessors: ["proc-care"] }],
      bindings: [], runPurpose: "care" });
    const outcome = await run("yes A | head -c 200000", {}, redactingSessionFor(service));
    expect(outcome.output).toContain("full output not kept (protected-data mode)");
    expect(captures()).toEqual([]);
  });

  it("keeps nothing and changes nothing for output under the cap or without a session writer", async () => {
    const small = await run("printf 'short\\n'");
    expect(small.output).toBe("short\n");
    const unbound = await run("yes A | head -c 200000", {}, null);
    expect(unbound.output).toMatch(/\[amc: \d+ bytes of output not shown; head and tail retained; the cap is 64000 per stream\]$/);
    expect(captures()).toEqual([]);
    expect(scratch()).toEqual([]);
  });
});

describe("full capture of a confined bash call", () => {
  const outcome = (over: Partial<SandboxOutcome>) => ({ confined: true, backend: "macos-seatbelt", failure: null, exitCode: 0, timedOut: false,
    stdout: "head", stderr: "", writableRoots: [], treeExitProven: true, ...over } as SandboxOutcome);

  it("keeps the tapped stream and states the cap in the notice", async () => {
    const runConfined: BashToolDeps["runConfined"] = async (_execution, _command, _timeout, _cwd, onOutput) => {
      onOutput?.("stdout", `${"A".repeat(100_000)}MIDDLE-MARK${"B".repeat(100_000)}`);
      return outcome({ droppedBytes: 136_011 });
    };
    const result = await run("x", { runConfined });
    expect(result.output).toContain("[amc: 136011 bytes of output not shown; head and tail retained; the cap is 64000 per stream]");
    edges(result.output);
    expect(retrieveSpilledContent(workspace, captures()[0]!).toString("utf8")).toContain("MIDDLE-MARK");
  });

  it("says not kept when the backend gave no stream (a remote shell)", async () => {
    const result = await run("x", { runConfined: async () => outcome({ droppedBytes: 512 }) });
    expect(result.output).toContain("[amc: 512 bytes of output not shown; head and tail retained; the cap is 64000 per stream; full output not kept (the shell gave no output stream to keep)]");
    expect(captures()).toEqual([]);
  });

  it("puts the locator on both edges of a thrown confined failure too", async () => {
    const runConfined: BashToolDeps["runConfined"] = async (_execution, _command, _timeout, _cwd, onOutput) => {
      onOutput?.("stdout", "C".repeat(200_000));
      return outcome({ droppedBytes: 136_000, cancelled: true });
    };
    const result = await run("x", { runConfined });
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/\[amc: full output kept, locator=amc-spill:v2:/);
    expect(result.output.split("\n").at(-1)).toMatch(LINE);
  });
});

describe("the capture itself", () => {
  it("leaves no scratch file when redaction throws", async () => {
    const capture = new FullCapture({ open: () => openScratch(), retain: () => { throw new Error("never stored"); },
      redact: async () => { throw new Error("redaction broke"); } });
    capture.write("stdout", "A".repeat(200_000));
    const result = await capture.keep("");
    expect(result).toEqual({ kept: false, reason: "redaction failed" });
    capture.close();
    expect(scratch()).toEqual([]);
  });

  it("writes nothing to disk below the per-stream cap, and goes to the scratch file past it", () => {
    let opened = 0;
    const capture = new FullCapture({ open: () => { opened++; return openScratch(); }, retain: () => { throw new Error("unused"); }, redact: inProcess });
    capture.write("stdout", "A".repeat(60_000));
    capture.write("stderr", "B".repeat(60_000));
    expect(opened).toBe(0);
    capture.write("stdout", "A".repeat(10_000));
    expect(opened).toBe(1);
    capture.close();
  });

  it("keeps nothing when the scratch file changed after it was written", async () => {
    const path = join(workspace, "test-owned-scratch");
    const capture = new FullCapture({ open: () => openSync(path, "w+", 0o600), retain: () => { throw new Error("unused"); }, redact: inProcess });
    capture.write("stdout", "A".repeat(100_000));
    const fd = openSync(path, "r+");
    try { writeSync(fd, Buffer.from("Z"), 0, 1, 50_000); } finally { closeSync(fd); }
    expect(await capture.keep("")).toEqual({ kept: false, reason: "the scratch file changed" });
    capture.close();
  });

  it("keeps nothing past the session's limit of kept output, counting the session's signed commitments", async () => {
    const limited = fullCaptures({ workspace, sessionId: () => SESSION, writer: () => service, redact: inProcess, sessionLimit: 300_000 });
    const keep = async () => {
      const capture = limited({ callId: `c${Math.random()}`, effectiveMode: "EXECUTE" } as ToolExecution)!;
      capture.write("stdout", "A".repeat(200_000));
      try { return await capture.keep(""); } finally { capture.close(); }
    };
    expect((await keep()).kept).toBe(true);
    expect(await keep()).toEqual({ kept: false, reason: "the session already keeps 300000 bytes of full output" });
    expect(captures()).toHaveLength(1);
  });

  it("gives no capture to a shell a background job owns, or to a call without a writer", () => {
    const execution = { callId: "job-1" } as ToolExecution;
    expect(fullCaptures({ workspace, sessionId: () => SESSION, writer: () => service, skip: () => true })(execution)).toBeNull();
    expect([MAX_FULL_CAPTURE_BYTES, MAX_SESSION_CAPTURE_BYTES, CAPTURE_REDACTION_DEADLINE_MS]).toEqual([2 * 1024 * 1024, 64 * 1024 * 1024, 5_000]);
    expect(fullCaptures({ workspace, sessionId: () => SESSION, writer: () => null })(execution)).toBeNull();
    expect(fullCaptures({ workspace, sessionId: () => SESSION, writer: () => service })(execution)).toBeInstanceOf(FullCapture);
  });
});

describe("replay of sessions spilled before full capture", () => {
  it("leaves the spill preview and its retrieval hint byte for byte as they were", () => {
    // Pinned at base 3146a02e4: a session spilled there replays equal only while these bytes do not move (map: R1).
    expect(sha256Hex(DEFAULT_SPILL_POLICY.retrievalHint)).toBe("17277ec6f12fe22eb230ffd897a24a3f035ae5ee9be7c4b203c2217e0ff8d1e0");
    const content = Buffer.from(`${"head ".repeat(2_000)}${"tail ".repeat(8_000)}`);
    expect(sha256Hex(spillPreview(content, DEFAULT_SPILL_POLICY, sha256Hex(content), `amc-spill:v2:${"a".repeat(64)}:${"b".repeat(32)}-call`, null))).toBe("c1bea1acf0ba55c5063659048facc9194284db60da7134aec0583c5f8d09fe9c");
  });
});

let openScratch: () => number;
beforeEach(async () => {
  const { openUnlinkedSessionScratch } = await import("../src/session/spill/spillStore.js");
  openScratch = () => openUnlinkedSessionScratch(workspace, SESSION);
});
