import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PLATFORM_GATE_SCHEMA,
  RELEASE_RUN_SCHEMA,
  REQUIRED_OPT_IN_STEPS,
  runOptInQualification,
  verifyPlatformReleaseGate
} from "../scripts/release-platform-gate.mjs";

const COMMIT = "a".repeat(40);
const OTHER_COMMIT = "b".repeat(40);
const VALID_SHA = "c".repeat(64);
const STAMP = "2026-12-07T00:00:00.000Z";
const roots: string[] = [];

function validArtifact(overrides: Record<string, unknown> = {}) {
  return {
    path: "/tmp/results.json",
    produced: true,
    valid: true,
    sha256: VALID_SHA,
    counts: {
      total: 10,
      passed: 10,
      failed: 0,
      pending: 0,
      todo: 0,
      failedSuites: 0,
      pendingSuites: 0,
      files: 1,
      ...((overrides.counts as Record<string, unknown>) ?? {})
    },
    temporary: false,
    retained: true,
    ...overrides,
    ...(overrides.counts ? {
      counts: {
        total: 10,
        passed: 10,
        failed: 0,
        pending: 0,
        todo: 0,
        failedSuites: 0,
        pendingSuites: 0,
        files: 1,
        ...(overrides.counts as Record<string, unknown>)
      }
    } : {})
  };
}

function platformReceipt(platform: "linux" | "darwin", overrides: Record<string, unknown> = {}) {
  return {
    receiptType: "release-gate",
    commit: COMMIT,
    platform,
    status: "passed",
    steps: [
      { id: "build", status: "passed" },
      { id: "full-test-suite", status: "passed", artifact: validArtifact() }
    ],
    ...overrides
  };
}

