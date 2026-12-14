import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { releaseGate } from "../scripts/release-gate.mjs";

const roots: string[] = [];
const stamp = "2026-09-08T00:00:00.000Z";
const fullEnvOptions = {
  liveUrl: "https://health.example.invalid",
  supervisordPath: "/usr/bin/supervisord",
  runTraceTransition: true
};
type Invocation = { id: string; command: string; args: string[]; cwd: string; timeoutMs?: number; env?: Record<string, string> };

function fixture(fail: string[] = [], writeInventory = true, testReport = "valid", performanceReport = "valid", qualificationReport = "valid") {
  const root = mkdtempSync(join(tmpdir(), "amc-release-gate-contract-"));
  roots.push(root);
  mkdirSync(join(root, "dist"));
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "dist", "cli.js"), "fixture only; never executed");
  const tracked = join(root, "docs", "CLI_COMMAND_INVENTORY.md");
  writeFileSync(tracked, "keep tracked inventory unchanged\n");
  const calls: Invocation[] = [];
  const execute = async (id: string, command: string, args: string[], options: { cwd?: string; timeoutMs?: number; env?: Record<string, string> } = {}) => {
    if (typeof options.cwd !== "string") throw new Error("Every release step must receive its isolated working directory");
    calls.push({ id, command, args, cwd: options.cwd, timeoutMs: options.timeoutMs, env: options.env });
    if (id === "command-inventory" && writeInventory) {
      const target = args[args.indexOf("--out") + 1]!;
      writeFileSync(target, "generated fixture inventory\n");
    }
    const reportKind = id === "full-test-suite"
      ? testReport
      : id === "performance-floors"
        ? performanceReport
        : qualificationReport;
    if (["full-test-suite", "performance-floors", "backup-restore-qualification", "supervisord-qualification", "trace-transition-qualification"].includes(id) && reportKind !== "missing") {
      const option = args.find((arg) => arg.startsWith("--outputFile.json="))!;
      const target = option.slice("--outputFile.json=".length);
      const success = reportKind !== "failed";
      const omitted = ["some-pending", "todo"].includes(reportKind);
      writeFileSync(target, reportKind === "malformed" ? "not JSON" : JSON.stringify({
        success, numTotalTests: omitted ? 2 : 1, numFailedTests: success ? 0 : 1,
        numPassedTests: reportKind === "invalid-count" ? -1 : ["skipped", "failed"].includes(reportKind) ? 0 : 1,
        numPendingTests: ["skipped", "some-pending"].includes(reportKind) ? 1 : 0,
        numTodoTests: reportKind === "todo" ? 1 : 0,
        numFailedTestSuites: reportKind === "suite-error" ? 1 : 0, numPendingTestSuites: 0,
        testResults: [{ name: "fixture.test.ts", status: reportKind === "suite-error" ? "failed" : "passed",
          message: reportKind === "file-error" ? "fixture beforeAll failure" : "" }]
      }));
    }
    return {
      id, command: [command, ...args].join(" "),
      status: fail.includes(id) ? "failed" : "passed", startedAt: stamp, endedAt: stamp,
      stdout: id === "domain-pack-smoke" ? '{"packs":[{"packId":"fixture"}]}' : "fixture output",
      stderr: fail.includes(id) ? "fixture failure" : "", remediation: fail.includes(id) ? "repair fixture" : null
    };
  };
  return { root, tracked, calls, execute };
}

afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("release gate execution and qualification scope", () => {
  it("registers every step in order", async () => {
    const f = fixture();
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    expect(receipt.steps.map((step: { id: string }) => step.id)).toEqual([
      "console-js-syntax", "openapi-parse", "threat-model-review", "typecheck", "typecheck-tests", "build", "lint",
      "source-duplicates", "source-dead-code", "package-lint", "citations", "packed-install",
      "gap-0626-adversarial-regression", "full-test-suite", "performance-floors", "per-file-coverage",
      "command-inventory", "architecture-boundaries", "docs-drift-public-naming",
      "regulatory-currency", "model-pricing", "runtime-dependency-audit", "cli-and-domain-smoke", "backup-restore-qualification", "install-persona-qa",
      "supervisord-qualification", "trace-transition-qualification", "live-deploy-health"
    ]);
    expect(f.calls.find(call => call.id === "threat-model-review")).toMatchObject({
      command: "node", args: ["scripts/check-threat-model.mjs", "--release"]
    });
    const typecheck = f.calls.find((call) => call.id === "typecheck-tests")!;
    expect(typecheck).toMatchObject({ command: "npm", args: ["run", "typecheck:tests"] });
    expect(f.calls.indexOf(typecheck)).toBeLessThan(f.calls.findIndex((call) => call.id === "build"));
  });
  it("blocks full qualification on unsigned or stale model prices", async () => {
    const f = fixture(["model-pricing"]);
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    expect(receipt.status).toBe("failed");
    expect(f.calls.find(call => call.id === "model-pricing")?.args).toEqual(["scripts/check-model-pricing.mjs"]);
  });

  it("fails release qualification when the regulatory register is stale", async () => {
    const f = fixture(["regulatory-currency"]);
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    expect(f.calls.find(call => call.id === "regulatory-currency")?.args).toEqual(["scripts/check-regulatory-currency.mjs"]);
    expect(receipt.status).toBe("failed");
  });

  it("fails release qualification when the real lint step fails", async () => {
    const f = fixture(["lint"]);
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    expect(f.calls.find(call => call.id === "lint")).toMatchObject({ command: "npm", args: ["run", "lint"] });
    expect(receipt.status).toBe("failed");
    expect(receipt.remediations).toContainEqual({ id: "lint", status: "failed", remediation: "repair fixture" });
  });
  it("fails release qualification when strict package lint fails", async () => {
    const f = fixture(["package-lint"]);
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    expect(f.calls.find(call => call.id === "package-lint")).toMatchObject({ command: "npm", args: ["run", "check:package"] });
    expect(receipt.status).toBe("failed");
  });
  it("refuses a stale threat model even if the remaining release steps pass", async () => {
    const f = fixture(["threat-model-review"]);
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    expect(receipt).toMatchObject({ status: "failed", qualification: "failed", counts: { failed: 1, passed: 27 } });
  });
  it("fails release qualification when the citation check fails, after build", async () => {
    const f = fixture(["citations"]);
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    expect(f.calls.find(call => call.id === "citations")).toMatchObject({ command: "npm", args: ["run", "check:citations"] });
    expect(receipt.steps.find((row: { id: string }) => row.id === "citations").needs).toEqual(["build"]);
    expect(receipt.status).toBe("failed");
  });
  it.each(["source-duplicates", "source-dead-code"])("blocks qualification on unresolved %s findings", async id => {
    const f = fixture([id]);
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    expect(receipt.status).toBe("failed");
    expect(receipt.remediations).toContainEqual({ id, status: "failed", remediation: "repair fixture" });
  });
  it("executes packed acceptance once after build without another build or tracked inventory write", async () => {
    const f = fixture();
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    const packed = f.calls.filter((call) => call.id === "packed-install");
    expect(packed).toHaveLength(1);
    expect(packed[0]).toMatchObject({ command: "node", args: ["scripts/packed-install-check.mjs", "--no-build"], cwd: f.root });
    expect(f.calls.findIndex((call) => call.id === "build")).toBeLessThan(f.calls.indexOf(packed[0]!));
    expect(f.calls.filter((call) => call.args.join(" ") === "run build")).toHaveLength(1);
    expect(receipt.steps.every((row: { allowFailure: boolean }) => row.allowFailure === false)).toBe(true);
    expect(receipt.steps.find((row: { id: string }) => row.id === "package-lint").needs).toEqual(["build"]);
    expect(receipt).toMatchObject({ status: "passed", qualification: "complete", partial: false,
      counts: { executed: 28, passed: 28, failed: 0, skipped: 0, total: 28 } });
    const inventory = receipt.steps.find((step: { id: string }) => step.id === "command-inventory");
    expect(inventory.artifact).toMatchObject({ temporary: true, retained: false });
    expect(inventory.artifact.path.startsWith(f.root)).toBe(false);
    expect(existsSync(dirname(inventory.artifact.path))).toBe(false);
    expect(readFileSync(f.tracked, "utf8")).toBe("keep tracked inventory unchanged\n");
    const suite = receipt.steps.find((step: { id: string }) => step.id === "full-test-suite");
    expect(suite.artifact).toMatchObject({ produced: true, valid: true, temporary: false, retained: true,
      counts: { total: 1, passed: 1, failed: 0, pending: 0, todo: 0, failedSuites: 0, pendingSuites: 0, files: 1 } });
    expect(suite.artifact.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(existsSync(suite.artifact.path)).toBe(true);
    expect(f.calls.find((call) => call.id === "full-test-suite")!.args).toContain("--reporter=json");
    expect(f.calls.find((call) => call.id === "full-test-suite")!.args).toContain("--coverage");
    expect(f.calls.find((call) => call.id === "full-test-suite")!.args).toContain("--coverage.reportOnFailure");
    const coverage = f.calls.find((call) => call.id === "full-test-suite")!;
    expect(coverage).toMatchObject({ timeoutMs: 7_200_000 });
    // An inherited switch must not turn the gate's global coverage floors off; an empty value means unset.
    expect(coverage.env).toEqual({ AMC_COVERAGE_THRESHOLDS: "", AMC_COVERAGE_SHARD: "" });
    expect(coverage.args).toContain("--exclude");
    expect(coverage.args[coverage.args.indexOf("--exclude") + 1]).toBe("tests/performance/**");
    const performance = f.calls.filter((call) => call.id === "performance-floors");
    expect(performance).toHaveLength(1);
    expect(performance[0]).toMatchObject({ command: "npx", cwd: f.root, timeoutMs: 600_000,
      env: { AMC_SUBJECT_SEARCH_PERF: "1" } });
    expect(f.calls.filter((call) => call.env?.AMC_SUBJECT_SEARCH_PERF !== undefined)).toEqual(performance);
    expect(performance[0]!.args.slice(0, 4)).toEqual(["vitest", "run", "tests/performance", "--no-file-parallelism"]);
    expect(performance[0]!.args).not.toContain("--coverage");
    expect(performance[0]!.args).toContain("--reporter=json");
    expect(f.calls.indexOf(performance[0]!)).toBeGreaterThan(f.calls.indexOf(coverage));
    const performanceStep = receipt.steps.find((step: { id: string }) => step.id === "performance-floors");
    expect(performanceStep.needs).toEqual(["build"]);
    expect(performanceStep.artifact).toMatchObject({ produced: true, valid: true, retained: true,
      counts: { total: 1, passed: 1, failed: 0, pending: 0, todo: 0 } });
    expect(performanceStep.artifact.path).not.toBe(suite.artifact.path);
    expect(receipt.steps.find((row: { id: string }) => row.id === "per-file-coverage").needs).toEqual(["full-test-suite"]);
  });

  it("marks every quick omission while preserving the process result contract", async () => {
    const f = fixture();
    const receipt = await releaseGate({ root: f.root, execute: f.execute, quick: true, liveUrl: "", supervisordPath: "", runTraceTransition: false });
    expect(receipt).toMatchObject({ status: "passed", qualification: "partial", partial: true,
      counts: { executed: 19, passed: 19, failed: 0, skipped: 9, total: 28 } });
    expect(receipt.steps.filter((step: { status: string }) => step.status === "skipped").map((step: { id: string }) => step.id))
      .toEqual([
        "packed-install", "full-test-suite", "performance-floors", "per-file-coverage",
        "model-pricing", "install-persona-qa", "supervisord-qualification", "trace-transition-qualification", "live-deploy-health"
      ]);
    expect(f.calls.some((call) => [
      "packed-install", "full-test-suite", "performance-floors", "per-file-coverage",
      "install-persona-qa", "supervisord-qualification", "trace-transition-qualification"
    ].includes(call.id))).toBe(false);
    expect(receipt.summary).toContain("Acceptance is incomplete");
    expect(receipt.summary).not.toContain("Release gate passed");
    expect(receipt.remediations).toHaveLength(9);
    const recovery = receipt.steps.find((step: { id: string }) => step.id === "backup-restore-qualification");
    expect(recovery.artifact).toMatchObject({ produced: true, valid: true, retained: true });
  });

  it("does not equate an omitted live check with complete qualification in full mode", async () => {
    const f = fixture();
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions, liveUrl: "" });
    expect(receipt).toMatchObject({ status: "passed", qualification: "partial", partial: true,
      counts: { executed: 27, passed: 27, failed: 0, skipped: 1, total: 28 } });
    expect(receipt.summary).toContain("live-deploy-health");
    expect(receipt.steps.find((step: { id: string }) => step.id === "live-deploy-health").remediation)
      .toBe("live-deploy-health skipped: no supported deployment until D-03 names one (written skip until P2-06).");
  });

  it("records env-gated supervisord and trace-transition skips as partial qualification and never as a pass", async () => {
    const f = fixture();
    const receipt = await releaseGate({
      root: f.root, execute: f.execute, liveUrl: "https://health.example.invalid",
      supervisordPath: "", runTraceTransition: false
    });
    expect(receipt).toMatchObject({ status: "passed", qualification: "partial", partial: true,
      counts: { executed: 26, passed: 26, failed: 0, skipped: 2, total: 28 } });
    expect(f.calls.some((call) => ["supervisord-qualification", "trace-transition-qualification"].includes(call.id))).toBe(false);
    const supervisord = receipt.steps.find((step: { id: string }) => step.id === "supervisord-qualification");
    const traceTransition = receipt.steps.find((step: { id: string }) => step.id === "trace-transition-qualification");
    expect(supervisord).toMatchObject({ status: "skipped", command: null });
    expect(supervisord.remediation).toContain("AMC_QUALIFICATION_SUPERVISORD");
    expect(traceTransition).toMatchObject({ status: "skipped", command: null });
    expect(traceTransition.remediation).toContain("AMC_QUALIFICATION_TRACE_TRANSITION=1");
    expect(receipt.summary).toContain("Acceptance is incomplete");
    expect(receipt.summary).toContain("supervisord-qualification");
    expect(receipt.summary).toContain("trace-transition-qualification");
    expect(receipt.remediations).toEqual([
      { id: "supervisord-qualification", status: "skipped", remediation: supervisord.remediation },
      { id: "trace-transition-qualification", status: "skipped", remediation: traceTransition.remediation }
    ]);
  });

  it("executes env-gated supervisord and trace-transition steps when enabled and reaches complete qualification", async () => {
    const f = fixture();
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    expect(receipt).toMatchObject({ status: "passed", qualification: "complete", partial: false,
      counts: { executed: 28, passed: 28, failed: 0, skipped: 0, total: 28 } });
    const supervisordCall = f.calls.find((call) => call.id === "supervisord-qualification")!;
    expect(supervisordCall).toMatchObject({
      command: "npx", cwd: f.root, timeoutMs: 180_000,
      env: { AMC_QUALIFICATION_SUPERVISORD: "/usr/bin/supervisord" }
    });
    expect(supervisordCall.args.slice(0, 5)).toEqual(["vitest", "run", "--mode", "supervisord", "--no-file-parallelism"]);
    expect(supervisordCall.args).toContain("--reporter=json");
    const traceCall = f.calls.find((call) => call.id === "trace-transition-qualification")!;
    expect(traceCall).toMatchObject({ command: "npx", cwd: f.root, timeoutMs: 360_000 });
    expect(traceCall.args.slice(0, 5)).toEqual(["vitest", "run", "--mode", "trace-transition", "--no-file-parallelism"]);
    expect(traceCall.args).toContain("--reporter=json");
    for (const id of ["supervisord-qualification", "trace-transition-qualification"]) {
      const step = receipt.steps.find((row: { id: string }) => row.id === id);
      expect(step).toMatchObject({ status: "passed", needs: ["build"], artifact: { produced: true, valid: true, retained: true } });
    }
  });

  it.each(["backup-restore-qualification", "supervisord-qualification", "trace-transition-qualification"])("fails qualification when enabled %s reports skipped tests", async (id) => {
    const f = fixture([], true, "valid", "valid", "skipped");
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    expect(receipt).toMatchObject({ status: "failed", qualification: "failed" });
    expect(receipt.steps.find((row: { id: string }) => row.id === id))
      .toMatchObject({ status: "failed", artifact: { produced: true, valid: false, retained: true } });
  });

  it("never invokes build-dependent consumers after build failure, even with a stale CLI present", async () => {
    const f = fixture(["build"]);
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    const dependent = [
      "package-lint", "citations", "packed-install", "gap-0626-adversarial-regression",
      "full-test-suite", "performance-floors", "per-file-coverage", "command-inventory",
      "model-pricing", "cli-and-domain-smoke", "backup-restore-qualification", "install-persona-qa", "supervisord-qualification", "trace-transition-qualification"
    ];
    expect(f.calls.some((call) => [...dependent, "cli-smoke-help", "domain-pack-smoke"].includes(call.id))).toBe(false);
    for (const id of dependent) {
      const result = receipt.steps.find((step: { id: string }) => step.id === id);
      expect(result.status).toBe("skipped");
      expect(result.remediation).toMatch(/Required gates did not pass/);
    }
    expect(receipt).toMatchObject({ status: "failed", qualification: "failed", partial: true,
      counts: { executed: 14, passed: 13, failed: 1, skipped: 14, total: 28 } });
    expect(readFileSync(f.tracked, "utf8")).toBe("keep tracked inventory unchanged\n");
    expect(existsSync(join(f.root, "tmp", "release-gate"))).toBe(false);
  });

  it("fails the gate when installed evidence fails even if every other registered check passed", async () => {
    const f = fixture(["packed-install"]);
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    expect(receipt).toMatchObject({ status: "failed", qualification: "failed", partial: false,
      counts: { executed: 28, passed: 27, failed: 1, skipped: 0, total: 28 } });
    expect(receipt.remediations).toEqual([{ id: "packed-install", status: "failed", remediation: "repair fixture" }]);
  });

  it("rejects successful CLI exit without an actual inventory artifact", async () => {
    const f = fixture([], false);
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    expect(receipt.status).toBe("failed");
    const inventory = receipt.steps.find((step: { id: string }) => step.id === "command-inventory");
    expect(inventory).toMatchObject({ status: "failed", artifact: { produced: false, retained: false } });
    expect(readFileSync(f.tracked, "utf8")).toBe("keep tracked inventory unchanged\n");
  });

  it.each(["missing", "malformed", "failed", "skipped", "some-pending", "todo", "invalid-count", "suite-error", "file-error"])("rejects successful Vitest exit with a %s JSON report", async (kind) => {
    const f = fixture([], true, kind);
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    expect(receipt.status).toBe("failed");
    const suite = receipt.steps.find((step: { id: string }) => step.id === "full-test-suite");
    expect(suite).toMatchObject({ status: "failed", artifact: { produced: kind !== "missing", valid: false, retained: true } });
    if (kind === "some-pending") expect(suite.artifact.counts).toMatchObject({ total: 2, passed: 1, pending: 1 });
    if (["missing", "malformed"].includes(kind)) expect(suite.artifact.counts).toBeNull();
  });

  it("does not let a successful JSON report override Vitest process failure", async () => {
    const f = fixture(["full-test-suite"]);
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    expect(receipt).toMatchObject({ status: "failed", qualification: "failed" });
    expect(receipt.steps.find((step: { id: string }) => step.id === "full-test-suite"))
      .toMatchObject({ status: "failed", artifact: { valid: true, counts: { passed: 1, failed: 0 } } });
  });

  it("fails qualification on serial performance failure even when correctness and coverage pass", async () => {
    const f = fixture(["performance-floors"]);
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    expect(receipt).toMatchObject({ status: "failed", qualification: "failed", partial: false,
      counts: { executed: 28, passed: 27, failed: 1, skipped: 0, total: 28 } });
    expect(receipt.steps.find((step: { id: string }) => step.id === "performance-floors"))
      .toMatchObject({ status: "failed", artifact: { valid: true } });
    expect(receipt.remediations).toEqual([{ id: "performance-floors", status: "failed", remediation: "repair fixture" }]);
  });

  it.each(["missing", "malformed", "failed", "skipped", "some-pending", "todo", "invalid-count", "suite-error", "file-error"])("rejects successful performance exit with a %s JSON report", async (kind) => {
    const f = fixture([], true, "valid", kind);
    const receipt = await releaseGate({ root: f.root, execute: f.execute, ...fullEnvOptions });
    expect(receipt.status).toBe("failed");
    expect(receipt.steps.find((step: { id: string }) => step.id === "performance-floors"))
      .toMatchObject({ status: "failed", artifact: { produced: kind !== "missing", valid: false, retained: true } });
  });

  it("retains separate full-suite reports so a later run cannot reuse a stale report", async () => {
    const f = fixture();
    const first = await releaseGate({ root: f.root, execute: f.execute, liveUrl: "", supervisordPath: "", runTraceTransition: false });
    const second = await releaseGate({ root: f.root, execute: f.execute, liveUrl: "", supervisordPath: "", runTraceTransition: false });
    const artifact = (receipt: typeof first) => receipt.steps.find((step: { id: string }) => step.id === "full-test-suite").artifact;
    expect(artifact(first).path).not.toBe(artifact(second).path);
    expect(existsSync(artifact(first).path)).toBe(true);
    expect(existsSync(artifact(second).path)).toBe(true);
  });
});
