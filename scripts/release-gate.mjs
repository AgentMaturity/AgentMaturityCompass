#!/usr/bin/env node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runGateDag } from "./lib/gateDag.mjs";
import { signGateReceipt } from "./lib/releaseGateReceipt.mjs";
import { validateZeroSkipVitestReport } from "./lib/vitestZeroSkipReport.mjs";

function resolveGitCommit(root) {
  const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", timeout: 10_000 });
  return git.status === 0 && /^[0-9a-f]{40}$/.test(git.stdout.trim()) ? git.stdout.trim() : null;
}

function outputTail(current, chunk) {
  return `${current}${chunk.toString()}`.slice(-4000);
}

function killProcessTree(child) {
  if (!child.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
      encoding: "utf8",
      timeout: 10_000
    });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try { child.kill("SIGKILL"); } catch { /* The process already exited. */ }
  }
}

async function runStep(id, command, args, options = {}) {
  const startedAt = new Date().toISOString();
  const timeoutMs = options.timeoutMs ?? 120_000;
  const result = await new Promise((resolveResult) => {
    let stdout = "";
    let stderr = "";
    let spawnError = null;
    let timedOut = false;
    const child = spawn(command, args, {
      cwd: options.cwd ?? process.cwd(),
      env: { ...process.env, ...(options.env ?? {}) },
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });
    child.stdout?.on("data", (chunk) => { stdout = outputTail(stdout, chunk); });
    child.stderr?.on("data", (chunk) => { stderr = outputTail(stderr, chunk); });
    child.on("error", (error) => { spawnError = error; });
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, timeoutMs);
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      resolveResult({ status, signal, stdout, stderr, error: spawnError, timedOut });
    });
  });
  const passed = result.status === 0 && !result.error && !result.timedOut;
  const errorDetail = result.timedOut
    ? `TimeoutError: process tree exceeded ${timeoutMs}ms and was terminated.`
    : result.error
      ? `${result.error.name}: ${result.error.message}`
      : result.signal && result.status !== 0
        ? `Process exited from signal ${result.signal}.`
        : "";
  return {
    id,
    command: `${command} ${args.join(" ")}`.trim(),
    status: passed ? "passed" : "failed",
    startedAt,
    endedAt: new Date().toISOString(),
    stdout: result.stdout,
    stderr: [result.stderr, errorDetail].filter(Boolean).join("\n").slice(-4000),
    remediation: passed ? null : options.remediation ?? `Fix ${id} and rerun npm run release:gate.`
  };
}

function skippedStep(id, reason) {
  return {
    id,
    command: null,
    status: "skipped",
    startedAt: new Date().toISOString(),
    endedAt: new Date().toISOString(),
    stdout: "",
    stderr: "",
    remediation: reason
  };
}

