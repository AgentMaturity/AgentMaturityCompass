#!/usr/bin/env node
// Run from the checkout with an already-built CLI and isolated SDK environments.
// A successful ordinary test run may omit optional SDKs. This command cannot.
import { spawnSync } from "node:child_process";
import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = path => JSON.parse(readFileSync(path, "utf8"));
const cases = read(join(root, "tests/fixtures/frameworkExamples.json"));
const groups = new Map([["base", "py"], ["stdlib", "claude"], ["claude", "claude"], ["hands", "hands"], ["crew", "crew"]]);
const title = ({ file, route }) => `installed SDK ${file} on ${route}`;
const programs = new Set(cases.map(c => c.file)).size;
if (cases.length !== 15 || programs !== 14 || new Set(cases.map(title)).size !== cases.length ||
    cases.some(c => !groups.has(c.setup))) throw Error("The framework coverage list is incomplete or contains duplicates.");
if (process.argv.length !== 3) throw Error("Pass the prepared directory described in examples/frameworks/README.md.");
const kit = resolve(process.argv[2]);
const packages = join(kit, "node/node_modules");
const python = env => join(kit, process.env.AMC_FRAMEWORK_SHIMS === "1" && env !== "py" ? env + "-shims" : env + "/bin", "python3");
const vitest = join(root, "node_modules/vitest/vitest.mjs");
for (const file of [vitest, join(root, "dist/cli.js"), join(packages, "@openai/agents/package.json"),
  join(packages, "langchain/package.json")]) accessSync(file, constants.R_OK);
for (const name of new Set(groups.values())) accessSync(python(name), constants.X_OK);
const records = mkdtempSync(join(tmpdir(), "amc-framework-reports-"));
console.log(`Private test reports in ${records}`);

function run(name, files, variables, expected) {
  const home = join(records, name);
  mkdirSync(home, { mode: 0o700 });
  const report = join(home, "result.json");
  const result = spawnSync(process.execPath, [vitest, "run", "--maxWorkers=1", "--reporter=json",
    "--outputFile=" + report, ...files], {
    cwd: root, stdio: "inherit", timeout: 900_000,
    env: {
      HOME: home, TMPDIR: tmpdir(), PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
      NO_COLOR: "1", PYTHONNOUSERSITE: "1", NO_PROXY: "localhost,127.0.0.1,::1",
      OPENAI_AGENTS_DISABLE_TRACING: "1", OPENAI_AGENTS_DISABLE_TRACING_EXPORT: "1", LITELLM_LOCAL_MODEL_COST_MAP: "True",
      HF_HUB_OFFLINE: "1", LANGSMITH_TRACING: "false", LANGCHAIN_TRACING_V2: "false", CREWAI_DISABLE_TELEMETRY: "true",
      OTEL_SDK_DISABLED: "true", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ...variables
    }
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`${name} failed. Inspect ${report} if available.`);
  const data = read(report);
  const completed = data.testResults.flatMap(suite => suite.assertionResults).filter(t => t.status === "passed");
  const actual = completed.map(t => t.title);
  if (!data.success || actual.length === 0 || expected.some(key => actual.filter(s => s === key).length !== 1))
    throw Error(`${name} omitted or repeated a required test. Inspect ${report}.`);
  console.log(`${name} passed ${expected.length} required checks.`);
}

run("instructions", ["tests/frameworkInstructions.test.ts"], {}, [
  "the examples use real launcher IDs, model-only profiles and programs present in this checkout"
]);
for (const [group, env] of groups) {
  const required = cases.filter(c => c.setup === group).map(title);
  if (!required.length) throw Error("Empty framework group");
  run(group, ["tests/integrationRecipes.test.ts", "-t", "^installed SDK "], {
    AMC_TEST_SDK_CLI: "1", AMC_TEST_SDK_PYTHON: python(env),
    ...(group === "base" ? { AMC_TEST_SDK_NODE_PACKAGES: packages } : { AMC_FRAMEWORK_VENDOR: group })
  }, required);
}
console.log(`Passed ${cases.length} cases across ${programs} programs using loopback responses. No live provider was qualified.`);
