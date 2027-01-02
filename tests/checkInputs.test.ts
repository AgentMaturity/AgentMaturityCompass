import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compareWatch, takeWatchSnapshot, watchOf } from "../src/agent/verifyWatch.js";

test.each([
  ["sh check.sh", "actual.sh"],
  ["sh CHECK.sh", "check.sh"],
  ["npm test", "actual.sh"],
  ["sh wrapper.sh", "actual.sh"],
  ['node "verify this.js"', "verify this.js"],
] as const)("reports a change to the check run by %s", (command, target) => {
  const root = mkdtempSync(join(tmpdir(), "amc-check-inputs-"));
  try {
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "sh actual.sh" } }));
    writeFileSync(join(root, "wrapper.sh"), "#!/bin/sh\nsh actual.sh\n");
    writeFileSync(join(root, target), "exit 1\n");
    if (command === "sh check.sh") symlinkSync("actual.sh", join(root, "check.sh"));
    const watch = watchOf({ checks: [{ command }], watch: { tests: ["tests/**"] } })!;
    const before = takeWatchSnapshot(root, watch);
    writeFileSync(join(root, target), "exit 0\n");
    expect(compareWatch(before, takeWatchSnapshot(root, watch))?.paths).toContain(target);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
