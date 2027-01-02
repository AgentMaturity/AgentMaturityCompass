import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

test("the menu bar script of the Mac app reads and stops only what it may", () => {
  const { NODE_OPTIONS: _options, ...env } = process.env;
  expect(execFileSync(process.execPath, ["--test", "scripts/desktop/menu.test.mjs"], { encoding: "utf8", env })).toMatch(/fail 0\n/);
});

test.skipIf(process.platform !== "darwin")("the small decisions of the Mac app are right", () => {
  const dir = mkdtempSync(join(tmpdir(), "amc-decisions-"));
  try {
    const program = join(dir, "decisions");
    execFileSync("/usr/bin/clang", ["-fobjc-arc", "-mmacosx-version-min=13.3", "-framework", "Cocoa", "-o", program, "tests/fixtures/desktop/decisions.m"]);
    expect(execFileSync(program, { encoding: "utf8" })).toBe("Desktop decisions passed\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
