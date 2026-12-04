import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { checkHarnessComparison, runHarnessComparison } from "../../src/benchmarks/harnessComparison.js";

const root = mkdtempSync(join(tmpdir(), "amc-support-trace-test-"));
const directory = join(root, "fixture");
const manifestPath = join(root, "manifest.json");

beforeAll(() => {
  cpSync(resolve("examples/harness-comparison/support-trace"), directory, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", directory, "-c", "core.hooksPath=/dev/null",
    "-c", "commit.gpgSign=false", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args]);
  git("init", "--quiet");
  git("config", "core.autocrlf", "true");
  git("add", ".");
  git("commit", "--quiet", "-m", "Freeze the test fixture");
  // Exercise a real checkout with CRLF conversion enabled before testing the byte pins.
  for (const name of ["trace.json", "expected.json", "adapter.mjs", "oracle.mjs", "materialize.mjs"]) {
    rmSync(join(directory, name));
  }
  git("checkout", "--", ".");
  execFileSync(process.execPath, [join(directory, "materialize.mjs"), manifestPath]);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

it("reproduces the independent wrong-answer verdict for a successfully completed trace", async () => {
  expect(checkHarnessComparison({ manifestPath })).toMatchObject({ ready: true, problems: [] });
  const report = await runHarnessComparison({ manifestPath, outputDir: join(root, "result"), allowAdapterExecution: true });
  expect(report.trials).toHaveLength(1);
  const [trial] = report.trials;
  expect(trial).toMatchObject({ status: "executed", verdict: "fail", observedOutcome: "fail", process: { exitCode: 0 } });
  const checks = trial!.oracle!.checks;
  expect(checks.map(check => [check.id, check.passed])).toEqual([
    ["adapter-exit", true], ["source-bytes", true], ["fixture-identity", true], ["span-parentage", true],
    ["delivery-order", true], ["tool-attempts", true], ["model-usage", true], ["private-field-omitted", true],
    ["recorded-answer", false]
  ]);
  for (const artifact of [...report.artifacts, ...trial!.artifacts]) {
    expect(readFileSync(join(root, "result", artifact.path), "utf8")).not.toContain("FAKE_SUPPORT_TRACE_SENTINEL_V1");
  }
}, 30000);

it.each(["trace.json", "expected.json"])("refuses changes to frozen %s even after preparation", (name) => {
  const path = join(directory, name);
  const original = readFileSync(path);
  try {
    appendFileSync(path, "\n");
    const nextManifest = join(root, name + ".manifest.json");
    execFileSync(process.execPath, [join(directory, "materialize.mjs"), nextManifest]);
    const result = checkHarnessComparison({ manifestPath: nextManifest });
    expect(result.ready).toBe(false);
    expect(result.problems).toContain("Pinned artifact digest did not match.");
  } finally {
    writeFileSync(path, original);
  }
}, 30000);