function optInReceipt(stepsOverride?: Array<Record<string, unknown>>, overrides: Record<string, unknown> = {}) {
  return {
    schema: RELEASE_RUN_SCHEMA,
    runKind: "opt-in",
    commit: COMMIT,
    platform: "linux",
    status: "passed",
    steps: stepsOverride ?? REQUIRED_OPT_IN_STEPS.map((id) => ({
      id,
      status: "passed",
      artifact: validArtifact()
    })),
    ...overrides
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("per-platform zero-skip release gate", () => {
  it("passes only when Linux, macOS, and all opt-in runs pass with zero skips on the exact release commit", () => {
    const result = verifyPlatformReleaseGate({
      commit: COMMIT,
      linuxReceipt: platformReceipt("linux"),
      darwinReceipt: platformReceipt("darwin"),
      optInReceipts: [optInReceipt()]
    });
    expect(result).toMatchObject({
      schema: PLATFORM_GATE_SCHEMA,
      commit: COMMIT,
      status: "passed",
      ok: true,
      requiredRuns: ["linux", "darwin", "opt-in"],
      requiredOptInSteps: REQUIRED_OPT_IN_STEPS,
      failures: []
    });
    expect(result.runs.linux.ok).toBe(true);
    expect(result.runs.darwin.ok).toBe(true);
    expect(result.runs["opt-in"].ok).toBe(true);
  });

  it("blocks release when Linux, macOS, or opt-in receipt is missing", () => {
    const noLinux = verifyPlatformReleaseGate({
      commit: COMMIT,
      darwinReceipt: platformReceipt("darwin"),
      optInReceipts: [optInReceipt()]
    });
    expect(noLinux.ok).toBe(false);
    expect(noLinux.failures.some((f: string) => f.includes("linux: missing receipt"))).toBe(true);

    const noDarwin = verifyPlatformReleaseGate({
      commit: COMMIT,
      linuxReceipt: platformReceipt("linux"),
      optInReceipts: [optInReceipt()]
    });
    expect(noDarwin.ok).toBe(false);
    expect(noDarwin.failures.some((f: string) => f.includes("darwin: missing receipt"))).toBe(true);

    const noOptIn = verifyPlatformReleaseGate({
      commit: COMMIT,
      linuxReceipt: platformReceipt("linux"),
      darwinReceipt: platformReceipt("darwin"),
      optInReceipts: []
    });
    expect(noOptIn.ok).toBe(false);
    expect(noOptIn.failures.some((f: string) => f.includes("opt-in: missing receipt"))).toBe(true);
  });

  it.each(REQUIRED_OPT_IN_STEPS)("blocks release when required opt-in step %s is missing or skipped", (missingId) => {
    const omitted = verifyPlatformReleaseGate({
      commit: COMMIT,
      linuxReceipt: platformReceipt("linux"),
      darwinReceipt: platformReceipt("darwin"),
      optInReceipts: [optInReceipt(REQUIRED_OPT_IN_STEPS.filter((id) => id !== missingId).map((id) => ({
        id,
        status: "passed",
        artifact: validArtifact()
      })))]
    });
    expect(omitted.ok).toBe(false);
    expect(omitted.failures).toContain(`opt-in: missing required step ${missingId}`);

    const skipped = verifyPlatformReleaseGate({
      commit: COMMIT,
      linuxReceipt: platformReceipt("linux"),
      darwinReceipt: platformReceipt("darwin"),
      optInReceipts: [optInReceipt(REQUIRED_OPT_IN_STEPS.map((id) => ({
        id,
        status: id === missingId ? "skipped" : "passed",
        artifact: id === missingId ? undefined : validArtifact()
      })))]
    });
    expect(skipped.ok).toBe(false);
    expect(skipped.failures.some((f: string) => f.includes(`${missingId} status is skipped`))).toBe(true);
  });

  it("blocks release on commit or platform mismatch", () => {
    const wrongCommit = verifyPlatformReleaseGate({
      commit: COMMIT,
      linuxReceipt: platformReceipt("linux"),
      darwinReceipt: platformReceipt("darwin", { commit: OTHER_COMMIT }),
      optInReceipts: [optInReceipt()]
    });
    expect(wrongCommit.ok).toBe(false);
    expect(wrongCommit.failures.some((f: string) => f.includes("darwin: commit is"))).toBe(true);

    const wrongPlatform = verifyPlatformReleaseGate({
      commit: COMMIT,
      linuxReceipt: platformReceipt("linux"),
      darwinReceipt: platformReceipt("linux"),
      optInReceipts: [optInReceipt()]
    });
    expect(wrongPlatform.ok).toBe(false);
    expect(wrongPlatform.failures.some((f: string) => f.includes("darwin: platform is linux, expected darwin"))).toBe(true);
  });

  it("enforces strict zero-skip validation across Linux, macOS, and opt-in runs with no allowlist", () => {
    const linuxPending = verifyPlatformReleaseGate({
      commit: COMMIT,
      linuxReceipt: platformReceipt("linux", {
        steps: [{ id: "full-test-suite", status: "passed", artifact: validArtifact({ counts: { total: 11, passed: 10, pending: 1 } }) }]
      }),
      darwinReceipt: platformReceipt("darwin"),
      optInReceipts: [optInReceipt()]
    });
    expect(linuxPending.ok).toBe(false);
    expect(linuxPending.failures.some((f: string) => f.includes("linux: Vitest step full-test-suite failed strict zero-skip"))).toBe(true);

    const darwinTodo = verifyPlatformReleaseGate({
      commit: COMMIT,
      linuxReceipt: platformReceipt("linux"),
      darwinReceipt: platformReceipt("darwin", {
        steps: [{ id: "full-test-suite", status: "passed", artifact: validArtifact({ counts: { total: 11, passed: 10, todo: 1 } }) }]
      }),
      optInReceipts: [optInReceipt()]
    });
    expect(darwinTodo.ok).toBe(false);
    expect(darwinTodo.failures.some((f: string) => f.includes("darwin: Vitest step full-test-suite failed strict zero-skip"))).toBe(true);
  });

  it("runOptInQualification runs all three opt-in suites with strict zero-skip validation and produces a verifiable receipt", async () => {
    const root = mkdtempSync(join(tmpdir(), "amc-opt-in-run-"));
    roots.push(root);
    const outPath = join(root, "tmp", "release-gate", "opt-in.json");
    const calls: Array<{ id: string; args: string[]; env?: Record<string, string> }> = [];

    const execute = async (id: string, command: string, args: string[], options: { env?: Record<string, string> } = {}) => {
      calls.push({ id, args, env: options.env });
      const reportOpt = args.find((arg) => arg.startsWith("--outputFile.json="))!;
      const reportPath = reportOpt.slice("--outputFile.json=".length);
      writeFileSync(reportPath, JSON.stringify({
        success: true,
        numTotalTests: 1,
        numPassedTests: 1,
        numFailedTests: 0,
        numPendingTests: 0,
        numTodoTests: 0,
        numFailedTestSuites: 0,
        numPendingTestSuites: 0,
        testResults: [{ name: `${id}.ts`, status: "passed", message: "" }]
      }));
      return {
        id,
        command: [command, ...args].join(" "),
        status: "passed",
        startedAt: STAMP,
        endedAt: STAMP,
        stdout: "ok",
        stderr: "",
        remediation: null
      };
    };

    const receipt = await runOptInQualification({
      root,
      commit: COMMIT,
      platform: "linux",
      supervisordPath: "/usr/bin/supervisord",
      out: outPath,
      execute
    });

    expect(receipt.status).toBe("passed");
    expect(existsSync(outPath)).toBe(true);
    expect(calls.map((c) => c.id)).toEqual(REQUIRED_OPT_IN_STEPS);
    expect(calls[0]!.env).toEqual({ AMC_QUALIFICATION_SUPERVISORD: "/usr/bin/supervisord" });
    expect(calls[2]!.env).toEqual({ AMC_SUBJECT_SEARCH_PERF: "1" });

    const persisted = JSON.parse(readFileSync(outPath, "utf8"));
    const verified = verifyPlatformReleaseGate({
      commit: COMMIT,
      linuxReceipt: platformReceipt("linux"),
      darwinReceipt: platformReceipt("darwin"),
      optInReceipts: [persisted]
    });
    expect(verified.ok).toBe(true);
  });

  it("runOptInQualification fails closed when AMC_QUALIFICATION_SUPERVISORD is missing", async () => {
    const root = mkdtempSync(join(tmpdir(), "amc-opt-in-missing-"));
    roots.push(root);
    const execute = async (id: string, command: string, args: string[]) => {
      const reportOpt = args.find((arg) => arg.startsWith("--outputFile.json="))!;
      writeFileSync(reportOpt.slice("--outputFile.json=".length), JSON.stringify({
        success: true, numTotalTests: 1, numPassedTests: 1, numFailedTests: 0,
        numPendingTests: 0, numTodoTests: 0, numFailedTestSuites: 0, numPendingTestSuites: 0,
        testResults: [{ name: `${id}.ts`, status: "passed", message: "" }]
      }));
      return { id, command: [command, ...args].join(" "), status: "passed", startedAt: STAMP, endedAt: STAMP, stdout: "", stderr: "", remediation: null };
    };
    const receipt = await runOptInQualification({
      root,
      commit: COMMIT,
      supervisordPath: "",
      execute
    });
    expect(receipt.status).toBe("failed");
    expect(receipt.steps.find((s: { id: string }) => s.id === "supervisord-qualification")).toMatchObject({ status: "failed" });
  });
});
