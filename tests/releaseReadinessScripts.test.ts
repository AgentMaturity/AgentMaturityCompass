import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const root = process.cwd();

function packageJson(): { scripts?: Record<string, string>; dependencies?: Record<string, string> } {
  return JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
  };
}

describe("release readiness scripts", () => {
  test("prepack uses the release gate instead of the localhost-heavy full test suite", () => {
    const scripts = packageJson().scripts ?? {};

    expect(scripts["qa:install-personas"]).toBe("node scripts/install-persona-qa.mjs");
    expect(scripts.prepack).toContain("release:gate");
    expect(scripts.prepack).toContain("release:prepack-check");
    expect(scripts.prepack).not.toContain("npm test");
  });

  test("release gate includes isolated install QA for at least ten personas", () => {
    const gate = readFileSync(join(root, "scripts", "release-gate.mjs"), "utf8");

    expect(gate).toContain("install-persona-qa");
    expect(gate).toContain("qa:install-personas");
    expect(gate).toContain("full-test-suite");
    expect(gate).toContain('vitestStep("full-test-suite", ["--coverage", "--coverage.reportOnFailure", "--exclude", "tests/performance/**"]');
    expect(gate).toContain("audit:runtime");
    expect(gate).toContain("const child = spawn(command, args");
    expect(gate).toContain("const timer = setTimeout(() =>");
    expect(gate).toContain('detached: process.platform !== "win32"');
    expect(gate).toContain('process.kill(-child.pid, "SIGKILL")');
    expect(gate.indexOf('add("build"')).toBeLessThan(gate.indexOf('add("full-test-suite"'));
    const suiteRegistration = gate.slice(gate.indexOf('add("full-test-suite"'), gate.indexOf('add("command-inventory"'));
    expect(suiteRegistration).toMatch(/add\("full-test-suite"[\s\S]*?quick \? \[\] : \["build"\]\);/);
    // Actual execution ordering and stale-build refusal are exercised by releaseGateExecution.test.ts.
  });

  test("install persona QA emits a readable automated contract report", () => {
    const script = readFileSync(join(root, "scripts", "install-persona-qa.mjs"), "utf8");

    expect(script).toContain("--report");
    expect(script).toContain("renderMarkdownReport");
    expect(script).toContain("Automated installation contract checks");
    expect(script).toContain("npm install --no-audit --fund=false --package-lock=false");
    expect(script).toContain('const spawnError = result.error instanceof Error');
    expect(script).toContain('stdout: install.status === "passed"');
    expect(script).not.toContain("symlinkSync");
  });

  test("packed CLI declares runtime dependencies it imports", () => {
    const pkg = packageJson();
    const dependencies = pkg.dependencies ?? {};

    expect(dependencies.semver).toBeTruthy();
    // The repo installs with pnpm (ADR-0001), so `npm audit` has no lockfile to
    // read. What must hold is that the audit covers production dependencies
    // only and fails at moderate severity — not which tool spells it.
    const audit = String(pkg.scripts?.["audit:runtime"] ?? "");
    expect(audit).toMatch(/^(npm|pnpm) audit\b/);
    expect(audit, "must exclude devDependencies").toMatch(/--prod\b|--omit=dev\b/);
    expect(audit, "must fail at moderate severity").toMatch(/--audit-level[= ]moderate/);
  });

  test("prepack release bundle check does not mutate the workspace install", () => {
    const script = readFileSync(join(root, "scripts", "prepack-release-check.mjs"), "utf8");

    expect(script).toContain("--skip-install-build");
  });
});

test("prepack snapshots expose only option presence and argument count", () => {
  const script = readFileSync(join(root, "scripts", "prepack-release-check.mjs"), "utf8");
  const snapshot = script.slice(script.indexOf("function debugSnapshot"), script.indexOf("function run("));
  expect(snapshot).toContain("argumentCount: process.argv.length");
  for (const field of ["NODE_OPTIONS", "npm_execpath", "npm_node_execpath"]) {
    expect(snapshot.split("env." + field)).toHaveLength(2);
    expect(snapshot).toContain("Boolean(env." + field + ")");
  }
});
