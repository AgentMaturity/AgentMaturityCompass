/** HP-37 round 3: when an attempt throws and removing its folder throws too, the runner reports both errors. */
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const failRm = { on: false };
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, rmSync: (...args: Parameters<typeof fs.rmSync>) => { if (failRm.on) throw new Error("cannot remove the attempt folder"); return fs.rmSync(...args); } };
});

const { loadEvalSuite } = await import("../../src/eval/suiteLoader.js");
const { runEvalSuite } = await import("../../src/eval/suiteRunner.js");
const { evolveStubAttemptTransport } = await import("../../src/evolve/evolveStub.js");
const { removeWorkspace, stubWorkspace } = await import("../observability/helpers/stubSessionWorkspace.js");

vi.setConfig({ testTimeout: 300_000, hookTimeout: 120_000 });
let ws: string;
beforeEach(() => { ws = stubWorkspace("amc-evolve-cleanup-"); });
afterEach(() => { failRm.on = false; removeWorkspace(ws); });

describe("runner double failure", () => {
  it("an attempt that throws while its folder cannot be removed reports both errors, the attempt's first", async () => {
    const loaded = loadEvalSuite(resolve("examples/eval-suites/evolve-stub/suite.yaml"));
    failRm.on = true;
    await expect(runEvalSuite({ workspace: ws, loaded, provider: { providerId: "stub", maxSteps: 2 }, attempts: 1, taskIds: ["geo-02"], persona: "P.", opaqueAttemptDirs: true,
      stubTransport: evolveStubAttemptTransport(), onProgress: () => { throw new Error("the attempt broke"); } }))
      .rejects.toThrow(/the attempt broke; cleaning up afterwards also failed: cannot remove the attempt folder; cleaning up afterwards also failed: cannot remove the attempt folder/);
  });
});
