#!/usr/bin/env node
/**
 * Strict per-platform zero-skip release gate (no allowlist).
 *
 * A release commit requires three passing, zero-skip run receipts bound to the
 * exact 40-hex commit:
 *   1. linux   (platform === "linux")
 *   2. darwin  (platform === "darwin")
 *   3. opt-in  (supervisord-qualification, trace-transition-qualification,
 *               subject-search-performance)
 *
 * Any missing run, commit/platform mismatch, or skipped/pending/todo test blocks release.
 *
 * Usage:
 *   node scripts/release-platform-gate.mjs run-opt-in --out <path> [--commit <sha>]
 *   node scripts/release-platform-gate.mjs verify --commit <sha> --linux <path> --darwin <path> --opt-in <path> [--opt-in <path> ...] [--out <path>]
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import { isValidZeroSkipArtifact, validateZeroSkipVitestReport } from "./lib/vitestZeroSkipReport.mjs";

export const PLATFORM_GATE_SCHEMA = "amc.release-platform-gate/1";
export const RELEASE_RUN_SCHEMA = "amc.release-run/1";
export const REQUIRED_RUNS = ["linux", "darwin", "opt-in"];
export const REQUIRED_OPT_IN_STEPS = [
  "supervisord-qualification",
  "trace-transition-qualification",
  "subject-search-performance"
];

const COMMIT_RE = /^[0-9a-f]{40}$/;

function resolveGitCommit(root) {
  const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", timeout: 10_000 });
  if (git.status === 0 && COMMIT_RE.test(git.stdout.trim())) return git.stdout.trim();
  return null;
}

function outputTail(current, chunk) {
  return `${current}${chunk.toString()}`.slice(-4000);
}

async function defaultExecute(id, command, args, options = {}) {
  const startedAt = new Date().toISOString();
  const timeoutMs = options.timeoutMs ?? 300_000;
  const result = await new Promise((resolveResult) => {
    let stdout = "";
    let stderr = "";
    let spawnError = null;
    let timedOut = false;
    const child = spawn(command, args, {
      cwd: options.cwd ?? process.cwd(),
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: ["ignore", "pipe", "pipe"]
    });
    child.stdout?.on("data", (chunk) => { stdout = outputTail(stdout, chunk); });
    child.stderr?.on("data", (chunk) => { stderr = outputTail(stderr, chunk); });
    child.on("error", (error) => { spawnError = error; });
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill("SIGKILL"); } catch { /* already exited */ }
    }, timeoutMs);
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      resolveResult({ status, signal, stdout, stderr, error: spawnError, timedOut });
    });
  });
  const passed = result.status === 0 && !result.error && !result.timedOut;
  return {
    id,
    command: `${command} ${args.join(" ")}`.trim(),
    status: passed ? "passed" : "failed",
    startedAt,
    endedAt: new Date().toISOString(),
    stdout: result.stdout,
    stderr: result.stderr || (result.timedOut ? `Timed out after ${timeoutMs}ms.` : result.error?.message ?? ""),
    remediation: passed ? null : options.remediation ?? `Fix ${id} before release.`
  };
}

function validatePlatformReceipt(label, expectedPlatform, receipt, commit, failures) {
  if (!receipt || typeof receipt !== "object") {
    failures.push(`${label}: missing receipt (a missing ${label} run blocks the release)`);
    return { present: false, ok: false, commit: null, platform: null, vitestSteps: 0 };
  }
  const before = failures.length;
  if (receipt.commit !== commit) {
    failures.push(`${label}: commit is ${receipt.commit ?? "(missing)"}, expected ${commit}`);
  }
  if (receipt.platform !== expectedPlatform) {
    failures.push(`${label}: platform is ${receipt.platform ?? "(missing)"}, expected ${expectedPlatform}`);
  }
  if (receipt.status !== "passed") {
    failures.push(`${label}: status is ${receipt.status ?? "(missing)"}, expected passed`);
  }
  const steps = Array.isArray(receipt.steps) ? receipt.steps : [];
  if (steps.length === 0) {
    failures.push(`${label}: receipt has no recorded steps`);
  }
  for (const step of steps) {
    if (step?.status === "failed") {
      failures.push(`${label}: step ${step.id ?? "(unnamed)"} failed`);
    }
  }
  const vitestSteps = steps.filter((step) => step?.artifact && typeof step.artifact === "object" && "counts" in step.artifact);
  if (vitestSteps.length === 0) {
    failures.push(`${label}: receipt has no verified zero-skip Vitest step`);
  }
  for (const step of vitestSteps) {
    if (step.status !== "passed") {
      failures.push(`${label}: Vitest step ${step.id} status is ${step.status}, expected passed`);
    }
    if (!isValidZeroSkipArtifact(step.artifact)) {
      failures.push(`${label}: Vitest step ${step.id} failed strict zero-skip report validation`);
    }
  }
  return {
    present: true,
    ok: failures.length === before,
    commit: receipt.commit ?? null,
    platform: receipt.platform ?? null,
    vitestSteps: vitestSteps.length
  };
}

