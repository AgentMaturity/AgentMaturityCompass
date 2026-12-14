import { chmodSync, linkSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { readAccountSecret } from "../src/auth/accountSecret.js";

test.skipIf(process.platform === "win32")("private account inputs verify the effective owner, mode, size and file type before use", () => {
  const dir = mkdtempSync(join(tmpdir(), "amc-secret-input-"));
  const path = join(dir, "secret");
  const link = join(dir, "link");
  writeFileSync(path, "  private value  \n", { mode: 0o600 });
  expect(readAccountSecret(path)).toBe("private value");
  const uid = process.geteuid!();
  const other = vi.spyOn(process, "geteuid").mockReturnValue(uid + 1);
  try { expect(() => readAccountSecret(path)).toThrow("0600"); }
  finally { other.mockRestore(); }
  symlinkSync(path, link);
  expect(() => readAccountSecret(link)).toThrow("0600");
  expect(() => readAccountSecret(dir)).toThrow("0600");
  for (const mode of [0o640, 0o604, 0o644, 0o400, 0o700]) {
    chmodSync(path, mode);
    expect(() => readAccountSecret(path)).toThrow("0600");
  }
  chmodSync(path, 0o600);
  writeFileSync(path, "x".repeat(4097));
  expect(() => readAccountSecret(path)).toThrow("4096");
  writeFileSync(path, "private value");
  linkSync(path, join(dir, "hardlink"));
  expect(() => readAccountSecret(path)).toThrow("0600");
});
