import { lstatSync, mkdtempSync, realpathSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readBinding } from "../src/toolhub/toolhubExecutors/pinnedReadBinding.js";

/**
 * HP-36: the ToolHub pinned child's own side, run in-process (coverage cannot see a child process). The module is
 * imported as the child entry: its job comes on stdin (descriptor 0), its bytes go to stdout, and a bounded completion
 * record (or an error code) goes to stderr (descriptor 2). The child leaves its working folder in the held folder, so it
 * is restored after each test.
 */
const io = vi.hoisted(() => ({ stdin: "", stderr: [] as string[], done: () => {} }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    readFileSync: ((path: unknown, ...rest: unknown[]) => path === 0 ? io.stdin : (actual.readFileSync as (...args: unknown[]) => unknown)(path, ...rest)) as typeof actual.readFileSync,
    writeFileSync: ((path: unknown, data: unknown, ...rest: unknown[]) => {
      if (path !== 2) return (actual.writeFileSync as (...args: unknown[]) => unknown)(path, data, ...rest);
      io.stderr.push(String(data));
      io.done();
    }) as typeof actual.writeFileSync
  };
});

const ENTRY = "--amc-toolhub-pinned-read";
const MODULE = fileURLToPath(new URL("../src/toolhub/toolhubExecutors/pinnedRead.ts", import.meta.url));
const originalCwd = process.cwd();
let root: { path: string; dev: string; ino: string };

beforeEach(() => {
  const path = realpathSync.native(mkdtempSync(join(tmpdir(), "amc-pinned-entry-")));
  const stat = lstatSync(path, { bigint: true });
  root = { path, dev: String(stat.dev), ino: String(stat.ino) };
});
afterEach(() => {
  process.chdir(originalCwd);
  rmSync(root.path, { recursive: true, force: true });
});

/** Run the child entry once on `stdin`; what it wrote to stdout, its stderr record and its exit code. */
async function runEntry(stdin: string): Promise<{ stdout: string; stderr: string; exitCode: number | string | undefined }> {
  io.stdin = stdin;
  io.stderr = [];
  const finished = new Promise<void>((resolve) => { io.done = resolve; });
  const chunks: Buffer[] = [];
  const write = vi.spyOn(process.stdout, "write").mockImplementation(((data: string | Uint8Array, callback?: (error?: Error | null) => void) => {
    chunks.push(Buffer.from(data));
    callback?.(null);
    return true;
  }) as typeof process.stdout.write);
  const listeners = process.stdout.listeners("error");
  const argv = [...process.argv];
  process.argv[1] = MODULE;
  process.argv[2] = ENTRY;
  try {
    vi.resetModules();
    await import("../src/toolhub/toolhubExecutors/pinnedRead.js");
    await finished;
  } finally {
    process.argv.splice(0, process.argv.length, ...argv);
    write.mockRestore();
    for (const listener of process.stdout.listeners("error")) if (!listeners.includes(listener)) process.stdout.removeListener("error", listener as never);
  }
  const exitCode = process.exitCode;
  process.exitCode = undefined;
  return { stdout: Buffer.concat(chunks).toString("utf8"), stderr: io.stderr.join(""), exitCode };
}

function readJob(name: string, extra: Record<string, unknown> = {}): string {
  const path = join(root.path, name);
  return JSON.stringify({ root, path, ...readBinding(root, path), end: "1000", id: "job-1", ...extra });
}

describe.skipIf(process.platform === "win32")("the pinned child entry", () => {
  it("returns the requested prefix and then a completion record naming the job and the byte count", async () => {
    writeFileSync(join(root.path, "a.txt"), "hello world");
    expect(await runEntry(readJob("a.txt", { end: "5" }))).toEqual({ stdout: "hello", stderr: "job-1 5", exitCode: undefined });
  });

  it("presents a file in the held folder as fs.read's JSON answer", async () => {
    writeFileSync(join(root.path, "a.txt"), "one\ntwo\n");
    const result = await runEntry(readJob("a.txt", { present: { path: "a.txt", maxBytes: 100, range: null } }));
    expect(JSON.parse(result.stdout)).toMatchObject({ bytes: 8, output: "one\ntwo\n" });
    expect(result.stderr).toBe(`job-1 ${Buffer.byteLength(result.stdout)}`);
  });

  it("passes the presentation's own refusals back typed, with the line count", async () => {
    writeFileSync(join(root.path, "a.txt"), "one\ntwo\n");
    const past = await runEntry(readJob("a.txt", { present: { path: "a.txt", maxBytes: 100, range: { offset: 9, limit: 1 } } }));
    expect(JSON.parse(past.stdout)).toEqual({ refusal: { code: "ERR_AMC_READ_PAST_END", totalLines: 2 } });
    writeFileSync(join(root.path, "bin.dat"), Buffer.from([0x61, 0]));
    const binary = await runEntry(readJob("bin.dat", { present: { path: "bin.dat", maxBytes: 100, range: { offset: 1, limit: 1 } } }));
    expect(JSON.parse(binary.stdout)).toEqual({ refusal: { code: "ERR_AMC_READ_NOT_TEXT", totalLines: 0 } });
  });

  it("refuses a file over the confined read limit before reading any of it", async () => {
    writeFileSync(join(root.path, "huge.bin"), "");
    truncateSync(join(root.path, "huge.bin"), 64 * 1024 * 1024 + 1);
    const result = await runEntry(readJob("huge.bin", { present: { path: "huge.bin", maxBytes: 100, range: null } }));
    expect(JSON.parse(result.stdout)).toEqual({ refusal: { code: "ERR_AMC_FILE_TOO_LARGE", totalLines: 0 } });
  });

  it("fails with only an error code, never the error text, when the leaf is not the one checked", async () => {
    writeFileSync(join(root.path, "a.txt"), "hello");
    const plain = await runEntry(readJob("a.txt", { identity: "0:0" }));
    expect(plain).toEqual({ stdout: "", stderr: "ESTALE", exitCode: 1 });
    const presented = await runEntry(readJob("a.txt", { identity: "0:0", present: { path: "a.txt", maxBytes: 100, range: null } }));
    expect(presented).toEqual({ stdout: "", stderr: "ESTALE", exitCode: 1 });
  });

  it("fails with EIO on a job it cannot parse", async () => {
    expect(await runEntry("{not json")).toEqual({ stdout: "", stderr: "EIO", exitCode: 1 });
  });

  it("runs a held search and answers with its JSON result", async () => {
    writeFileSync(join(root.path, "a.ts"), "NEEDLE\n");
    const search = { kind: "grep", root, workspace: root.path, args: { pattern: "NEEDLE", path: ".", includeIgnored: false, caseInsensitive: false, fixedStrings: false,
      multiline: false, context: 0, mode: "content", offset: 0, timeoutMs: 5_000, maxScannedBytes: 1_000, maxResults: 10, maxBytes: 1_000 } };
    const result = await runEntry(JSON.stringify({ root, path: root.path, folders: [], identity: null, end: "100000", search, id: "job-1" }));
    expect(JSON.parse(result.stdout)).toEqual({ ok: true, output: "a.ts:1:NEEDLE" });
  });
});