/**
 * Verify that a release commit has passing, zero-skip Linux, macOS, and opt-in receipts.
 * Missing runs, mismatched commits/platforms, or any skipped test fail closed.
 *
 * @param {{ commit?: string | null, linuxReceipt?: Record<string, any> | null, darwinReceipt?: Record<string, any> | null, optInReceipts?: Array<Record<string, any> | null> }} [options]
 */
export function verifyPlatformReleaseGate({ commit, linuxReceipt, darwinReceipt, optInReceipts = [] } = {}) {
  const failures = [];
  if (!COMMIT_RE.test(commit ?? "")) {
    failures.push(`commit: invalid or missing 40-hex commit (${commit ?? "(missing)"})`);
  }
  const linux = validatePlatformReceipt("linux", "linux", linuxReceipt, commit, failures);
  const darwin = validatePlatformReceipt("darwin", "darwin", darwinReceipt, commit, failures);

  const receipts = Array.isArray(optInReceipts) ? optInReceipts.filter(Boolean) : [];
  const optInSteps = new Map();
  if (receipts.length === 0) {
    failures.push("opt-in: missing receipt (missing opt-in runs block the release)");
  } else {
    receipts.forEach((receipt, index) => {
      const tag = `opt-in[${index}]`;
      if (receipt.commit !== commit) {
        failures.push(`${tag}: commit is ${receipt.commit ?? "(missing)"}, expected ${commit}`);
      }
      if (receipt.status !== "passed") {
        failures.push(`${tag}: status is ${receipt.status ?? "(missing)"}, expected passed`);
      }
      const steps = Array.isArray(receipt.steps) ? receipt.steps : [];
      for (const step of steps) {
        if (REQUIRED_OPT_IN_STEPS.includes(step?.id)) {
          optInSteps.set(step.id, step);
        }
      }
    });
  }

  const optInSummary = {};
  for (const id of REQUIRED_OPT_IN_STEPS) {
    const step = optInSteps.get(id);
    if (!step) {
      failures.push(`opt-in: missing required step ${id}`);
      optInSummary[id] = { present: false, ok: false };
      continue;
    }
    const before = failures.length;
    if (step.status !== "passed") {
      failures.push(`opt-in: required step ${id} status is ${step.status ?? "(missing)"}, expected passed`);
    }
    if (!isValidZeroSkipArtifact(step.artifact)) {
      failures.push(`opt-in: required step ${id} failed strict zero-skip report validation`);
    }
    optInSummary[id] = { present: true, ok: failures.length === before };
  }

  const ok = failures.length === 0;
  return {
    schema: PLATFORM_GATE_SCHEMA,
    verifiedAt: new Date().toISOString(),
    commit: commit ?? null,
    status: ok ? "passed" : "failed",
    ok,
    requiredRuns: REQUIRED_RUNS,
    requiredOptInSteps: REQUIRED_OPT_IN_STEPS,
    runs: {
      linux,
      darwin,
      "opt-in": {
        present: receipts.length > 0,
        ok: receipts.length > 0 && REQUIRED_OPT_IN_STEPS.every((id) => optInSummary[id]?.ok),
        steps: optInSummary
      }
    },
    failures
  };
}

/**
 * Execute all required opt-in qualification suites under the strict zero-skip rule
 * and return (and optionally write) a release-run receipt bound to the current commit.
 *
 * @param {{ root?: string, commit?: string | null, platform?: string, supervisordPath?: string | null, out?: string | null, execute?: Function }} [options]
 */
