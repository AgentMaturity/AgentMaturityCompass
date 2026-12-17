import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { trackedPathProblems, validateQualificationDir, windowsPathProblem } from "../scripts/check-qualification-receipts.mjs";

const folder = "2026-10-05-P0-01";
let root: string;

function write(relative: string, body: string | Buffer): void {
  const path = join(root, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
}

function receipt(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    key: "P0-01",
    date: "2026-10-05",
    commit: "786d8abb2a12b82d0986c3a286864d7966d21166",
    branch: "rtd/p0-01-contract-receipts-freeze",
    node: "v25.5.0",
    pnpm: "10.33.0",
    os: "darwin",
    arch: "arm64",
    commands: [{ cmd: "npm run check:freeze", exit: 0, durationMs: 1200 }],
    tests: { total: 10, passed: 9, failed: 0, skipped: 1 },
    artifacts: [],
    notes: "",
    ...overrides
  };
}

function writeReceipt(body: unknown, name = folder): void {
  write(`${name}/receipt.json`, JSON.stringify(body, null, 2));
  write(`${name}/README.md`, "# Receipt\n\nWhat ran and why.\n");
}

function errorsFor(): string {
  const result = validateQualificationDir(root);
  expect(result.ok).toBe(false);
  return result.errors.join("\n");
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-qualification-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("P0-01 qualification receipts", () => {
  test("a valid receipt passes", () => {
    const log = "summarised log\n";
    write(`${folder}/run.log`, log);
    writeReceipt(receipt({ artifacts: [{ path: "run.log", sha256: createHash("sha256").update(log).digest("hex") }] }));
    const result = validateQualificationDir(root);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.receipts).toHaveLength(1);
  });

  test("an empty root passes", () => {
    expect(validateQualificationDir(root)).toEqual({ ok: true, receipts: [], errors: [] });
  });

  test("the P2-06 harness definition folder is not a receipt, but its files still face the secret and size rules", () => {
    write("reference-deployment/matrix.json", "{}\n");
    expect(validateQualificationDir(root)).toEqual({ ok: true, receipts: [], errors: [] });
    write("reference-deployment/checks/leak.pem", "x");
    expect(errorsFor()).toContain("leak.pem");
    rmSync(join(root, "reference-deployment"), { recursive: true });
    write("other-definitions/matrix.json", "{}\n");
    expect(errorsFor()).toContain("folder name must be <YYYY-MM-DD>-<KEY>");
  });

  test("the WP29 campaign plan folder is a definition, not a receipt", () => {
    write("wp29-campaign/native-conformance.v1.json", "{}\n");
    expect(validateQualificationDir(root)).toEqual({ ok: true, receipts: [], errors: [] });
  });

  test("a missing README fails", () => {
    write(`${folder}/receipt.json`, JSON.stringify(receipt()));
    expect(errorsFor()).toContain("README.md");
  });

  test("a folder key that differs from the receipt key fails", () => {
    writeReceipt(receipt({ key: "P0-02" }));
    expect(errorsFor()).toMatch(/key/);
  });

  test("a second receipt for the same key and day may add a lowercase variant to the folder key", () => {
    writeReceipt(receipt(), `${folder}-node-runtime`);
    expect(validateQualificationDir(root).errors).toEqual([]);
    rmSync(join(root, `${folder}-node-runtime`), { recursive: true });
    // An uppercase suffix reads as another key, and a different key is still a mismatch.
    writeReceipt(receipt(), `${folder}-NODE`);
    expect(errorsFor()).toMatch(/folder key P0-01-NODE differs/);
  });

  test("the OpenTelemetry SDK fixture only contains the two inputs to the local run", () => {
    write("otel-agent-sdks/record.py", "# synthetic fixture\n");
    expect(errorsFor()).toContain("missing requirements.txt");
    write("otel-agent-sdks/requirements.txt", "# dependencies\n");
    expect(validateQualificationDir(root)).toEqual({ ok: true, receipts: [], errors: [] });
    write("otel-agent-sdks/receipt.json", "{}");
    expect(errorsFor()).toContain("unexpected fixture file receipt.json");
  });

  test("a dated register receipt needs tests and covers every source file, including earlier editions", () => {
    const name = "2026-12-15-register";
    const hash = (path: string) => ({ path, sha256: createHash("sha256").update("source\n").digest("hex") });
    const record = { key: "register", date: "2026-12-15", artifacts: [hash("sources.md")] };
    write(`${name}/sources.md`, "source\n");
    write(`${name}/history/prior.json`, "source\n");
    writeReceipt(receipt(record), name);
    expect(errorsFor()).toContain("history/prior.json has no recorded hash");
    record.artifacts.push(hash("history/prior.json"));
    writeReceipt(receipt({ ...record, tests: null }), name);
    expect(errorsFor()).toContain("register needs a command and test results");
    writeReceipt(receipt(record), name);
    expect(validateQualificationDir(root).errors).toEqual([]);
    write(`${name}/sources.md`, "changed\n");
    expect(errorsFor()).toContain("sources.md sha256");
  });

  test("a dated register still requires a receipt, source material and an exact key", () => {
    const name = "2026-12-15-register";
    const date = "2026-12-15";
    write(`${name}/README.md`, "Source review\n");
    expect(errorsFor()).toContain("receipt.json is missing");
    writeReceipt(receipt({ key: "register", date }), name);
    expect(errorsFor()).toContain("register needs at least one source file");
    writeReceipt(receipt({ key: "registers", date }), name);
    expect(errorsFor()).toContain("receipt.json/key");
  });

  test("a gap work package (WP32) is a receipt key; a malformed one is not", () => {
    writeReceipt(receipt({ key: "WP32", date: "2026-10-30" }), "2026-10-30-WP32");
    writeReceipt(receipt({ key: "WP3", date: "2026-10-30" }), "2026-10-30-WP3");
    expect(validateQualificationDir(root).errors).toEqual([expect.stringMatching(/^2026-10-30-WP3: receipt.json\/key must match pattern/)]);
  });

  test("an upgrade from a published release (UPGRADE-1.1.1) is a receipt key; a partial version is not", () => {
    writeReceipt(receipt({ key: "UPGRADE-1.1.1", date: "2026-11-01" }), "2026-11-01-UPGRADE-1.1.1");
    writeReceipt(receipt({ key: "UPGRADE-1.1", date: "2026-11-01" }), "2026-11-01-UPGRADE-1.1");
    expect(validateQualificationDir(root).errors).toEqual([expect.stringMatching(/^2026-11-01-UPGRADE-1\.1: receipt.json\/key must match pattern/)]);
  });

  test("a folder date that differs from the receipt date fails", () => {
    writeReceipt(receipt({ date: "2026-10-06" }));
    expect(errorsFor()).toMatch(/date/);
  });

  test("a short commit fails", () => {
    writeReceipt(receipt({ commit: "8f57ce63" }));
    expect(errorsFor()).toMatch(/commit/);
  });

  test("an unknown property fails", () => {
    writeReceipt(receipt({ verdict: "certified" }));
    expect(errorsFor()).toMatch(/verdict/);
  });

  test("test totals that do not add up fail", () => {
    writeReceipt(receipt({ tests: { total: 10, passed: 8, failed: 1, skipped: 0 } }));
    expect(errorsFor()).toMatch(/total/);
  });

  test("a non-zero exit with empty notes fails", () => {
    writeReceipt(receipt({ commands: [{ cmd: "npm test", exit: 1, durationMs: 5 }], notes: " " }));
    expect(errorsFor()).toMatch(/notes/);
  });

  test("a file over 1,048,576 bytes fails", () => {
    writeReceipt(receipt());
    write(`${folder}/big.log`, Buffer.alloc(1_048_577, "a"));
    expect(errorsFor()).toContain("1048576");
  });

  test("an artifact whose hash does not match fails", () => {
    write(`${folder}/run.log`, "actual\n");
    writeReceipt(receipt({ artifacts: [{ path: "run.log", sha256: "0".repeat(64) }] }));
    expect(errorsFor()).toMatch(/sha256/);
  });

  test("a file containing a private key fails", () => {
    writeReceipt(receipt());
    // Split so secret scanners do not flag this test source.
    write(`${folder}/notes.txt`, "-----BEGIN " + "PRIVATE KEY-----\nMIIE\n");
    expect(errorsFor()).toMatch(/private key/i);
  });

  test("an impossible date fails even when the folder agrees", () => {
    writeReceipt(receipt({ date: "2026-02-30" }), "2026-02-30-P0-01");
    expect(errorsFor()).toContain("2026-02-30 is not a real date");
  });

  test("a dangling symlink is reported, not thrown", () => {
    writeReceipt(receipt());
    symlinkSync(join(root, "missing-target"), join(root, folder, "dangling"));
    expect(errorsFor()).toContain(`${folder}/dangling: symlinks are not allowed`);
  });

  test("a symlinked artifact cannot escape the folder", () => {
    const outside = mkdtempSync(join(tmpdir(), "amc-qualification-outside-"));
    try {
      writeFileSync(join(outside, "secret.txt"), "outside\n");
      mkdirSync(join(root, folder), { recursive: true });
      symlinkSync(join(outside, "secret.txt"), join(root, folder, "a.txt"));
      writeReceipt(receipt({ artifacts: [{ path: "a.txt", sha256: createHash("sha256").update("outside\n").digest("hex") }] }));
      expect(errorsFor()).toContain("artifact a.txt must be a regular file");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("an artifact path that names a directory is reported, not thrown", () => {
    mkdirSync(join(root, folder, "logs"), { recursive: true });
    write(`${folder}/logs/run.log`, "x\n");
    writeReceipt(receipt({ artifacts: [{ path: "logs", sha256: "0".repeat(64) }] }));
    expect(errorsFor()).toContain("artifact logs must be a regular file");
  });

  test("a backslash or drive-letter artifact path fails on every platform", () => {
    writeReceipt(receipt({ artifacts: [
      { path: "..\\..\\package.json", sha256: "0".repeat(64) },
      { path: "C:/repo/package.json", sha256: "0".repeat(64) }
    ] }));
    const errors = errorsFor();
    expect(errors).toContain("artifact ..\\..\\package.json must be inside the folder");
    expect(errors).toContain("artifact C:/repo/package.json must be inside the folder");
  });

  test("key and credential file names fail", () => {
    writeReceipt(receipt());
    write(`${folder}/.env.local`, "X=1\n");
    expect(errorsFor()).toContain(".env.local");
  });

  test("a receipt file named after an npm script (check:gates.log) fails: Windows cannot check it out", () => {
    writeReceipt(receipt());
    write(`${folder}/check:gates.log`, "ok\n");
    expect(errorsFor()).toContain("has a character Windows refuses");
  });
});

describe("Windows-portable tracked paths", () => {
  test("names Windows refuses are reported; ordinary names pass", () => {
    for (const bad of ["q/check:api-ref.log", "a/b?.txt", "dir./x", "x/trailing ", "docs/CON", "docs/aux.md", "lpt1.txt", "a\\b"]) {
      expect(windowsPathProblem(bad), bad).not.toBeNull();
    }
    for (const good of ["qualification/2026-10-29-P2-41/check-gates.txt", ".github/workflows/ci.yml", "console.md", "docs/con-ops.md"]) {
      expect(windowsPathProblem(good), good).toBeNull();
    }
  });

  test("every path tracked in this repository can be checked out on Windows", () => {
    expect(trackedPathProblems(process.cwd())).toEqual([]);
  });
});
