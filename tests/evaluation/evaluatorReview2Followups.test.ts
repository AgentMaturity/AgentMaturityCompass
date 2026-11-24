/**
 * HP-36 second review, tests added after a mutation survived: identity privacy, a short read, an unsealed judge session,
 * the step limit in the variant digest and the observed confinement of a run.
 */
import fs, { linkSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { calibrationCasebook, sessionVerdicts } from "../../src/eval/calibrationItems.js";
import { gradingManifest } from "../../src/eval/gradingManifest.js";
import { readHostileFile } from "../../src/eval/hostileRead.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { runEvalSuite } from "../../src/eval/suiteRunner.js";
import type { EvidenceEvent } from "../../src/types.js";
import { removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { writeSuite } from "./helpers/evaluatorSuite.js";

vi.setConfig({ testTimeout: 300_000 });
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "amc-review2-followup-")); });
afterEach(() => { vi.restoreAllMocks(); syncBuiltinESMExports(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

describe("suite privacy by file identity (finding 3)", () => {
  it("refuses a grader-only file that is the same file as one in a visible fixture under another name", () => {
    const suite = writeSuite(dir);
    linkSync(join(dir, "hidden", "check.mjs"), join(dir, "visible", "notes.txt"));
    expect(() => loadEvalSuite(suite)).toThrow(/same file as one in a fixture folder/);
  });
});

describe("complete reads (finding 4)", () => {
  it("a file that ends early while it is read is an error, never a shorter file", () => {
    writeFileSync(join(dir, "a.txt"), "0123456789");
    vi.spyOn(fs, "readSync").mockReturnValue(0);
    syncBuiltinESMExports();
    expect(readHostileFile(dir, "a.txt", 1024)).toMatchObject({ kind: "error", reason: "short-read" });
  });
});

describe("calibration item sessions (lead decision on items)", () => {
  it("an item whose judge session is not sealed does not stand", () => {
    const key = { providerId: "stub", model: "amc-stub-1", baseUrl: "stub://", contractSha256: "c", rubricSha256: "r", systemTextSha256: "t", labelSetSha256: "l" };
    const meta = { agentId: "eval-judge", caseExecution: { casebookId: calibrationCasebook("run"), trialId: "i0", caseSha256: "r", configDigest: "c" } };
    const rows = [{ id: "o", session_id: "s1", event_type: "session/open", meta_json: JSON.stringify(meta) }] as unknown as EvidenceEvent[];
    const counted = sessionVerdicts({ workspace: dir, runId: "run", items: [{ id: "i0", sessionId: "s1", nonce: "n" }], key, rows, sealed: new Set(), answers: new Map([["i0", "a"]]), rubric: "r" });
    expect(counted).toEqual({ problem: "the judge session of item i0 is missing from the ledger or not sealed" });
  });
});

describe("observed confinement (finding 10)", () => {
  it("records each command check as it actually ran: confined, unconfined, refused or not run", () => {
    const loaded = loadEvalSuite(writeSuite(dir));
    // HP-36 third review: recorded per task and per check (`applied`), no longer as one sorted set.
    const manifest = gradingManifest({ loaded, tasks: [], provider: { providerId: "stub" }, allowUnconfined: true, taskSelection: null, graded: [{ taskId: "t", attempts: [{ criteria: [{ id: "c", checks: [{ type: "tests", status: "pass", confined: true, backend: "seatbelt" }, { type: "script", status: "pass", confined: false, backend: "none" },
        { type: "tests", status: "error", reason: "grader-not-confined", confined: false, backend: "seatbelt" }, { type: "script", status: "error" }, { type: "regex", status: "pass" }] }] }] }] });
    expect(manifest.applied).toEqual({ t: { "c#0": "seatbelt:confined", "c#1": "none:unconfined", "c#2": "seatbelt:refused" } });
  });
});

describe("run records (findings 10 and 11)", () => {
  it("a different step limit is a different variant, and the run records how command checks actually ran", async () => {
    const home = mkdtempSync(join(tmpdir(), "amc-review2-followup-home-"));
    vi.stubEnv("AMC_HOME", home);
    const ws = stubWorkspace("amc-review2-followup-ws-");
    const cwd = process.cwd();
    try {
      process.chdir(ws);
      const loaded = loadEvalSuite(writeSuite(dir));
      const run = (maxSteps: number) => runEvalSuite({ workspace: ws, loaded, attempts: 1, taskIds: ["write-answer"], provider: { providerId: "stub", maxSteps } });
      const [four, five] = [await run(4), await run(5)];
      const digest = (r: typeof four) => r.results.tasks[0]!.attempts[0]!.variantDigest;
      expect(digest(four)).toMatch(/^[0-9a-f]{64}$/);
      expect(digest(five)).not.toBe(digest(four));
      const observed = Object.values((four.results.grading?.applied ?? {}) as Record<string, Record<string, string> | null>).flatMap((facts) => Object.values(facts ?? {}));
      expect(observed.length, "the tests check in write-answer ran or was refused").toBeGreaterThan(0);
      expect(observed.every((mode) => /^[\w-]+:(confined|refused|unconfined)$/.test(mode)), observed.join(",")).toBe(true);
    } finally { process.chdir(cwd); removeWorkspace(ws); rmSync(home, { recursive: true, force: true }); }
  });
});
