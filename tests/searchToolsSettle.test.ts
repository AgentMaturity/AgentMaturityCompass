import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * How glob and grep settle their worker (one answer, whichever comes first, and the worker always terminated), and how
 * a confined call hands its search to the pinned child. The worker and the child are stand-ins here: the real worker
 * runs only from the build (tests/searchTools.test.ts), and coverage cannot see inside either.
 */
const state = vi.hoisted(() => ({
  workers: [] as Array<{ url: URL; options: Record<string, unknown>; emit: (event: string, value?: unknown) => boolean; terminated: number }>,
  terminate: "resolve" as "resolve" | "reject",
  pinned: vi.fn()
}));

vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:worker_threads")>();
  const { EventEmitter: Emitter } = await import("node:events");
  class FakeWorker extends Emitter {
    terminated = 0;
    constructor(readonly url: URL, readonly options: Record<string, unknown>) { super(); state.workers.push(this); }
    terminate(): Promise<number> {
      this.terminated += 1;
      return state.terminate === "resolve" ? Promise.resolve(0) : Promise.reject(new Error("already gone"));
    }
  }
  return { ...actual, Worker: FakeWorker };
});

vi.mock("../src/toolhub/toolhubExecutors/pinnedRead.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/toolhub/toolhubExecutors/pinnedRead.js")>()),
  runPinnedSearch: state.pinned
}));

const { searchTools } = await import("../src/tools/builtin/searchTools.js");

let workspace: string;
type Body = (execution: Record<string, unknown>) => Promise<{ ok: boolean; output: string; timedOut?: boolean }>;
const body = (name: "glob" | "grep"): Body => searchTools().find((tool) => tool.name === name)!.body as unknown as Body;
const lastWorker = () => state.workers.at(-1)!;
const tick = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  workspace = realpathSync.native(mkdtempSync(join(tmpdir(), "amc-search-settle-")));
  mkdirSync(join(workspace, "attempt"));
  state.workers.length = 0;
  state.terminate = "resolve";
  state.pinned.mockReset();
});
afterEach(() => { rmSync(workspace, { recursive: true, force: true }); });

describe("the search worker settles once", () => {
  it("returns the worker's answer, terminates it, and starts it with no environment, no flags and a memory cap", async () => {
    const pending = body("grep")({ workspace, arguments: { pattern: "x", path: "attempt" } });
    const worker = lastWorker();
    expect(worker.options).toMatchObject({ execArgv: [], env: {}, resourceLimits: { maxOldGenerationSizeMb: 128 } });
    expect(worker.options.workerData).toMatchObject({ kind: "grep", workspace, args: { pattern: "x", path: "attempt", mode: "content" } });
    expect(String(worker.url)).toMatch(/grepWorker\.js$/);
    worker.emit("message", { ok: true, output: "attempt/a.ts:1:x" });
    worker.emit("error", new Error("late"));
    expect(await pending).toEqual({ ok: true, output: "attempt/a.ts:1:x" });
    expect(worker.terminated).toBe(1);
  });

  it("reports a worker error as a failed, incomplete search", async () => {
    const pending = body("glob")({ workspace, arguments: { pattern: "*.ts" } });
    lastWorker().emit("error", new Error("worker crashed"));
    expect(await pending).toEqual({ ok: false, output: "[amc: search failed: worker crashed; results incomplete]" });
  });

  it("reports a worker that exits without an answer, even when terminating it fails", async () => {
    state.terminate = "reject";
    const pending = body("glob")({ workspace, arguments: { pattern: "*.ts" } });
    lastWorker().emit("exit", 1);
    expect(await pending).toEqual({ ok: false, output: "[amc: search worker exited without a result; results incomplete]" });
  });

  it("stops at its deadline and says the results are incomplete", async () => {
    const result = await body("grep")({ workspace, arguments: { pattern: "x", timeoutMs: 5 } });
    expect(result).toEqual({ ok: false, timedOut: true, output: "[amc: search exceeded 5 ms; results incomplete]" });
    expect(lastWorker().terminated).toBe(1);
  });

  it("is cancelled by an abort during the search", async () => {
    const controller = new AbortController();
    const pending = body("grep")({ workspace, arguments: { pattern: "x" }, signal: controller.signal });
    await tick();
    controller.abort();
    expect(await pending).toEqual({ ok: false, output: "[amc: search cancelled; results incomplete]" });
    expect(lastWorker().terminated).toBe(1);
  });

  it("starts no worker for a search already cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await body("glob")({ workspace, arguments: { pattern: "*" }, signal: controller.signal }))
      .toEqual({ ok: false, output: "[amc: search cancelled; results incomplete]" });
    expect(state.workers).toHaveLength(0);
  });
});

describe("a confined search", () => {
  function boundary(): { path: string; dev: string; ino: string } {
    const stat = lstatSync(join(workspace, "attempt"), { bigint: true });
    return { path: join(workspace, "attempt"), dev: String(stat.dev), ino: String(stat.ino) };
  }

  it.each(["glob", "grep"] as const)("%s refuses a confined call with no path inside its folder", (name) => {
    expect(() => body(name)({ workspace, fileBoundary: boundary(), arguments: { pattern: "x" } })).toThrow("a confined call names a path inside its folder");
    expect(state.workers).toHaveLength(0);
    expect(state.pinned).not.toHaveBeenCalled();
  });

  it("runs grep in the pinned child with the held root, the byte cap and a deadline past the search's own", async () => {
    state.pinned.mockReturnValue(Buffer.from(JSON.stringify({ ok: true, output: "attempt/a.ts:1:x" })));
    const held = boundary();
    const result = await body("grep")({ workspace, fileBoundary: held, arguments: { pattern: "x", path: "attempt", maxBytes: 500, timeoutMs: 1_000 } });
    expect(result).toEqual({ ok: true, output: "attempt/a.ts:1:x" });
    const [root, job, maxAnswer, timeoutMs] = state.pinned.mock.calls[0]!;
    expect(root).toEqual({ path: held.path, dev: held.dev, ino: held.ino });
    expect(job).toMatchObject({ kind: "grep", workspace, root, args: { pattern: "x", path: "attempt", maxBytes: 500 } });
    expect([maxAnswer, timeoutMs]).toEqual([500, 3_000]);
    expect(state.workers).toHaveLength(0);
  });

  it("gives glob a one-megabyte answer cap", async () => {
    state.pinned.mockReturnValue(Buffer.from(JSON.stringify({ ok: true, output: "attempt/a.ts" })));
    await body("glob")({ workspace, fileBoundary: boundary(), arguments: { pattern: "*.ts", path: "attempt" } });
    expect(state.pinned.mock.calls[0]![2]).toBe(1024 * 1024);
  });

  it("turns a child failure into a refusal with no results, never a wider search", async () => {
    state.pinned.mockImplementation(() => { throw new Error("ToolHub could not read the checked file (ETIMEDOUT)"); });
    const result = await body("glob")({ workspace, fileBoundary: boundary(), arguments: { pattern: "*.ts", path: "attempt" } });
    expect(result).toEqual({ ok: false, output: "[amc: the confined search did not complete (ToolHub could not read the checked file (ETIMEDOUT)); no results]" });
    expect(state.workers).toHaveLength(0);
  });

  it("refuses a path outside the confined folder before any search", () => {
    mkdirSync(join(workspace, "other"));
    expect(() => body("grep")({ workspace, fileBoundary: boundary(), arguments: { pattern: "x", path: "other" } })).toThrow("path is outside the folder this call is confined to: other");
    expect(state.pinned).not.toHaveBeenCalled();
  });
});
