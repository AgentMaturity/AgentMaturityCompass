#!/usr/bin/env node
// Prints the tests that scripts/lib/near-timeout-reporter.ts listed, and adds them to the GitHub job summary.
// Report only: it always exits 0, so a slow but passing test does not fail a build.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isEntrypoint } from "./lib/entrypoint.mjs";

const seconds = ms => `${(ms / 1000).toFixed(1)} s`;
const cell = text => String(text).replaceAll("|", "\\|").replace(/\r?\n/g, " ");

function main(args) {
  // Must equal NEAR_TIMEOUT_REPORT in scripts/lib/near-timeout-reporter.ts; tests/nearTimeoutReport.test.ts checks it.
  const path = resolve(process.cwd(), args[0] ?? "tmp/ci-coverage/near-timeout.json");
  if (!existsSync(path)) {
    console.log(`No near-timeout report at ${path}; the test run wrote none.`);
    return;
  }
  const { margin, tests } = JSON.parse(readFileSync(path, "utf8"));
  const percent = Math.round(margin * 100);
  const heading = tests.length
    ? `${tests.length} test${tests.length === 1 ? "" : "s"} took at least ${percent} percent of ${tests.length === 1 ? "its" : "their"} time limit:`
    : `No test took ${percent} percent or more of its time limit.`;
  console.log(heading);
  for (const test of tests) console.log(`  ${test.file} > ${test.name}: ${seconds(test.durationMs)} of ${seconds(test.timeoutMs)}`);
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  const rows = tests.map(test => `| ${cell(test.file)} | ${cell(test.name)} | ${seconds(test.durationMs)} | ${seconds(test.timeoutMs)} |`);
  const table = tests.length ? ["", "| File | Test | Duration | Limit |", "| --- | --- | --- | --- |", ...rows] : [];
  try {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, [`### Tests near their time limit`, "", heading, ...table, ""].join("\n"));
  } catch (error) {
    console.log(`The job summary could not be written: ${error instanceof Error ? error.message : String(error)}`);
  }
}

if (isEntrypoint(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.log(`The near-timeout report could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
}
