/** HP-36 third review: loading a suite where a folder cannot be held because the code runs off the main thread. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeSuite } from "./helpers/evaluatorSuite.js";

vi.mock("node:worker_threads", async (original) => ({ ...(await original<typeof import("node:worker_threads")>()), isMainThread: false }));

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("off the main thread (r3-boundary-platform)", () => {
  it("loads a suite as on base, and an attempt read is platform-unsupported", async () => {
    const { loadEvalSuite } = await import("../../src/eval/suiteLoader.js");
    const { readHostileFile } = await import("../../src/eval/hostileRead.js");
    const dir = mkdtempSync(join(tmpdir(), "amc-review3-worker-")); dirs.push(dir);
    expect(loadEvalSuite(writeSuite(dir)).suite.tasks.length).toBeGreaterThan(0);
    writeFileSync(join(dir, "a.txt"), "x");
    expect(readHostileFile(dir, "a.txt", 1024)).toMatchObject({ kind: "error", reason: "platform-unsupported" });
  });
});
