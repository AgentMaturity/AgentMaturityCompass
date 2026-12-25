/**
 * In-process checks of `amc observe otel-setup` and the empty-session refusal of `otel-preview`. The lease writer,
 * probe, receipt reader and session reader are replaced: these tests check the wrapper's argument checks, mapping and
 * output. nativeSessionSpans.test.ts drives otel-preview against real recorded sessions.
 */
import { Command } from "commander";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  inspectOtlpApplication: vi.fn(() => ({ framework: "express" })),
  traceCollectorConfig: vi.fn(() => "receivers: {}\n"),
  writeTraceLease: vi.fn(),
  runFirstTraceProbe: vi.fn(async () => ({ status: "received" })),
  projectionLeaseRoute: vi.fn(),
  firstTraceReceipt: vi.fn((): unknown => null),
  refusedTelemetry: vi.fn((): unknown[] => []),
  readNativeSessionEvents: vi.fn(() => []),
}));
vi.mock("../../src/watch/otlpSetupInspect.js", () => ({ inspectOtlpApplication: deps.inspectOtlpApplication }));
vi.mock("../../src/watch/otlpSetup.js", () => ({
  traceCollectorConfig: deps.traceCollectorConfig, writeTraceLease: deps.writeTraceLease, runFirstTraceProbe: deps.runFirstTraceProbe,
}));
vi.mock("../../src/watch/traceProjection.js", () => ({ projectionLeaseRoute: deps.projectionLeaseRoute }));
vi.mock("../../src/watch/otlpFirstReceipt.js", () => ({ firstTraceReceipt: deps.firstTraceReceipt, refusedTelemetry: deps.refusedTelemetry }));
vi.mock("../../src/session/readNativeSessionEvents.js", () => ({ readNativeSessionEvents: deps.readNativeSessionEvents }));
import { registerOtelPreviewCommand } from "../../src/cli-observability-otel-commands.js";

const cwd = process.cwd();
let workspace = "";
let out: string[] = [];
beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-otel-setup-")));
  process.chdir(workspace);
  out = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => { out.push(String(chunk)); return true; });
});
afterEach(() => {
  process.chdir(cwd);
  process.exitCode = undefined;
  vi.clearAllMocks();
  vi.restoreAllMocks();
  rmSync(workspace, { recursive: true, force: true });
});
const run = (...args: string[]) => {
  const root = new Command().exitOverride().configureOutput({ writeErr: () => {}, writeOut: () => {} });
  registerOtelPreviewCommand(root.command("observe"));
  return root.parseAsync(["observe", ...args], { from: "user" });
};
const printed = () => JSON.parse(out.join(""));
const scope = ["--project", "support", "--agent", "agent-1"];

describe("otel-setup inspect and collector-config", () => {
  it("inspects the selected or current application root and prints the collector config verbatim", async () => {
    await run("otel-setup", "inspect");
    expect(deps.inspectOtlpApplication).toHaveBeenCalledWith(".");
    expect(printed()).toEqual({ framework: "express" });
    out = [];
    await run("otel-setup", "inspect", "--app", "svc");
    expect(deps.inspectOtlpApplication).toHaveBeenLastCalledWith("svc");
    out = [];
    await run("otel-setup", "collector-config");
    expect(deps.traceCollectorConfig).toHaveBeenCalledWith(workspace);
    expect(out.join("")).toBe("receivers: {}\n");
  });
});

describe("otel-setup lease-file", () => {
  it("writes a scoped lease and reports it without the credential", async () => {
    await run("otel-setup", "lease-file", ...scope, "--region", "eu", "--out", "lease.json", "--synthetic", "--error-categories", "--retrieval-ranks");
    expect(deps.writeTraceLease).toHaveBeenCalledWith({ workspace, project: "support", agent: "agent-1", region: "eu",
      errorCategories: true, retrievalRanks: true }, "lease.json", true);
    expect(printed()).toEqual({ status: "credential-written", expiresInSeconds: 600, signal: "traces", scope: "hook:observe",
      project: "support", agent: "agent-1", region: "eu" });
    out = [];
    await run("otel-setup", "lease-file", ...scope, "--out", "lease2.json", "--structured-retrieval-ranks", "--retrieval-ranks");
    expect(deps.writeTraceLease).toHaveBeenLastCalledWith(expect.objectContaining({ retrievalRanks: "structured", errorCategories: undefined }), "lease2.json", false);
  });

  it("refuses an agent ID that is not a lowercase AMC ID before writing", async () => {
    for (const agent of ["Agent", "-x", "a".repeat(65), "a b"])
      await expect(run("otel-setup", "lease-file", "--project", "support", "--agent", agent, "--out", "x")).rejects.toThrow("lowercase AMC agent ID");
    expect(deps.writeTraceLease).not.toHaveBeenCalled();
  });
});

