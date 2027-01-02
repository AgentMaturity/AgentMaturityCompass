#!/usr/bin/env node
// Run the original public-interface tests once, then fail closed if a mapped case was skipped or disappeared.
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { checkSecurityCases } from "./security-control-results.mjs";
import { startVitest } from "vitest/node";

const controls = JSON.parse(readFileSync(new URL("../tests/security/control-matrix.json", import.meta.url), "utf8"));
const specs = [...new Set(["security/requiredGates", "security/scanStatus", "security/controlResults", ...Object.values(controls).flat().map(([file]) => file)])];
const specPath = file => `tests/${file}.test.ts`;
const ctx = await startVitest("test", specs.map(specPath), { watch: false, maxWorkers: 2, silent: true });
try {
  const results = new Map(ctx.state.getTestModules().map(module => [
    relative(process.cwd(), module.moduleId).replaceAll("\\", "/").replace(/^tests\//, "").replace(/\.test\.ts$/, ""),
    Array.from(module.children.allTests(), t => ({ name: t.name, fullName: t.fullName, state: t.result().state }))
  ]));
  for (const file of specs) {
    if (!results.get(file)?.length) {
      console.error("Missing required suite", file);
      process.exitCode = 1;
    }
  }
  for (let i = 1; i <= 20; i++) {
    const id = "S" + i;
    const issues = checkSecurityCases(controls[id], results);
    for (const issue of issues) console.error(id, "missing, skipped or failed case", issue);
    const passed = issues.length === 0;
    if (!passed) process.exitCode = 1;
    console.log(id, passed ? "PASS" : "FAIL");
  }
} finally {
  await ctx.close();
}
