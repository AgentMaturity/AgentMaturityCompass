/** HP-37: the eval runner's persona seam with the evolve stub rule: two personas give comparable, verified, ranked runs. */
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { runEvalSuite } from "../../src/eval/suiteRunner.js";
import { verifyEvaluatedResults } from "../../src/eval/evaluatorRecord.js";
import { rankVariants } from "../../src/eval/variantRanking.js";
import { evolveStubAttemptTransport } from "../../src/evolve/evolveStub.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";

vi.setConfig({ testTimeout: 300_000 });
const SUITE = resolve("examples/eval-suites/evolve-stub/suite.yaml");
let ws: string;
beforeEach(() => { ws = stubWorkspace("amc-evolve-seam-"); });
afterEach(() => { removeWorkspace(ws); });

describe("persona seam", () => {
  it("runs two personas over the same tasks: verified, comparable, ranked by the marker; folders opaque and removed", async () => {
    const loaded = loadEvalSuite(SUITE);
    const run = (persona: string) => runEvalSuite({ workspace: ws, loaded, provider: { providerId: "stub", maxSteps: 2 }, attempts: 1, taskIds: ["geo-02", "geo-04", "math-01"],
      persona, opaqueAttemptDirs: true, stubTransport: evolveStubAttemptTransport() });
    const plain = await run("You are careful.");
    const knows = await run("You are careful. stub-know:geo");
    expect(plain.results.summary.passes).toBe(0);
    expect(knows.results.summary.passes).toBe(2);
    expect(verifyEvaluatedResults(ws, plain.json)).toMatchObject({ ok: true, legacy: false });
    expect(verifyEvaluatedResults(ws, knows.json)).toMatchObject({ ok: true, legacy: false });
    const ranked = rankVariants([{ id: "plain", results: plain.results }, { id: "knows", results: knows.results }]);
    expect(ranked.status).toBe("ranked");
    if (ranked.status === "ranked") expect(ranked.ranking[0]!.id).toBe("knows");
    expect(existsSync(join(ws, "workspace", "output", "amc-eval")) ? readdirSync(join(ws, "workspace", "output", "amc-eval")) : []).toEqual([]);
  });

  it("--keep-dirs still keeps the opaque attempt folders", async () => {
    const loaded = loadEvalSuite(SUITE);
    const { results } = await runEvalSuite({ workspace: ws, loaded, provider: { providerId: "stub", maxSteps: 2 }, attempts: 1, taskIds: ["geo-02"], persona: "P.", opaqueAttemptDirs: true,
      keepDirs: true, stubTransport: evolveStubAttemptTransport() });
    const kept = readdirSync(join(ws, "workspace", "output", "amc-eval", results.runId));
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatch(/^[0-9a-f]{16}$/);
  });
});
