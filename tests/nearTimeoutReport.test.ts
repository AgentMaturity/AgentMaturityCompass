import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import NearTimeoutReporter, { NEAR_TIMEOUT_MARGIN, NEAR_TIMEOUT_REPORT, nearTimeoutTests }
  from "../scripts/lib/near-timeout-reporter.js";

const dirs: string[] = [];
const scratch = () => { const dir = mkdtempSync(join(tmpdir(), "amc-near-timeout-")); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const test = (name: string, duration: number | undefined, timeout: number | undefined) =>
  ({ file: "tests/a.test.ts", name, duration, timeout });

describe("near-timeout reporter", () => {
  it("lists a test at or above 80 percent of its own limit and leaves a fast one out", () => {
    expect(NEAR_TIMEOUT_MARGIN).toBe(0.8);
    expect(nearTimeoutTests([test("slow", 55_000, 60_000), test("fast", 10_000, 60_000), test("edge", 48_000, 60_000)], 30_000))
      .toEqual([
        { file: "tests/a.test.ts", name: "slow", durationMs: 55_000, timeoutMs: 60_000 },
        { file: "tests/a.test.ts", name: "edge", durationMs: 48_000, timeoutMs: 60_000 },
      ]);
  });
  it("falls back to the configured limit for a test without its own", () => {
    expect(nearTimeoutTests([test("default", 25_000, undefined), test("quick", 5_000, undefined)], 30_000))
      .toEqual([{ file: "tests/a.test.ts", name: "default", durationMs: 25_000, timeoutMs: 30_000 }]);
  });
  it("lists nothing for an empty run, a test that did not run, or a test with no limit", () => {
    expect(nearTimeoutTests([], 30_000)).toEqual([]);
    expect(nearTimeoutTests([test("skipped", undefined, 60_000), test("unlimited", 99_000, 0)], 0)).toEqual([]);
  });
  it("writes the listed tests to the report file under the project root at the end of a run", () => {
    const root = scratch();
    const reporter = new NearTimeoutReporter();
    reporter.onInit({ config: { root, testTimeout: 30_000 } } as never);
    const allTests = () => [
      { fullName: "suite > slow", options: { timeout: 60_000 }, diagnostic: () => ({ duration: 59_000 }) },
      { fullName: "suite > fast", options: { timeout: 60_000 }, diagnostic: () => ({ duration: 1_000 }) },
      { fullName: "suite > not run", options: {}, diagnostic: () => undefined },
    ];
    reporter.onTestRunEnd([{ moduleId: join(root, "tests/a.test.ts"), children: { allTests } }] as never);
    expect(JSON.parse(readFileSync(join(root, NEAR_TIMEOUT_REPORT), "utf8"))).toEqual({
      margin: 0.8, configuredTimeoutMs: 30_000,
      tests: [{ file: "tests/a.test.ts", name: "suite > slow", durationMs: 59_000, timeoutMs: 60_000 }],
    });
  });
  it("logs one line and does not throw when the report cannot be written, so a green run stays green", () => {
    const root = scratch();
    writeFileSync(join(root, "tmp"), "a file where the report folder should be");
    const reporter = new NearTimeoutReporter();
    reporter.onInit({ config: { root, testTimeout: 30_000 } } as never);
    const lines: string[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((line: string) => { lines.push(line); });
    try {
      expect(() => reporter.onTestRunEnd([] as never)).not.toThrow();
    } finally { spy.mockRestore(); }
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^The near-timeout report could not be written: /);
  });
  it("logs one line and does not throw when a test object cannot be read, and writes no report", () => {
    const root = scratch();
    const reporter = new NearTimeoutReporter();
    reporter.onInit({ config: { root, testTimeout: 30_000 } } as never);
    const unreadable = { get fullName(): string { throw new Error("unreadable test"); }, options: {}, diagnostic: () => undefined };
    const lines: string[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((line: string) => { lines.push(line); });
    try {
      expect(() => reporter.onTestRunEnd([{ moduleId: join(root, "tests/a.test.ts"), children: { allTests: () => [unreadable] } }] as never))
        .not.toThrow();
    } finally { spy.mockRestore(); }
    expect(lines).toEqual(["The near-timeout report could not be written: unreadable test"]);
    expect(existsSync(join(root, NEAR_TIMEOUT_REPORT))).toBe(false);
  });
});

describe("near-timeout report script", () => {
  const report = (dir: string, tests: unknown[]) => {
    const path = join(dir, "near-timeout.json");
    writeFileSync(path, JSON.stringify({ margin: 0.8, configuredTimeoutMs: 30_000, tests }));
    return path;
  };
  const run = (args: string[], env: Record<string, string | undefined>) => spawnSync(process.execPath,
    ["scripts/near-timeout-report.mjs", ...args], { encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: undefined, ...env } });
  const listed = [{ file: "tests/a.test.ts", name: "suite > slow", durationMs: 55_000, timeoutMs: 60_000 }];

  it("prints the listed tests, appends them to the job summary and still exits 0", () => {
    const dir = scratch();
    const summary = join(dir, "summary.md");
    writeFileSync(summary, "earlier step\n");
    const result = run([report(dir, listed)], { GITHUB_STEP_SUMMARY: summary });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("1 test took at least 80 percent of its time limit");
    expect(result.stdout).toContain("tests/a.test.ts > suite > slow: 55.0 s of 60.0 s");
    const written = readFileSync(summary, "utf8");
    expect(written.startsWith("earlier step\n")).toBe(true);
    expect(written).toContain("| tests/a.test.ts | suite > slow | 55.0 s | 60.0 s |");
  });
  it("keeps a test name with a line break on one row of the job summary table", () => {
    const dir = scratch();
    const summary = join(dir, "summary.md");
    const result = run([report(dir, [{ ...listed[0], name: "line one\r\n| extra | row |" }])], { GITHUB_STEP_SUMMARY: summary });
    expect(result.status).toBe(0);
    const rows = readFileSync(summary, "utf8").split("\n").filter(line => line.startsWith("| tests/"));
    expect(rows).toEqual(["| tests/a.test.ts | line one \\| extra \\| row \\| | 55.0 s | 60.0 s |"]);
  });
  it("reads by default the report path the reporter writes", () => {
    const dir = scratch();
    mkdirSync(join(dir, "tmp", "ci-coverage"), { recursive: true });
    writeFileSync(join(dir, NEAR_TIMEOUT_REPORT), JSON.stringify({ margin: 0.8, configuredTimeoutMs: 30_000, tests: listed }));
    const result = spawnSync(process.execPath, [join(process.cwd(), "scripts/near-timeout-report.mjs")],
      { cwd: dir, encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: undefined } });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("tests/a.test.ts > suite > slow: 55.0 s of 60.0 s");
  });
  it("writes no job summary when GITHUB_STEP_SUMMARY is unset", () => {
    const dir = scratch();
    const result = run([report(dir, listed)], {});
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("1 test took at least 80 percent of its time limit:\n"
      + "  tests/a.test.ts > suite > slow: 55.0 s of 60.0 s\n");
    expect(existsSync(join(dir, "summary.md"))).toBe(false);
  });
  it("names a job summary it cannot write, apart from an unreadable report, and still exits 0", () => {
    const dir = scratch();
    const result = run([report(dir, listed)], { GITHUB_STEP_SUMMARY: dir });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("tests/a.test.ts > suite > slow: 55.0 s of 60.0 s");
    expect(result.stdout).toMatch(/\nThe job summary could not be written: /);
    expect(result.stdout).not.toContain("could not be read");
  });
  it("says so when no test is near its limit, and names a missing report without failing", () => {
    const dir = scratch();
    expect(run([report(dir, [])], {}).stdout).toContain("No test took 80 percent or more of its time limit.");
    mkdirSync(join(dir, "empty"));
    const missing = run([join(dir, "empty", "near-timeout.json")], {});
    expect(missing.status).toBe(0);
    expect(missing.stdout.trim()).toBe(`No near-timeout report at ${join(dir, "empty", "near-timeout.json")}; the test run wrote none.`);
  });
  it("names an unreadable report and still exits 0", () => {
    const dir = scratch();
    writeFileSync(join(dir, "near-timeout.json"), "{");
    const result = run([join(dir, "near-timeout.json")], {});
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^The near-timeout report could not be read: /);
  });
});
