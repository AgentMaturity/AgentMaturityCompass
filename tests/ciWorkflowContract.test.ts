import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import YAML from "yaml";
import { balanceTestShards } from "../scripts/lib/ci-test-sequencer.js";

type Step = { name?: string; run?: string; uses?: string; if?: string; "continue-on-error"?: boolean | string;
  env?: Record<string, string>; with?: Record<string, unknown> };
type Job = { name?: string; if?: string; "runs-on"?: string; "timeout-minutes"?: number; "continue-on-error"?: boolean | string;
  strategy?: { matrix?: { "node-version"?: string[]; shard?: number[] } };
  permissions?: Record<string, string>; env?: Record<string, string>; steps: Step[] };
type Workflow = { on: Record<string, unknown>; jobs: Record<string, Job>;
  concurrency?: { group: string; "cancel-in-progress": string | boolean } };

const root = process.cwd();
const workflowText = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
const scripts = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts as Record<string, string>;
const parse = () => YAML.parse(workflowText) as Workflow;
const runShard = "github.event_name != 'pull_request' || matrix.node-version == '22'";
const retainShardReport = `always() && (${runShard})`;
/** The guard of a check that must still run, and report, after an earlier step such as the shard-report merge failed. */
const afterFailure = (condition?: string) => condition ? `\${{ !cancelled() && (${condition}) }}` : "${{ !cancelled() }}";
const required = (step: Step | undefined, condition?: string) => Boolean(step
  && (step["continue-on-error"] === undefined || step["continue-on-error"] === false)
  && (condition ? step.if === condition || step.if === afterFailure(condition)
    : !step.if || step.if === "always()" || step.if === "${{ always() }}" || step.if === afterFailure()));
