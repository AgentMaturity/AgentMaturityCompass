import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import type { Reporter, TestModule, Vitest } from "vitest/node";

/** A test that uses this share of its time limit is listed, so a slow test is named before it starts timing out. */
export const NEAR_TIMEOUT_MARGIN = 0.8;
export const NEAR_TIMEOUT_REPORT = "tmp/ci-coverage/near-timeout.json";

type TimedTest = { file: string; name: string; duration: number | undefined; timeout: number | undefined };
type NearTimeoutTest = { file: string; name: string; durationMs: number; timeoutMs: number };

/** Tests whose duration is at or above the margin of their own limit, or of the configured limit when they set none. */
export function nearTimeoutTests(tests: Iterable<TimedTest>, configuredTimeout: number): NearTimeoutTest[] {
  const listed: NearTimeoutTest[] = [];
  for (const { file, name, duration, timeout } of tests) {
    const limit = timeout ?? configuredTimeout;
    if (duration === undefined || !Number.isFinite(limit) || limit <= 0) continue;
    if (duration >= NEAR_TIMEOUT_MARGIN * limit) listed.push({ file, name, durationMs: duration, timeoutMs: limit });
  }
  return listed.sort((a, b) => b.durationMs / b.timeoutMs - a.durationMs / a.timeoutMs);
}

/** Writes the near-timeout list at the end of a run; it reports and never fails the run. */
export default class NearTimeoutReporter implements Reporter {
  private vitest?: Vitest;

  onInit(vitest: Vitest): void {
    this.vitest = vitest;
  }

  onTestRunEnd(testModules: ReadonlyArray<TestModule>): void {
    // Vitest fails the run when a reporter throws, so any error here is logged and the run keeps its own result.
    try {
      const { root, testTimeout } = this.vitest!.config;
      const tests = testModules.flatMap(module => [...module.children.allTests()].map(test => ({
        file: relative(root, module.moduleId).replaceAll("\\", "/"),
        name: test.fullName,
        duration: test.diagnostic()?.duration,
        timeout: test.options.timeout,
      })));
      const out = resolve(root, NEAR_TIMEOUT_REPORT);
      const report = { margin: NEAR_TIMEOUT_MARGIN, configuredTimeoutMs: testTimeout, tests: nearTimeoutTests(tests, testTimeout) };
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
    } catch (error) {
      console.warn(`The near-timeout report could not be written: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