export async function runOptInQualification({
  root = process.cwd(),
  commit = resolveGitCommit(root),
  platform = process.platform,
  supervisordPath = process.env.AMC_QUALIFICATION_SUPERVISORD,
  out = null,
  execute = defaultExecute
} = {}) {
  const supervisordBin = typeof supervisordPath === "string" ? supervisordPath.trim() : "";
  const reportsDir = join(root, "tmp", "release-gate");
  mkdirSync(reportsDir, { recursive: true });

  const runVitest = async (id, args, timeoutMs, env) => {
    const reportPath = join(mkdtempSync(join(reportsDir, `vitest-${id}-`)), "results.json");
    const stepResult = await execute(
      id,
      "npx",
      ["vitest", "run", ...args, "--reporter=dot", "--reporter=json", `--outputFile.json=${reportPath}`],
      { cwd: root, timeoutMs, ...(env ? { env } : {}), remediation: `Fix ${id} before release.` }
    );
    const artifact = validateZeroSkipVitestReport(reportPath);
    if (stepResult.status === "passed" && !artifact.valid) {
      stepResult.status = "failed";
      stepResult.stderr = "Vitest exited successfully without a valid zero-skip JSON report.";
      stepResult.remediation = `Ensure ${id} executes with zero skipped, pending, todo, or failed tests.`;
    }
    return { ...stepResult, artifact };
  };

  const steps = [];
  if (!supervisordBin) {
    const now = new Date().toISOString();
    steps.push({
      id: "supervisord-qualification",
      command: null,
      status: "failed",
      startedAt: now,
      endedAt: now,
      stdout: "",
      stderr: "AMC_QUALIFICATION_SUPERVISORD is required for strict opt-in release qualification.",
      remediation: "Set AMC_QUALIFICATION_SUPERVISORD to a Supervisor 4.x executable path and rerun.",
      artifact: { path: null, produced: false, valid: false, sha256: null, counts: null, temporary: false, retained: false }
    });
  } else {
    steps.push(await runVitest(
      "supervisord-qualification",
      ["--mode", "supervisord", "--no-file-parallelism"],
      180_000,
      { AMC_QUALIFICATION_SUPERVISORD: supervisordBin }
    ));
  }

  steps.push(await runVitest(
    "trace-transition-qualification",
    ["--mode", "trace-transition", "--no-file-parallelism"],
    360_000
  ));

  steps.push(await runVitest(
    "subject-search-performance",
    ["tests/performance/sessionSubjectSearch.performance.test.ts", "--no-file-parallelism"],
    300_000,
    { AMC_SUBJECT_SEARCH_PERF: "1" }
  ));

  const failed = steps.filter((s) => s.status !== "passed");
  const receipt = {
    schema: RELEASE_RUN_SCHEMA,
    runKind: "opt-in",
    createdAt: new Date().toISOString(),
    commit: commit ?? null,
    platform,
    status: failed.length === 0 ? "passed" : "failed",
    steps
  };
  if (out) {
    const outPath = resolve(root, out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  }
  return receipt;
}

function option(args, name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function optionsAll(args, name) {
  const values = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name && args[i + 1]) values.push(args[i + 1]);
  }
  return values;
}

function readReceiptOrNull(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  try { return JSON.parse(readFileSync(filePath, "utf8")); } catch { return null; }
}

async function main(args) {
  const [command] = args;
  const root = process.cwd();
  if (command === "run-opt-in") {
    const receipt = await runOptInQualification({
      root,
      commit: option(args, "--commit") ?? resolveGitCommit(root),
      out: option(args, "--out") ?? join(root, "tmp", "release-gate", "opt-in.json")
    });
    process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
    if (receipt.status !== "passed") process.exitCode = 1;
    return;
  }
  if (command === "verify") {
    const commit = option(args, "--commit");
    const linuxPath = option(args, "--linux");
    const darwinPath = option(args, "--darwin");
    const optInPaths = optionsAll(args, "--opt-in");
    const result = verifyPlatformReleaseGate({
      commit,
      linuxReceipt: readReceiptOrNull(linuxPath),
      darwinReceipt: readReceiptOrNull(darwinPath),
      optInReceipts: optInPaths.map(readReceiptOrNull)
    });
    const out = option(args, "--out");
    if (out) {
      const outPath = resolve(root, out);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  throw new Error(`Unknown command ${command ?? "(none)"}; use run-opt-in or verify.`);
}

if (isEntrypoint(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`release platform gate: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
