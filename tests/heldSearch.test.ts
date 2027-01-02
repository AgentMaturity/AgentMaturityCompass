import { chmodSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scanHeld, type HeldSearchJob } from "../src/tools/builtin/heldSearch.js";

/**
 * HP-36: a confined glob or grep walks inside the held attempt folder. In production this runs in the ToolHub pinned
 * child (src/toolhub/toolhubExecutors/pinnedRead.ts); here it runs in-process, so the working folder it leaves behind
 * (the pin does not restore it in the throwaway child) is restored after every test.
 */
const originalCwd = process.cwd();
const asRoot = process.getuid?.() === 0;
let workspace: string;
let attempt: string;

const grepDefaults = { includeIgnored: false, caseInsensitive: false, fixedStrings: false, multiline: false, context: 0, mode: "content",
  offset: 0, timeoutMs: 10_000, maxScannedBytes: 20_000_000, maxResults: 100, maxBytes: 100_000 };
const globDefaults = { includeIgnored: false, sortBy: "name", timeoutMs: 10_000, maxResults: 200 };

function write(relative: string, content: string | Buffer): void {
  const full = join(workspace, relative);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

function heldRoot(path = attempt): HeldSearchJob["root"] {
  const stat = lstatSync(path, { bigint: true });
  return { path, dev: String(stat.dev), ino: String(stat.ino) };
}

function job(kind: "grep" | "glob", args: Record<string, unknown>, root = heldRoot()): HeldSearchJob {
  return { kind, args: { ...(kind === "grep" ? grepDefaults : globDefaults), path: "attempt", ...args }, root, workspace };
}

beforeEach(() => {
  workspace = realpathSync.native(mkdtempSync(join(tmpdir(), "amc-held-search-")));
  attempt = join(workspace, "attempt");
  mkdirSync(attempt);
});

afterEach(() => {
  process.chdir(originalCwd);
  chmodSync(workspace, 0o700);
  rmSync(workspace, { recursive: true, force: true });
});

describe("scanHeld grep", () => {
  it("finds matches inside the held folder, shown workspace-relative, and nothing outside it", async () => {
    write("attempt/src/a.ts", "const NEEDLE = 1;\n");
    write("attempt/b.txt", "no match\n");
    write("outside.ts", "NEEDLE outside\n");
    const result = await scanHeld(job("grep", { pattern: "NEEDLE" }));
    expect(result).toEqual({ ok: true, output: "attempt/src/a.ts:1:const NEEDLE = 1;" });
  });

  it("leaves closed files out here too, and says how many", async () => {
    for (const name of ["a.ts", ".env", "private/b.ts"]) write(`attempt/${name}`, "NEEDLE\n");
    const result = await scanHeld(job("grep", { pattern: "NEEDLE", rules: [{ allow: ["./**"], deny: ["attempt/private/**"] }] }));
    expect(result.output).toBe("attempt/a.ts:1:NEEDLE\n[amc: 2 files were not searched. Files like these usually hold keys, or this chat may not read them.]");
  });

  it("applies ignore files above the attempt folder (read by path) and inside it (read through the pin)", async () => {
    write(".gitignore", "attempt/dropped-above.ts\n");
    write("attempt/.gitignore", "dropped-inside.ts\n");
    for (const name of ["kept.ts", "dropped-above.ts", "dropped-inside.ts"]) write(`attempt/${name}`, "NEEDLE\n");
    const result = await scanHeld(job("grep", { pattern: "NEEDLE", mode: "files" }));
    expect(result.output.split("\n")).toEqual(["attempt/kept.ts"]);
    const all = await scanHeld(job("grep", { pattern: "NEEDLE", mode: "files", includeIgnored: true }));
    expect(all.output.split("\n").sort()).toEqual(["attempt/dropped-above.ts", "attempt/dropped-inside.ts", "attempt/kept.ts"]);
  });

  it("refuses an oversized ignore file inside the folder instead of searching without its rules", async () => {
    write("attempt/.gitignore", `${"#".repeat(64_001)}\n`);
    write("attempt/a.ts", "NEEDLE\n");
    const result = await scanHeld(job("grep", { pattern: "NEEDLE" }));
    expect(result.ok).toBe(false);
    expect(result.output).toContain("[amc: search failed: ignore file attempt/.gitignore exceeded 64000 bytes");
    expect(result.output).toContain("results incomplete]");
  });

  it("reads only the bytes the scan budget allows and says the scan stopped", async () => {
    write("attempt/big.txt", `${"x".repeat(500)}\nNEEDLE\n`);
    const result = await scanHeld(job("grep", { pattern: "NEEDLE", maxScannedBytes: 100 }));
    expect(result.output).toBe("[amc: stopped at 100 bytes scanned; results incomplete]");
  });

  it("does not follow a link inside the held folder", async () => {
    const outside = realpathSync.native(mkdtempSync(join(tmpdir(), "amc-held-outside-")));
    try {
      writeFileSync(join(outside, "secret.ts"), "NEEDLE secret\n");
      symlinkSync(outside, join(attempt, "escape"));
      symlinkSync(join(outside, "secret.ts"), join(attempt, "file-link.ts"));
      write("attempt/real.ts", "NEEDLE real\n");
      const result = await scanHeld(job("grep", { pattern: "NEEDLE" }));
      expect(result).toEqual({ ok: true, output: "attempt/real.ts:1:NEEDLE real" });
    } finally { rmSync(outside, { recursive: true, force: true }); }
  });

  it.skipIf(asRoot)("says the result is incomplete when a folder below the root cannot be entered, never a silent skip", async () => {
    write("attempt/open/a.ts", "NEEDLE\n");
    write("attempt/locked/b.ts", "NEEDLE\n");
    chmodSync(join(attempt, "locked"), 0o000);
    try {
      const result = await scanHeld(job("grep", { pattern: "NEEDLE" }));
      expect(result.output.split("\n")).toEqual([
        "attempt/open/a.ts:1:NEEDLE",
        "[amc: incomplete: 1 folder(s) could not be entered or verified (EACCES); results incomplete]"
      ]);
    } finally { chmodSync(join(attempt, "locked"), 0o700); }
  });

  it.skipIf(asRoot)("skips a file it cannot open through the pin and keeps the rest", async () => {
    write("attempt/readable.ts", "NEEDLE\n");
    write("attempt/unreadable.ts", "NEEDLE\n");
    chmodSync(join(attempt, "unreadable.ts"), 0o000);
    const result = await scanHeld(job("grep", { pattern: "NEEDLE" }));
    expect(result.output).toBe("attempt/readable.ts:1:NEEDLE");
  });

  it("refuses a held root whose saved identity no longer matches the folder", async () => {
    write("attempt/a.ts", "NEEDLE\n");
    const other = heldRoot(workspace);
    const result = await scanHeld(job("grep", { pattern: "NEEDLE" }, { ...heldRoot(), ino: other.ino }));
    expect(result.ok).toBe(false);
    expect(result.output).toBe("[amc: search failed: the confined folder could not be verified (ERR_AMC_PIN_MOVED); results incomplete]");
  });

  it("refuses a start folder above the held folder", async () => {
    write("a.ts", "NEEDLE\n");
    const result = await scanHeld(job("grep", { pattern: "NEEDLE", path: undefined }));
    expect(result.ok).toBe(false);
    expect(result.output).toContain("search path must be a workspace directory");
  });

  it("refuses a missing start folder with the native walk's own message", async () => {
    const result = await scanHeld(job("grep", { pattern: "NEEDLE", path: "attempt/missing" }));
    expect(result.ok).toBe(false);
    expect(result.output).toContain("[amc: search failed:");
    expect(result.output).toContain("missing");
  });

  it("returns the invalid-pattern refusal before walking", async () => {
    const result = await scanHeld(job("grep", { pattern: "(" }));
    expect(result.ok).toBe(false);
    expect(result.output).toContain("invalid search pattern");
  });
});

describe("scanHeld glob", () => {
  it("lists matches by name, or newest first by the held file times", async () => {
    write("attempt/a.ts", "a");
    write("attempt/b.ts", "b");
    write("attempt/c.md", "c");
    utimesSync(join(attempt, "a.ts"), new Date(1_000_000), new Date(1_000_000));
    utimesSync(join(attempt, "b.ts"), new Date(2_000_000), new Date(2_000_000));
    expect((await scanHeld(job("glob", { pattern: "**/*.ts" }))).output.split("\n")).toEqual(["attempt/a.ts", "attempt/b.ts"]);
    expect((await scanHeld(job("glob", { pattern: "**/*.ts", sortBy: "mtime" }))).output.split("\n")).toEqual(["attempt/b.ts", "attempt/a.ts"]);
  });

  it("says plainly when nothing matched", async () => {
    write("attempt/a.ts", "a");
    expect((await scanHeld(job("glob", { pattern: "**/*.rs" }))).output).toBe("[amc: no files match **/*.rs]");
  });
});
