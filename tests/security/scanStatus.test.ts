import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const script = fileURLToPath(new URL("../../scripts/scan-repository.sh", import.meta.url));
describe.skipIf(process.platform === "win32")("repository security check status", () => {
  test.each([
    ["clean", 0, 0], ["match", 10, 10], ["invalid", 0, 1], ["match", 1, 1], ["match", 0, 1], ["clean", 10, 1]
  ] as const)("report %s with scanner exit %d yields %d without logging its payload", (report, code, expected) => {
    const cwd = mkdtempSync(join(tmpdir(), "amc-scan-gate-"));
    const scanner = join(cwd, "scanner");
    execFileSync("git", ["init", "-q"], { cwd });
    writeFileSync(scanner, `#!/bin/bash
if [[ "$1" = version ]]; then echo '8.30.1'; exit 0; fi
case "$REPORT" in
  clean) echo '[]' ;;
  match) echo '[{"File":"example.md","RuleID":"example","Secret":"private test value"}]' ;;
  *) echo 'private test value' ;;
esac
echo 'private test value' >&2
exit "$SCANNER_STATUS"
`, { mode: 0o700 });
    const result = spawnSync("bash", [script, scanner], { cwd, encoding: "utf8",
      env: { PATH: process.env.PATH, REPORT: report, SCANNER_STATUS: String(code), CI: "1", TMPDIR: cwd } });
    expect(result.stdout + result.stderr).not.toContain("private test value");
    expect(result.status).toBe(expected);
  });
});
