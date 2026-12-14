import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { checkCoverageTotals, coverageFiles, coverageSourceFiles, checkPerFileCoverage, readCoverageThresholds }
  from "../scripts/per-file-coverage.mjs";

const thresholdsFile = join(process.cwd(), "scripts/quality/coverage-thresholds.json");

const measures = (covered: number, total = 10) => Object.fromEntries(["lines", "functions", "branches", "statements"]
  .map(metric => [metric, { total, covered }]));
const baseline = { v: 1, files: { "src/existing.ts": measures(8) },
  newFileMinimum: { lines: 65, functions: 75, branches: 59, statements: 64 } };

describe("per-file coverage ratchet", () => {
  it("rejects a file regression even when another file increases the aggregate", () => {
    const failures = checkPerFileCoverage({ "src/existing.ts": measures(7), "src/new.ts": measures(100, 100) }, baseline);
    expect(failures).toHaveLength(4);
    expect(failures[0]).toMatchObject({ file: "src/existing.ts", actual: 70, minimum: 80 });
  });
  it("allows measured floors and improved coverage", () => {
    expect(checkPerFileCoverage({ "src/existing.ts": measures(8) }, baseline)).toEqual([]);
    expect(checkPerFileCoverage({ "src/existing.ts": measures(9) }, baseline)).toEqual([]);
  });
  it("refuses dilution by uncovered code even when the covered count is unchanged", () => {
    expect(checkPerFileCoverage({ "src/existing.ts": measures(8, 11) }, baseline)).toHaveLength(4);
  });
  it("enforces existing global minimums on new source files", () => {
    expect(checkPerFileCoverage({ "src/existing.ts": measures(8), "src/new.ts": measures(0) }, baseline)).toHaveLength(4);
    expect(checkPerFileCoverage({ "src/existing.ts": measures(8), "src/new.ts": measures(8) }, baseline)).toEqual([]);
  });
  it("refuses an omitted baseline file instead of shrinking the denominator", () => {
    expect(checkPerFileCoverage({}, baseline)).toEqual([{ file: "src/existing.ts", reason: expect.stringContaining("missing") }]);
  });
  it("refuses newly added source omitted from the coverage report", () => {
    expect(checkPerFileCoverage({ "src/existing.ts": measures(8) }, baseline, ["src/existing.ts", "src/missing.ts"]))
      .toEqual([{ file: "src/missing.ts", reason: "New source file has no coverage evidence" }]);
  });
  it("refuses stale coverage for source that no longer exists", () => {
    expect(checkPerFileCoverage({ "src/existing.ts": measures(8) }, baseline, []))
      .toEqual([{ file: "src/existing.ts", reason: "Coverage evidence does not match the current source inventory" }]);
  });
  it("normalizes paths to the exact clone root and rejects outside files", () => {
    expect(coverageFiles({ total: {}, "/tmp/clone/src/a.ts": measures(8) }, "/tmp/clone")).toEqual({ "src/a.ts": measures(8) });
    expect(() => coverageFiles({ "/tmp/other/src/a.ts": measures(8) }, "/tmp/clone")).toThrow(/outside/);
  });
  it("normalizes verifier evidence alongside AMC source without changing file identity", () => {
    expect(coverageFiles({ total: {}, "src/a.ts": measures(8),
      "/tmp/clone/packages/verifier/src/index.ts": measures(8),
      "packages/verifier/src/records/evidence.ts": measures(8) }, "/tmp/clone"))
      .toEqual({ "src/a.ts": measures(8), "packages/verifier/src/index.ts": measures(8),
        "packages/verifier/src/records/evidence.ts": measures(8) });
  });
  it.each(["/tmp/other/packages/verifier/src/index.ts", "packages/other/src/index.ts",
    "packages/verifier/src-extra/index.ts", "packages/verifier/index.ts", "src-extra/index.ts",
    "packages/verifier/src/../../other/index.ts"])("rejects coverage outside the two exact source roots: %s", path => {
    expect(() => coverageFiles({ [path]: measures(8) }, "/tmp/clone")).toThrow(/outside source scope/);
  });
  it("inventories both source roots while preserving existing coverage exclusions", () => {
    const root = mkdtempSync(join(tmpdir(), "amc-coverage-inventory-"));
    try {
      for (const file of ["src/existing.ts", "src/console/view.ts", "src/dashboard/view.ts", "src/types.d.ts",
        "src/nested/tests/fixture.ts", "packages/verifier/src/index.ts", "packages/verifier/src/records/evidence.ts",
        "packages/verifier/src/types.d.ts", "packages/verifier/src/tests/fixture.ts", "packages/other/src/ignored.ts"]) {
        const path = join(root, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, "export const fixture = true;\n");
      }
      expect(coverageSourceFiles(root)).toEqual([
        "packages/verifier/src/index.ts", "packages/verifier/src/records/evidence.ts", "src/existing.ts"
      ]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  it("requires verifier files to meet the unchanged new-source minimums", () => {
    const file = "packages/verifier/src/index.ts";
    const files = coverageFiles({ "src/existing.ts": measures(8), [file]: measures(0) }, "/tmp/clone");
    const expected = ["src/existing.ts", file];
    expect(checkPerFileCoverage(files, baseline, expected)).toEqual([
      { file, metric: "lines", actual: 0, minimum: 65 },
      { file, metric: "functions", actual: 0, minimum: 75 },
      { file, metric: "branches", actual: 0, minimum: 59 },
      { file, metric: "statements", actual: 0, minimum: 64 }
    ]);
    expect(checkPerFileCoverage({ ...files, [file]: measures(8) }, baseline, expected)).toEqual([]);
  });
  it("refuses missing verifier evidence and stale verifier inventory", () => {
    const file = "packages/verifier/src/index.ts";
    const files = coverageFiles({ "src/existing.ts": measures(8) }, "/tmp/clone");
    expect(checkPerFileCoverage(files, baseline, ["src/existing.ts", file]))
      .toEqual([{ file, reason: "New source file has no coverage evidence" }]);
    expect(checkPerFileCoverage({ ...files, [file]: measures(8) }, baseline, ["src/existing.ts"]))
      .toEqual([{ file, reason: "Coverage evidence does not match the current source inventory" }]);
  });
  it("refuses empty evidence and impossible counts", () => {
    expect(() => coverageFiles({ total: {} }, "/tmp/clone")).toThrow(/no source files/);
    expect(() => coverageFiles({ "/tmp/clone/src/a.ts": measures(11) }, "/tmp/clone")).toThrow(/Invalid coverage counts/);
    expect(() => checkPerFileCoverage({ "src/existing.ts": measures(8) }, { ...baseline, files: {} })).toThrow(/Missing/);
  });
  it("applies a platform floor only on that platform and only to the metrics it names", () => {
    const withLinux = { ...baseline, platformFloors: { linux: { "src/existing.ts": { branches: { total: 10, covered: 6 } } } } };
    const branchesAtSix = { ...measures(8), branches: { total: 10, covered: 6 } };
    expect(checkPerFileCoverage({ "src/existing.ts": branchesAtSix }, withLinux, undefined, "linux")).toEqual([]);
    expect(checkPerFileCoverage({ "src/existing.ts": branchesAtSix }, withLinux, undefined, "darwin"))
      .toEqual([{ file: "src/existing.ts", metric: "branches", actual: 60, minimum: 80 }]);
    expect(checkPerFileCoverage({ "src/existing.ts": measures(7) }, withLinux, undefined, "linux")).toHaveLength(3);
  });
  it("refuses a platform floor for a file the shared baseline does not track", () => {
    const stale = { ...baseline, platformFloors: { linux: { "src/gone.ts": { lines: { total: 1, covered: 0 } } } } };
    expect(() => checkPerFileCoverage({ "src/existing.ts": measures(8) }, stale, undefined, "linux")).toThrow(/platform floor/);
  });
  it("treats files without executable statements as fully covered, without granting coverage to later code", () => {
    const empty = { ...baseline, files: { "src/existing.ts": measures(0, 0) } };
    expect(checkPerFileCoverage({ "src/existing.ts": measures(0, 0) }, empty)).toEqual([]);
    expect(checkPerFileCoverage({ "src/existing.ts": measures(0, 1) }, empty)).toHaveLength(4);
  });
});

describe("global coverage thresholds in vitest.config.ts", () => {
  const resolveThresholds = async (env: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value as string);
    try {
      const { default: config } = await import("../vitest.config.js");
      const resolved = (config as unknown as (env: { mode: string; command: string }) => { test: { coverage: { thresholds?: unknown } } })({ mode: "test", command: "serve" });
      return resolved.test.coverage.thresholds;
    } finally { vi.unstubAllEnvs(); }
  };
  it("enforces the four global floors when no switch is set, and leaves CI shards unchecked as before", async () => {
    expect(await resolveThresholds({ AMC_COVERAGE_SHARD: undefined, AMC_COVERAGE_THRESHOLDS: undefined }))
      .toEqual({ lines: 65, functions: 75, branches: 59, statements: 64 });
    expect(await resolveThresholds({ AMC_COVERAGE_SHARD: "1", AMC_COVERAGE_THRESHOLDS: undefined })).toBeUndefined();
    expect(await resolveThresholds({ AMC_COVERAGE_SHARD: undefined, AMC_COVERAGE_THRESHOLDS: undefined }))
      .toEqual(readCoverageThresholds(thresholdsFile));
  });
  it("turns the global floors off when AMC_COVERAGE_THRESHOLDS=off, so a separate step can check them", async () => {
    expect(await resolveThresholds({ AMC_COVERAGE_SHARD: undefined, AMC_COVERAGE_THRESHOLDS: "off" })).toBeUndefined();
  });
  it("refuses an AMC_COVERAGE_THRESHOLDS value other than off", async () => {
    await expect(resolveThresholds({ AMC_COVERAGE_SHARD: undefined, AMC_COVERAGE_THRESHOLDS: "no" })).rejects.toThrow(/AMC_COVERAGE_THRESHOLDS/);
  });
});

describe("coverage totals check", () => {
  const floors = { lines: 65, functions: 75, branches: 59, statements: 64 };
  const total = (percent: Record<string, number>) => Object.fromEntries(Object.entries(percent)
    .map(([metric, covered]) => [metric, { total: 100, covered }]));
  it("fails below one floor and names that metric", () => {
    expect(checkCoverageTotals({ total: total({ ...floors, branches: 58 }) }, floors))
      .toEqual([{ metric: "branches", actual: 58, minimum: 59 }]);
    expect(checkCoverageTotals({ total: total({ ...floors, lines: 0 }) }, floors))
      .toEqual([{ metric: "lines", actual: 0, minimum: 65 }]);
  });
  it("passes a summary exactly at the floors", () => {
    expect(checkCoverageTotals({ total: total(floors) }, floors)).toEqual([]);
  });
  it("refuses a summary without totals", () => {
    expect(() => checkCoverageTotals({}, floors)).toThrow(/Invalid coverage counts: total:lines/);
  });
  it("reads the committed thresholds file and refuses a missing file or a number outside 0 to 100", () => {
    expect(readCoverageThresholds(thresholdsFile)).toEqual(floors);
    const dir = mkdtempSync(join(tmpdir(), "amc-coverage-thresholds-"));
    try {
      expect(() => readCoverageThresholds(join(dir, "absent.json"))).toThrow(/Coverage thresholds file is missing: .*absent\.json/);
      writeFileSync(join(dir, "bad.json"), JSON.stringify({ ...floors, lines: 101 }));
      expect(() => readCoverageThresholds(join(dir, "bad.json"))).toThrow(/Invalid coverage threshold: lines/);
      writeFileSync(join(dir, "text.json"), JSON.stringify({ ...floors, branches: "59" }));
      expect(() => readCoverageThresholds(join(dir, "text.json"))).toThrow(/Invalid coverage threshold: branches/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it.each([[[]], [["--totals"]]])("names a missing summary in one sentence with no stack trace (%j)", (mode: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "amc-coverage-missing-"));
    try {
      const missing = join(dir, "coverage-summary.json");
      const run = spawnSync(process.execPath, ["scripts/per-file-coverage.mjs", ...mode, missing], { encoding: "utf8" });
      expect(run.status).toBe(1);
      expect(run.stderr.trim()).toBe(`No coverage summary at ${missing}; the coverage run wrote no report.`);
      expect(run.stdout).toBe("");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("exits 1 and names the metric below its floor, and exits 0 at the floors, when run as a command", () => {
    const dir = mkdtempSync(join(tmpdir(), "amc-coverage-totals-"));
    try {
      const below = join(dir, "below.json");
      writeFileSync(below, JSON.stringify({ total: total({ ...floors, lines: 64 }) }));
      const failed = spawnSync(process.execPath, ["scripts/per-file-coverage.mjs", "--totals", below], { encoding: "utf8" });
      expect(failed.status).toBe(1);
      expect(JSON.parse(failed.stdout)).toMatchObject({ status: "failed", mode: "totals", failures: [{ metric: "lines", actual: 64, minimum: 65 }] });
      const at = join(dir, "at.json");
      writeFileSync(at, JSON.stringify({ total: total(floors) }));
      const passed = spawnSync(process.execPath, ["scripts/per-file-coverage.mjs", "--totals", at], { encoding: "utf8" });
      expect(passed.status).toBe(0);
      expect(JSON.parse(passed.stdout)).toMatchObject({ status: "passed", mode: "totals", failures: [] });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("runs the totals mode from the npm script that CI calls", () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"));
    expect(pkg.scripts["check:coverage-totals"]).toBe("node scripts/per-file-coverage.mjs --totals");
  });
  it("refuses an unknown option instead of reading it as the summary path", () => {
    const run = spawnSync(process.execPath, ["scripts/per-file-coverage.mjs", "--total"], { encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stderr.trim()).toBe("Unknown option --total; the only option is --totals.");
    expect(run.stdout).toBe("");
  });
  it("refuses a second summary path instead of ignoring it", () => {
    const run = spawnSync(process.execPath, ["scripts/per-file-coverage.mjs", "--totals", "first.json", "second.json"], { encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stderr.trim()).toBe("Too many arguments: second.json; give at most one coverage summary path.");
    expect(run.stdout).toBe("");
  });
});
