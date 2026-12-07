import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

/**
 * Validate a Vitest JSON report under the strict zero-skip contract:
 * every test must pass, with zero failed, pending, todo, or errored suites.
 */
export function validateZeroSkipVitestReport(reportPath) {
  const produced = existsSync(reportPath);
  let valid = false;
  let sha256 = null;
  let counts = null;
  if (produced) {
    const bytes = readFileSync(reportPath);
    sha256 = createHash("sha256").update(bytes).digest("hex");
    try {
      const report = JSON.parse(bytes.toString("utf8"));
      const count = (value) => (Number.isFinite(value) ? value : null);
      counts = {
        total: count(report?.numTotalTests),
        passed: count(report?.numPassedTests),
        failed: count(report?.numFailedTests),
        pending: count(report?.numPendingTests),
        todo: count(report?.numTodoTests),
        failedSuites: count(report?.numFailedTestSuites),
        pendingSuites: count(report?.numPendingTestSuites),
        files: Array.isArray(report?.testResults) ? report.testResults.length : null
      };
      valid = report?.success === true
        && isValidZeroSkipCounts(counts)
        && report.testResults.every((file) => file?.status === "passed" && file.message === "");
    } catch { /* Malformed reports cannot qualify successful execution. */ }
  }
  return { path: reportPath, produced, valid, sha256, counts, temporary: false, retained: true };
}

export function isValidZeroSkipCounts(counts) {
  return Boolean(counts)
    && Object.values(counts).every((value) => Number.isInteger(value) && value >= 0)
    && counts.passed > 0
    && counts.total === counts.passed
    && counts.failed === 0
    && counts.pending === 0
    && counts.todo === 0
    && counts.failedSuites === 0
    && counts.pendingSuites === 0
    && counts.files > 0;
}

export function isValidZeroSkipArtifact(artifact) {
  return Boolean(artifact)
    && artifact.produced === true
    && artifact.valid === true
    && typeof artifact.sha256 === "string"
    && /^[a-f0-9]{64}$/.test(artifact.sha256)
    && isValidZeroSkipCounts(artifact.counts);
}