describe("otel-setup probe", () => {
  it("passes a repeatable probe start and refuses a start that is not a UTC receipt time", async () => {
    await run("otel-setup", "probe", ...scope, "--trace-id", "t1", "--since", "2026-12-03T10:00:00.000Z", "--fingerprint", "f".repeat(64));
    expect(deps.runFirstTraceProbe).toHaveBeenCalledWith({ workspace, project: "support", agent: "agent-1", region: undefined },
      { trace: "t1", since: Date.parse("2026-12-03T10:00:00.000Z"), fingerprint: "f".repeat(64) });
    expect(printed()).toEqual({ status: "received" });
    await run("otel-setup", "probe", ...scope);
    expect(deps.runFirstTraceProbe).toHaveBeenLastCalledWith(expect.anything(), { trace: undefined, since: undefined, fingerprint: undefined });
    for (const since of ["2026-12-03 10:00:00Z", "2026-12-03T10:00:00+01:00", "2026-13-45T99:00:00Z"])
      await expect(run("otel-setup", "probe", ...scope, "--since", since)).rejects.toThrow("Use a UTC receipt start");
    expect(deps.runFirstTraceProbe).toHaveBeenCalledTimes(2);
  });
});

describe("otel-setup verify", () => {
  const verify = ["otel-setup", "verify", ...scope, "--trace-id", "t1", "--since", "2026-12-03T10:00:00Z"];

  it("prints the matching receipt and checks the region route first", async () => {
    deps.firstTraceReceipt.mockReturnValueOnce({ eventId: "e1" });
    await run(...verify, "--span-id", "s1", "--synthetic", "--region", "us", "--fingerprint", "abc");
    expect(deps.projectionLeaseRoute).toHaveBeenCalledWith("support", { region: "us" });
    expect(deps.firstTraceReceipt).toHaveBeenCalledWith({ workspace, project: "support", agent: "agent-1", region: "us", trace: "t1", span: "s1",
      since: Date.parse("2026-12-03T10:00:00Z"), synthetic: true, fingerprint: "abc" });
    expect(printed()).toEqual({ status: "received", receipt: { eventId: "e1" } });
    expect(process.exitCode).toBeUndefined();
  });

  it("reports no matching receipt with exit code 1, and stops when the route is refused", async () => {
    await run(...verify);
    expect(deps.firstTraceReceipt).toHaveBeenLastCalledWith(expect.objectContaining({ synthetic: false, span: undefined }));
    expect(printed()).toEqual({ status: "no-matching-receipt", signal: "traces" });
    expect(process.exitCode).toBe(1);
    // What AMC refused from this agent since then can be the reason, so the answer names it.
    const refused = [{ at: "2026-12-03T10:00:01.000Z", status: 413, records: 513, reason: "more than 512 records" }];
    deps.refusedTelemetry.mockReturnValueOnce(refused);
    out = [];
    await run(...verify);
    expect(deps.refusedTelemetry).toHaveBeenLastCalledWith({ workspace, agent: "agent-1", since: Date.parse("2026-12-03T10:00:00Z") });
    expect(printed()).toEqual({ status: "no-matching-receipt", signal: "traces", refused });
    deps.projectionLeaseRoute.mockImplementationOnce(() => { throw new Error("Region not routed."); });
    await expect(run(...verify)).rejects.toThrow("Region not routed.");
    expect(deps.firstTraceReceipt).toHaveBeenCalledTimes(2);
  });
});

describe("otel-preview", () => {
  it("refuses a session with no recorded events", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await run("otel-preview", "--session", "missing");
    expect(deps.readNativeSessionEvents).toHaveBeenCalledWith(workspace, "missing");
    expect(String(errors.mock.calls[0]?.[0])).toContain("No events found for session missing.");
    expect(process.exitCode).toBe(1);
    expect(out).toEqual([]);
  });
});
