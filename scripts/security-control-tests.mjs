#!/usr/bin/env node
// Run the original public-interface tests once, then fail closed if a mapped case was skipped or disappeared.
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { startVitest } from "vitest/node";

const controls = JSON.parse(readFileSync(new URL("../tests/security/control-matrix.json", import.meta.url), "utf8"));
const specs = [...new Set(["security/requiredGates", ...Object.values(controls).flat().map(([file]) => file)])];
const specPath = file => `tests/${file}.test.ts`;
const ctx = await startVitest("test", specs.map(specPath), { watch: false, maxWorkers: 2, silent: true });
try {
  const results = new Map(ctx.state.getTestModules().map(module => [
    relative(process.cwd(), module.moduleId).replaceAll("\\", "/"), Array.from(module.children.allTests())
  ]));
  for (const file of specs) {
    if (!results.get(specPath(file))?.length) {
      console.error("Missing required suite", file);
      process.exitCode = 1;
    }
  }
  for (let i = 1; i <= 20; i++) {
    const id = "S" + i;
    const cases = controls[id];
    let passed = Boolean(cases?.length);
    for (const [file, title, scope] of cases ?? []) {
      const matches = results.get(specPath(file))?.filter(t => t.name.includes(title) && (!scope || t.fullName.includes(scope)));
      if (!matches?.length || !matches.every(t => t.result().state === "passed")) {
        console.error(id, "missing, skipped or failed case in", file, title);
        passed = false;
      }
    }
    if (!passed) process.exitCode = 1;
    console.log(id, passed ? "PASS" : "FAIL");
  }
} finally {
  await ctx.close();
}