async function cliSmokeStep(root, execute) {
  const tmp = mkdtempSync(join(tmpdir(), "amc-release-gate-"));
  try {
    const cli = join(root, "dist", "cli.js");
    if (!existsSync(cli)) {
      return {
        id: "cli-smoke",
        command: `node ${cli} --help`,
        status: "failed",
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        stdout: "",
        stderr: "dist/cli.js missing",
        remediation: "Run npm run build before release smoke checks."
      };
    }
    const help = await execute("cli-smoke-help", "node", [cli, "--help"], { cwd: tmp, timeoutMs: 30_000 });
    const packs = await execute("domain-pack-smoke", "node", [cli, "domain", "pack", "list", "--json"], { cwd: tmp, timeoutMs: 30_000 });
    const passed = help.status === "passed" && packs.status === "passed" && packs.stdout.includes("\"packId\"");
    return {
      id: "cli-and-domain-smoke",
      command: "node dist/cli.js --help && node dist/cli.js domain pack list --json",
      status: passed ? "passed" : "failed",
      startedAt: help.startedAt,
      endedAt: packs.endedAt,
      stdout: `${help.stdout}\n${packs.stdout}`.slice(-4000),
      stderr: `${help.stderr}\n${packs.stderr}`.slice(-4000),
      remediation: passed ? null : "Fix CLI startup or domain pack catalog output."
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function liveHealthStep(liveUrl, execute) {
  if (!liveUrl) {
    return skippedStep("live-deploy-health", "live-deploy-health skipped: no supported deployment until D-03 names one (written skip until P2-06).");
  }
  return execute("live-deploy-health", "node", ["-e", `
const url = process.argv[1];
const controller = new AbortController();
setTimeout(() => controller.abort(), 10000);
fetch(url, { signal: controller.signal }).then((res) => {
  if (!res.ok) throw new Error('HTTP ' + res.status);
  console.log('live health ok ' + res.status);
}).catch((error) => { console.error(error.message); process.exit(1); });
`, liveUrl], {
    timeoutMs: 15_000,
    remediation: "Check deployment, DNS, TLS, and health endpoint before release."
  });
}

/** Run registered checks; dependency omissions remain explicit in the receipt. */
export async function releaseGate({
  root = process.cwd(), quick = false, liveUrl = process.env.AMC_RELEASE_GATE_LIVE_URL,
  supervisordPath = process.env.AMC_QUALIFICATION_SUPERVISORD,
  runTraceTransition = process.env.AMC_QUALIFICATION_TRACE_TRANSITION === "1",
  platform = process.platform,
  commit = resolveGitCommit(root),
  execute = runStep
} = {}) {
  const supervisordBin = typeof supervisordPath === "string" ? supervisordPath.trim() : "";
  const traceTransitionEnabled = Boolean(runTraceTransition);
  const temporary = mkdtempSync(join(tmpdir(), "amc-release-gate-artifacts-"));
  const inventoryPath = join(temporary, "CLI_COMMAND_INVENTORY.md");
  let steps = [];
  const tasks = [];
  const add = (id, run, needs = []) => tasks.push({ id, run, needs, allowFailure: false,
    after: tasks.length ? [tasks[tasks.length - 1].id] : [] });
  const step = (id, command, args, options = {}) => execute(id, command, args, { cwd: root, ...options });
  const vitestStep = async (id, args, timeoutMs, skipReason, options = {}) => {
    const { skip = quick, env } = options;
    let testReportPath = null;
    if (!skip) {
      const reports = join(root, "tmp", "release-gate");
      mkdirSync(reports, { recursive: true });
      testReportPath = join(mkdtempSync(join(reports, `vitest-${id}-`)), "results.json");
    }
    const suite = skip
      ? skippedStep(id, skipReason)
      : await step(id, "npx", ["vitest", "run", ...args, "--reporter=dot", "--reporter=json",
        ...(testReportPath ? [`--outputFile.json=${testReportPath}`] : [])], {
        timeoutMs, ...(env ? { env } : {}), remediation: `Fix ${id} before release.`
      });
    if (testReportPath) {
      const artifact = validateZeroSkipVitestReport(testReportPath);
      if (suite.status === "passed" && !artifact.valid) {
        suite.status = "failed";
        suite.stderr = "Vitest exited successfully without a valid JSON report of passing tests and zero failed, pending, todo, or errored suites.";
        suite.remediation = "Fix structured Vitest reporting and execute every mandatory test before qualifying the full suite.";
      }
      suite.artifact = artifact;
    }
    return suite;
  };
  try {
    add("console-js-syntax", () => step("console-js-syntax", "node", ["--check", "src/console/assets/app.js"], {
      remediation: "Fix Studio JavaScript syntax."
    }));
    add("openapi-parse", () => step("openapi-parse", "node", ["-e", "import('yaml').then(YAML=>{const fs=require('fs'); YAML.parse(fs.readFileSync('website/openapi.yaml','utf8'));})"], {
      remediation: "Fix website/openapi.yaml syntax."
    }));
    add("threat-model-review", () => step("threat-model-review", "node", ["scripts/check-threat-model.mjs", "--release"], {
      remediation: "Review the controls on a current ancestor, update the security map and run the release check in a full checkout."
    }));
    add("typecheck", () => step("typecheck", "npm", ["run", "typecheck"], {
      timeoutMs: 600_000, remediation: "Fix TypeScript errors."
    }));
    add("typecheck-tests", () => step("typecheck-tests", "npm", ["run", "typecheck:tests"], {
      timeoutMs: 600_000, remediation: "Fix test TypeScript contracts without bypassing assertions or suppressing type errors."
    }));
    add("build", () => step("build", "npm", ["run", "build"], {
      timeoutMs: 600_000, remediation: "Fix package build and copied Studio assets."
    }));
    add("lint", () => step("lint", "npm", ["run", "lint"], {
      timeoutMs: 600_000, remediation: "Fix lint errors without weakening rules or concealing unsafe control flow."
    }));
    add("source-duplicates", () => step("source-duplicates", "npm", ["run", "check:duplicates"], {
      timeoutMs: 180_000, remediation: "Review duplicate findings; existing debt needs an explicit disposition, never an automatic waiver."
    }));
    add("source-dead-code", () => step("source-dead-code", "npm", ["run", "check:dead-code"], {
      timeoutMs: 180_000, remediation: "Verify reachability and dependencies before removing code or accepting existing debt."
    }));
    add("package-lint", () => step("package-lint", "npm", ["run", "check:package"], {
      timeoutMs: 120_000, remediation: "Fix published-package exports, declarations or file selection before release."
    }), ["build"]);
    add("citations", () => step("citations", "npm", ["run", "check:citations"], {
      timeoutMs: 120_000, remediation: "Fix citation findings, or update scripts/citations-baseline.json with a reviewed reason."
    }), ["build"]);

    add("packed-install", () => quick
      ? skippedStep("packed-install", "Quick mode skips fresh installed-package and cold evidence verification; run the full release gate.")
      : step("packed-install", "node", ["scripts/packed-install-check.mjs", "--no-build"], {
        timeoutMs: 600_000,
        remediation: "Fix the fresh installed package and native evidence verification. Packing uses --ignore-scripts to avoid recursive prepack."
      }), quick ? [] : ["build"]);
    add("gap-0626-adversarial-regression", () => step("gap-0626-adversarial-regression", "npx", ["vitest", "run", "tests/gap0626AdversarialRegression.test.ts"], {
      timeoutMs: 180_000,
      remediation: "Fix GAP-0626 synthetic adversarial regression fixture, expected DENIED decision, or Score/Shield/Watch rerun output."
    }), ["build"]);
    // Match CI: instrument the correctness suite, then measure performance without coverage or file concurrency.
    add("full-test-suite", () => vitestStep("full-test-suite", ["--coverage", "--coverage.reportOnFailure", "--exclude", "tests/performance/**"],
      7_200_000, "Quick mode skips the full Vitest suite; CI must run it before release.",
      // Either switch, inherited from the caller, would turn the global coverage floors off; empty means unset.
      { env: { AMC_COVERAGE_THRESHOLDS: "", AMC_COVERAGE_SHARD: "" } }), quick ? [] : ["build"]);
    add("performance-floors", () => vitestStep("performance-floors", ["tests/performance", "--no-file-parallelism"],
      600_000, "Quick mode skips serial performance floors; run the full release gate.",
      { env: { AMC_SUBJECT_SEARCH_PERF: "1" } }), quick ? [] : ["build"]);
    add("per-file-coverage", () => quick
      ? skippedStep("per-file-coverage", "Quick mode omits coverage measurement and per-file enforcement.")
      : step("per-file-coverage", "npm", ["run", "check:coverage"], {
        remediation: "Restore measured per-file coverage; baseline changes require explicit review."
      }), quick ? [] : ["full-test-suite"]);
    add("command-inventory", async () => {
      const inventory = await step("command-inventory", "node", ["dist/cli.js", "commands", "--markdown", "--out", inventoryPath], {
        remediation: "Fix live CLI command inventory generation. The gate never rewrites tracked docs."
      });
      const produced = existsSync(inventoryPath) && readFileSync(inventoryPath, "utf8").trim().length > 0;
      if (inventory.status === "passed" && !produced) {
        inventory.status = "failed";
        inventory.stderr = "CLI exited successfully without producing a nonempty command inventory.";
        inventory.remediation = "Fix CLI command inventory output before qualifying this build.";
      }
      return { ...inventory, artifact: { path: inventoryPath, produced, temporary: true, retained: false } };
    }, ["build"]);
    add("architecture-boundaries", () => step("architecture-boundaries", "node", ["scripts/architecture-boundaries-check.mjs"], {
      timeoutMs: 120_000,
      remediation: "Fix CLI/API/Studio boundary drift and rerun npm run check:architecture-boundaries."
    }));
    add("docs-drift-public-naming", () => step("docs-drift-public-naming", "npm", ["run", "check:docs-drift"], {
      remediation: "Fix public docs drift, stale quickscore primary path, or forbidden source-name leakage."
    }));
    add("regulatory-currency", () => step("regulatory-currency", "node", ["scripts/check-regulatory-currency.mjs"], {
      remediation: "Review the cited official sources, correct stale entries and run pnpm run check:regulatory-currency."
    }));
    add("model-pricing", () => quick
      ? skippedStep("model-pricing", "Quick mode omits external signature and model pricing currency checks.")
      : step("model-pricing", "node", ["scripts/check-model-pricing.mjs"], {
        remediation: "Review stale prices and supply the catalogue signature and independent pricing public key."
      }), ["build"]);
    add("runtime-dependency-audit", () => step("runtime-dependency-audit", "npm", ["run", "audit:runtime"], {
      timeoutMs: 120_000, remediation: "Fix runtime dependency advisories at moderate severity or higher."
    }));
    add("cli-and-domain-smoke", () => cliSmokeStep(root, step), ["build"]);
    add("backup-restore-qualification", () => vitestStep(
      "backup-restore-qualification", ["tests/backupQualification.test.ts", "--no-file-parallelism"], 240_000,
      "", { skip: false, env: { AMC_DRILL_RECEIPT_DIR: join(root, "tmp", "release-gate", "drills") } }
    ), ["build"]);
    add("install-persona-qa", () => quick
      ? skippedStep("install-persona-qa", "Quick mode skips isolated package install persona QA; run the full release gate before release.")
      : step("install-persona-qa", "npm", ["run", "qa:install-personas", "--", "--json", "--out", "tmp/persona-install-qa/latest.json"], {
        timeoutMs: 600_000,
        remediation: "Fix install, one-command score, domain-pack, or persona-specific CLI regressions."
      }), quick ? [] : ["build"]);
    add("supervisord-qualification", () => vitestStep(
      "supervisord-qualification",
      ["--mode", "supervisord", "--no-file-parallelism"],
      180_000,
      quick
        ? "Quick mode skips Supervisor worker qualification; set AMC_QUALIFICATION_SUPERVISORD and run the full release gate."
        : "supervisord-qualification skipped: set AMC_QUALIFICATION_SUPERVISORD to a Supervisor 4.x executable to execute npm run test:supervisord.",
      { skip: quick || !supervisordBin, env: supervisordBin ? { AMC_QUALIFICATION_SUPERVISORD: supervisordBin } : undefined }
    ), quick ? [] : ["build"]);
    add("trace-transition-qualification", () => vitestStep(
      "trace-transition-qualification",
      ["--mode", "trace-transition", "--no-file-parallelism"],
      360_000,
      quick
        ? "Quick mode skips receiver transition qualification; set AMC_QUALIFICATION_TRACE_TRANSITION=1 and run the full release gate."
        : "trace-transition-qualification skipped: set AMC_QUALIFICATION_TRACE_TRANSITION=1 in a full git checkout with matching pnpm-lock.yaml to execute npm run test:trace-transition.",
      { skip: quick || !traceTransitionEnabled }
    ), quick ? [] : ["build"]);
    add("live-deploy-health", () => liveHealthStep(liveUrl, step));
    steps = await runGateDag(tasks, (node, blocked) => skippedStep(node.id,
      `Required gates did not pass: ${blocked.join(", ")}; stale or missing evidence cannot qualify this check.`));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }

  const passed = steps.filter((step) => step.status === "passed").length;
  const failed = steps.filter((step) => step.status === "failed");
  const skipped = steps.filter((step) => step.status === "skipped");
  const counts = { executed: passed + failed.length, passed, failed: failed.length, skipped: skipped.length, total: steps.length };
  const partial = skipped.length > 0;
  return {
    schemaVersion: "2026-09-08", receiptType: "release-gate", createdAt: new Date().toISOString(),
    workspace: root, platform, commit, quick,
    // Preserve the process/check result contract; qualification carries completeness.
    status: failed.length === 0 ? "passed" : "failed",
    qualification: failed.length > 0 ? "failed" : partial ? "partial" : "complete",
    partial, counts,
    summary: `${passed}/${counts.executed} executed checks passed; ${failed.length} failed; ${skipped.length} skipped.`
      + (partial ? ` Acceptance is incomplete: ${skipped.map((step) => step.id).join(", ")}.` : " All registered checks were executed."),
    scope: "Registered checks only. Packed-install covers keyless native evidence by default; real-provider, platform-matrix and publication results require their own evidence.",
    steps,
    remediations: [...failed, ...skipped].map((step) => ({ id: step.id, status: step.status, remediation: step.remediation }))
  };
}

async function main() {
  const root = process.cwd();
  const args = process.argv.slice(2);
  const outArgIndex = args.indexOf("--out");
  if (outArgIndex >= 0 && (!args[outArgIndex + 1] || args[outArgIndex + 1].startsWith("--"))) {
    throw new Error("--out requires a file path");
  }
  const outPath = outArgIndex >= 0 ? resolve(root, args[outArgIndex + 1]) : join(root, ".amc", "release-gate", "latest.json");
  const receipt = await releaseGate({ root, quick: args.includes("--quick") });
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  if (args.includes("--sign")) {
    const { loadReleasePrivateKey, loadReleasePublicKey } = await import("../dist/release/releaseSigner.js");
    const authentication = await signGateReceipt(receipt, loadReleasePrivateKey(), loadReleasePublicKey(root));
    writeFileSync(`${outPath}.sig`, `${JSON.stringify(authentication, null, 2)}\n`, "utf8");
  }
  if (args.includes("--json")) {
    process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
  } else {
    console.log(`${receipt.qualification.toUpperCase()} ${receipt.summary}`);
    console.log(`Receipt: ${outPath}`);
    for (const step of receipt.steps) console.log(`- ${step.status.toUpperCase()} ${step.id}`);
  }
  if (receipt.status === "failed") process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