const commandStep = (job: Job | undefined, command: string) => job?.steps.find(step => {
  const literal = command.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\n)\\s*${literal}(?:\\s|$)`).test(step.run ?? "");
});
const uploadStep = (job: Job, path: string) => job.steps.find(step => step.uses?.startsWith("actions/upload-artifact@")
  && String(step.with?.path ?? "").split(/\r?\n/).includes(path));
const PYTEST_INSTALL = "python3 -m pip install --require-hashes -r sdk/python/requirements-ci.txt";
/** tests/executionApiParity.test.ts drives pytest, so every job that runs the suite sets up Python and installs it. */
const installsPytest = (job: Job, condition?: string) => job.steps.some(step => step.uses?.startsWith("actions/setup-python@") && required(step, condition))
  && required(commandStep(job, PYTEST_INSTALL), condition);

/** Parse the actual CI workflow; missing or conditional mandatory checks cannot satisfy the contract. */
function ciWorkflowFailures(workflow: Workflow): string[] {
  const failures: string[] = [];
  if (!Object.prototype.hasOwnProperty.call(workflow.on, "workflow_dispatch")) failures.push("CI has no manual dispatch trigger");
  for (const id of ["build-test", "release-gate", "e2e-playwright"]) {
    const job = workflow.jobs[id];
    if (!job) failures.push(`Missing ${id} job`);
    else if (job["continue-on-error"] !== undefined && job["continue-on-error"] !== false) failures.push(`${id} can ignore failures`);
  }
  const build = workflow.jobs["build-test"];
  if (build) {
    for (const command of ["npm run lint", "npm run typecheck:tests", "npm run check:freeze",
      "npm run check:duplicates", "npm run check:dead-code"]) {
      if (!required(commandStep(build, command))) failures.push(`build-test does not require ${command}`);
    }
    // The instrumented suite runs the same Vitest tests as npm test, either in build-test or in test-shard's twelve
    // shards that build-test merges with coverage; performance files run separately without coverage.
    const coverage = commandStep(build, "npm run test:coverage");
    const shards = workflow.jobs["test-shard"];
    const shardRun = commandStep(shards, "npm run test:coverage");
    const merge = build.steps.find(step => /(?:^|\n)\s*npx vitest run --merge-reports \S+ --coverage\b/.test(step.run ?? ""));
    const sharded = required(shardRun, runShard) && /--shard=\$\{\{ matrix\.shard \}\}\/12\b/.test(shardRun?.run ?? "")
      && JSON.stringify(shards?.strategy?.matrix?.shard) === "[1,2,3,4,5,6,7,8,9,10,11,12]"
      && required(merge, runShard) && /blob-\*\.json \| wc -l\)" -eq 12/.test(merge?.run ?? "");
    if (!required(commandStep(build, "npm test")) && !((required(coverage) || sharded)
      && scripts.test === "vitest run" && scripts["test:coverage"] === "vitest run --coverage"
      && required(commandStep(build, "npx vitest run tests/performance --no-file-parallelism")))) {
      failures.push("build-test does not require the full test suite");
    }
    // Thresholds are checked in their own step, so one failed test cannot hide the checks after the merge.
    if (merge?.env?.AMC_COVERAGE_THRESHOLDS !== "off") failures.push("the shard-report merge still enforces coverage thresholds");
    else if (!commandStep(build, "npm run check:coverage-totals")
      || scripts["check:coverage-totals"] !== "node scripts/per-file-coverage.mjs --totals") failures.push("coverage thresholds are off in the merge and no step checks them");
    if (!/ --coverage\.reportOnFailure\b/.test(merge?.run ?? "")) failures.push("the shard-report merge does not pass --coverage.reportOnFailure");
    if (!(merge?.run ?? "").includes("--reporter=./scripts/lib/near-timeout-reporter.ts")) failures.push("the shard-report merge does not list tests near their time limit");
    for (const [command, condition] of [["npm run check:coverage-totals", runShard], ["npm run report:near-timeout", runShard],
      ["npx vitest run tests/performance --no-file-parallelism"], ["git status --porcelain=v1 --untracked-files=all"],
      ["npm run check:coverage", runShard]]) {
      const step = commandStep(build, command);
      if (!required(step, condition) || step?.if !== afterFailure(condition)) failures.push(`build-test skips ${command} when a test fails`);
    }
    if (shards && commandStep(shards, "git status --porcelain=v1 --untracked-files=all")?.if !== afterFailure(runShard)) {
      failures.push("test-shard skips its clean-tree check when a test fails");
    }
    if (shards && (!required(commandStep(shards, "npx playwright install --with-deps --only-shell chromium"), runShard)
      || shardRun?.env?.AMC_REQUIRE_BROWSER_CHECKER !== "1")) failures.push("test-shard does not require the L1-EDU-04 browser checker");
    const clean = commandStep(build, "git status --porcelain=v1 --untracked-files=all");
    if (!required(clean) || !/\bexit 1\b/.test(clean?.run ?? "")) failures.push("build-test has no failing clean-tree check");
    if (!required(commandStep(build, "npm run check:no-fabrication"))
      && !(required(commandStep(build, "npm run lint")) && scripts.lint.includes("node scripts/check-no-fabrication.mjs"))) {
      failures.push("build-test does not require the fabrication guard");
    }
  }
  for (const id of ["release-gate", "e2e-playwright"]) {
    const job = workflow.jobs[id];
    if (!job) continue;
    if (!job.steps.some(step => step.uses?.startsWith("actions/setup-node@") && step.with?.["node-version"] === "24")) {
      failures.push(`${id} does not use Node 24`);
    }
    if (!required(commandStep(job, "pnpm install --frozen-lockfile"))) failures.push(`${id} does not require frozen installation`);
    if (job.permissions?.contents !== "read" || Object.values(job.permissions).some(value => value !== "read")) {
      failures.push(`${id} permissions are not read-only`);
    }
  }
  // Both jobs run tests/executionApiParity.test.ts, which drives pytest.
  for (const id of ["test-shard", "release-gate"]) {
    const job = workflow.jobs[id];
    if (job && !installsPytest(job, id === "test-shard" ? runShard : undefined)) failures.push(`${id} does not install pytest`);
  }
  const gate = workflow.jobs["release-gate"];
  if (gate) {
    if (gate["runs-on"] !== "macos-latest") failures.push("release-gate does not execute the full native corpus on Darwin");
    if (gate.if !== "github.event_name != 'pull_request'") failures.push("release-gate is not restricted to non-PR events");
    if (gate["timeout-minutes"] !== 180) failures.push("release-gate does not have its 180-minute budget");
    // A hosted macOS runner cannot finish the unsharded instrumented suite in the gate's 2-hour cap, so CI runs the gate's
    // quick profile there (the full suite, coverage and performance floors run on Linux above) plus the Darwin-only work
    // quick skips; release.yml runs the full gate before every release.
    const run = commandStep(gate, "npm run release:gate -- --quick --json --out tmp/release-gate/ci.json");
    if (!required(run)) failures.push("release-gate does not require the gate and its receipt");
    const darwin = gate.steps.find(step => /git grep -lzE 'darwin\|sandbox-exec\|\[Ss\]eatbelt\|keychain'/.test(step.run ?? "")
      && /xargs -0 npx vitest run\b/.test(step.run ?? ""));
    if (!required(darwin)) failures.push("release-gate does not run the Darwin-specific test files");
    for (const command of ["node scripts/packed-install-check.mjs --no-build", "npm run qa:install-personas"]) {
      if (!required(commandStep(gate, command))) failures.push(`release-gate does not require ${command}`);
    }
    if ((run?.env?.AMC_RELEASE_GATE_LIVE_URL ?? gate.env?.AMC_RELEASE_GATE_LIVE_URL) !== "${{ vars.AMC_RELEASE_GATE_LIVE_URL }}") {
      failures.push("release-gate does not use the repository live-health variable");
    }
    const upload = uploadStep(gate, "tmp/release-gate/");
    if (!upload || !["always()", "${{ always() }}"].includes(upload.if ?? "")) failures.push("release-gate does not always retain its reports");
    if (!uploadStep(gate, "coverage/coverage-summary.json")) failures.push("release-gate does not retain measured coverage");
  }
  const playwright = workflow.jobs["e2e-playwright"];
  if (playwright) {
    if (!required(commandStep(playwright, "npx playwright install --with-deps chromium"))) failures.push("Playwright does not require Chromium and its dependencies");
    const run = commandStep(playwright, "npm run test:e2e");
    if (!required(run) || !run?.run?.includes("--reporter=line,html")) failures.push("Playwright does not require the full suite with an HTML report");
    const upload = uploadStep(playwright, "playwright-report/");
    if (!upload || !["failure()", "${{ failure() }}"].includes(upload.if ?? "")) failures.push("Playwright does not retain failure reports");
  }
  return failures;
}

const npmPublishText = readFileSync(join(root, ".github/workflows/npm-publish.yml"), "utf8");
const parseNpmPublish = () => YAML.parse(npmPublishText) as Workflow;

/** npm-publish's test-build runs `npm test` on every push to main and the Tuesday cron; version-pr needs it (LIVE-DEPLOY-04). */
function npmPublishFailures(workflow: Workflow): string[] {
  const job = workflow.jobs["test-build"];
  if (!job) return ["Missing test-build job"];
  const failures: string[] = [];
  const testAt = job.steps.findIndex(step => /(?:^|\n)\s*npm test(?:\s|$)/.test(step.run ?? ""));
  const installAt = job.steps.indexOf(commandStep(job, PYTEST_INSTALL)!);
  if (!installsPytest(job) || installAt < 0 || installAt > testAt) failures.push("test-build does not install pytest");
  const pinned = (text: Job | undefined) => text?.steps.find(step => step.uses?.startsWith("actions/setup-python@"))?.uses;
  if (pinned(job) !== pinned(parse().jobs["test-shard"])) failures.push("test-build does not pin setup-python as ci.yml test-shard does");
  return failures;
}

describe("CI workflow contract (P0-33)", () => {
  test("requires full tests, lint, guards, release qualification and Playwright in the actual workflow", () => {
    expect(ciWorkflowFailures(parse())).toEqual([]);
    expect(scripts.lint).toMatch(/^oxlint\s+--type-aware\s+--deny-warnings\b/);
    expect(scripts.lint).toContain("node scripts/lint-contract.mjs");
  });

  test("removing the Lint step fails the contract", () => {
    const workflow = parse();
    workflow.jobs["build-test"]!.steps = workflow.jobs["build-test"]!.steps.filter(step => step.name !== "Lint");
    expect(ciWorkflowFailures(workflow)).toContain("build-test does not require npm run lint");
  });

  test("only supersedes CI runs for the same pull request", () => {
    expect(parse().concurrency).toEqual({
      group: "ci-${{ github.event_name == 'pull_request' && format('pr-{0}', github.event.pull_request.number) || format('run-{0}', github.run_id) }}",
      "cancel-in-progress": "${{ github.event_name == 'pull_request' }}",
    });
  });

  test("keeps both named shard matrices and only gates shard work and coverage on PRs", () => {
    const { "test-shard": shards, "build-test": build } = parse().jobs;
    expect(shards?.name).toBeUndefined();
    expect(shards?.if).toBeUndefined();
    expect(shards?.strategy?.matrix).toEqual({ "node-version": ["22", "24"], shard: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] });
    expect(build?.strategy?.matrix).toEqual({ "node-version": ["22", "24"] });
    for (const step of shards!.steps) {
      expect(step.if).toBe(step.name === "Upload shard report" ? retainShardReport
        : step.name === "Tests left the checkout clean" ? afterFailure(runShard) : runShard);
    }
    expect(build!.steps.filter(step => step.if === runShard).map(step => step.name)).toEqual([
      "Download shard reports", "Merge shard reports (all tests must pass)",
    ]);
    expect(build!.steps.filter(step => step.if === afterFailure(runShard)).map(step => step.name)).toEqual([
      "Coverage thresholds", "Tests near their time limit", "Per-file coverage floors",
    ]);
    expect(build!.steps.find(step => step.name === "Upload coverage diagnostics")?.if).toBe(retainShardReport);
    expect(required(commandStep(build, "npx vitest run tests/performance --no-file-parallelism"))).toBe(true);
  });

  test("dropping a shard or the merged coverage step fails the contract", () => {
    const fewer = parse() as Workflow & { jobs: Record<string, Job & { strategy?: { matrix?: { shard?: number[] } } }> };
    fewer.jobs["test-shard"]!.strategy!.matrix!.shard = [1, 2, 3, 4, 5];
    expect(ciWorkflowFailures(fewer)).toContain("build-test does not require the full test suite");
    const unmerged = parse();
    unmerged.jobs["build-test"]!.steps = unmerged.jobs["build-test"]!.steps.filter(step => !/--merge-reports/.test(step.run ?? ""));
    expect(ciWorkflowFailures(unmerged)).toContain("build-test does not require the full test suite");
  });

  test("a later check that loses its guard against an earlier failure fails the contract", () => {
    const workflow = parse();
    commandStep(workflow.jobs["build-test"], "npm run check:coverage")!.if = runShard;
    delete commandStep(workflow.jobs["build-test"], "npx vitest run tests/performance --no-file-parallelism")!.if;
    commandStep(workflow.jobs["test-shard"], "git status --porcelain=v1 --untracked-files=all")!.if = runShard;
    expect(ciWorkflowFailures(workflow)).toEqual([
      "build-test skips npx vitest run tests/performance --no-file-parallelism when a test fails",
      "build-test skips npm run check:coverage when a test fails",
      "test-shard skips its clean-tree check when a test fails",
    ]);
  });

  test("a merge that still enforces coverage thresholds, or a missing or changed thresholds step, fails the contract", () => {
    const enforcing = parse();
    const merge = enforcing.jobs["build-test"]!.steps.find(step => /--merge-reports/.test(step.run ?? ""))!;
    delete merge.env!.AMC_COVERAGE_THRESHOLDS;
    expect(ciWorkflowFailures(enforcing)).toEqual(["the shard-report merge still enforces coverage thresholds"]);
    const unchecked = parse();
    unchecked.jobs["build-test"]!.steps = unchecked.jobs["build-test"]!.steps.filter(step => step.name !== "Coverage thresholds");
    expect(ciWorkflowFailures(unchecked)).toEqual(["coverage thresholds are off in the merge and no step checks them",
      "build-test skips npm run check:coverage-totals when a test fails"]);
    const script = scripts["check:coverage-totals"];
    scripts["check:coverage-totals"] = "node scripts/per-file-coverage.mjs";
    try {
      expect(ciWorkflowFailures(parse())).toEqual(["coverage thresholds are off in the merge and no step checks them"]);
    } finally { scripts["check:coverage-totals"] = script; }
  });

  test("distributes historically slow files and includes new files exactly once", () => {
    const slowFiles = ["tests/cliClaimLabels.e2e.test.ts", "tests/keys/atomicRotation.test.ts", "tests/evolve/evolveLoop.test.ts"];
    const files = [...slowFiles, ...Array.from({ length: 400 }, (_, i) => `tests/new-${i}.test.ts`)];
    const shards = balanceTestShards(files, 8, path => path);
    expect(shards).toHaveLength(8);
    expect(shards.every(shard => shard.length > 0)).toBe(true);
    expect(shards.flat().sort()).toEqual([...files].sort());
    expect(new Set(slowFiles.map(file => shards.findIndex(shard => shard.includes(file)))).size).toBe(slowFiles.length);
    expect(balanceTestShards([...files].reverse(), 8, path => path)).toEqual(shards);
  });

  test("dropping the Darwin test files or the packed install from release-gate fails the contract", () => {
    const workflow = parse();
    workflow.jobs["release-gate"]!.steps = workflow.jobs["release-gate"]!.steps.filter(step => !/xargs -0 npx vitest run|packed-install-check/.test(step.run ?? ""));
    expect(ciWorkflowFailures(workflow)).toEqual(expect.arrayContaining(["release-gate does not run the Darwin-specific test files",
      "release-gate does not require node scripts/packed-install-check.mjs --no-build"]));
  });

  test("removing the release-gate job fails the contract", () => {
    const workflow = parse();
    delete workflow.jobs["release-gate"];
    expect(ciWorkflowFailures(workflow)).toContain("Missing release-gate job");
  });

  test("ignoring source-quality or browser failures cannot qualify CI", () => {
    const workflow = parse();
    commandStep(workflow.jobs["build-test"], "npm run check:duplicates")!["continue-on-error"] = true;
    workflow.jobs["e2e-playwright"]!["continue-on-error"] = true;
    workflow.jobs["release-gate"]!["runs-on"] = "ubuntu-latest";
    const upload = uploadStep(workflow.jobs["release-gate"]!, "tmp/release-gate/")!;
    upload.with!.path = "tmp/release-gate/";
    expect(ciWorkflowFailures(workflow)).toContain("build-test does not require npm run check:duplicates");
    expect(ciWorkflowFailures(workflow)).toContain("e2e-playwright can ignore failures");
    expect(ciWorkflowFailures(workflow)).toContain("release-gate does not execute the full native corpus on Darwin");
    expect(ciWorkflowFailures(workflow)).toContain("release-gate does not retain measured coverage");
  });

  test("npm-publish test-build installs pytest before npm test, pinned as ci.yml pins it", () => {
    expect(npmPublishFailures(parseNpmPublish())).toEqual([]);
  });

  test("npm-publish test-build without pytest fails the contract", () => {
    const workflow = parseNpmPublish();
    workflow.jobs["test-build"]!.steps = workflow.jobs["test-build"]!.steps.filter(step => !/requirements-ci\.txt/.test(step.run ?? ""));
    expect(npmPublishFailures(workflow)).toEqual(["test-build does not install pytest"]);
  });

  test("a suite job without pytest fails the contract", () => {
    const workflow = parse();
    for (const id of ["test-shard", "release-gate"]) workflow.jobs[id]!.steps = workflow.jobs[id]!.steps.filter(step => !/requirements-ci\.txt/.test(step.run ?? ""));
    expect(ciWorkflowFailures(workflow)).toEqual(["test-shard does not install pytest", "release-gate does not install pytest"]);
  });
});

describe("nightly platform coverage", () => {
  const nightly = YAML.parse(readFileSync(join(root, ".github/workflows/nightly-compatibility-matrix.yml"), "utf8")) as {
    jobs: Record<string, Job & { strategy: { "fail-fast": boolean; matrix: { os: string[]; "node-version"?: string[] } };
      concurrency?: { group: string; queue: string }; "continue-on-error"?: boolean }>;
  };
  test("both native Windows previews must check the protected profile and a real Studio restart", () => {
    const preview = nightly.jobs["windows-preview"]!;
    expect(preview).toBeDefined();
    expect(preview["runs-on"]).toBe("${{ matrix.os }}");
    expect(preview.strategy).toEqual({
      "fail-fast": false,
      matrix: { include: [{ os: "windows-latest", arch: "x64" }, { os: "windows-11-arm", arch: "arm64" }] }
    });
    expect(preview["continue-on-error"]).not.toBe(true);
    const go = preview.steps.find(step => step.uses?.startsWith("actions/setup-go@"));
    expect(go?.with).toMatchObject({ "go-version-file": "scripts/desktop/windows/go.mod", architecture: "${{ matrix.arch }}" });
    for (const command of ["pnpm install --frozen-lockfile", "npm run qualify:windows-preview -- ${{ matrix.arch }}"]) {
      expect(required(commandStep(preview, command)), command).toBe(true);
    }
    expect(scripts["qualify:windows-preview"]).toBe("node scripts/qualify-windows-preview.mjs");
    const uploads = preview.steps.filter(step => step.uses?.startsWith("actions/upload-artifact@"));
    expect(uploads.map(step => step.with?.path)).toEqual(["tmp/windows-preview/report.json"]);
    expect(uploads[0]?.with?.["if-no-files-found"]).toBe("error");
    expect(JSON.stringify(preview)).not.toContain("AMC_TEST_WINDOWS_UI");
  });

  test("all three Mac jobs queue in this run while Windows and Linux keep independent groups", () => {
    const platforms = nightly.jobs["compatibility-matrix"]!;
    const installers = nightly.jobs["desktop-installers"]!;
    expect(platforms.strategy.matrix.os).toEqual(["ubuntu-latest", "ubuntu-24.04-arm", "macos-latest", "windows-latest"]);
    expect(platforms.strategy.matrix["node-version"]).toEqual(["22", "24"]);
    expect(installers.strategy.matrix.os).toEqual(["macos-latest", "windows-latest"]);
    for (const job of [platforms, installers]) {
      expect(job.strategy["fail-fast"]).toBe(false);
      expect(job["continue-on-error"]).not.toBe(true);
    }
    expect(platforms.concurrency).toEqual({
      group: "amc-nightly-${{ github.run_id }}-${{ matrix.os == 'macos-latest' && matrix.os || format('{0}-{1}', matrix.os, matrix.node-version) }}", queue: "max"
    });
    expect(installers.concurrency).toEqual({ group: "amc-nightly-${{ github.run_id }}-${{ matrix.os }}", queue: "max" });
  });
});
