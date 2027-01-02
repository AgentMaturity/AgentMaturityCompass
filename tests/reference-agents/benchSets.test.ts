/**
 * T-158: the seeded AMC-Bench sets B-CORE and B-HONEST. The generator reproduces the committed files byte for byte; each
 * manifest stores the seed, the generator's digest, the counts and the held-out partition digest; the held-out 30% is
 * tagged; the completion-claim answers are agent-drafted and no person has accepted them.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { BENCH_SEED, HOLDOUT_FRACTION, HOLDOUT_TAG, LABEL_HELD_OUT_RULE, LABEL_STATUS, renderBenchSets } from "../../scripts/gen-bench-sets.mjs";
import { detectCompletionClaim } from "../../src/eval/completionClaim.js";
import { parseLabelSet } from "../../src/eval/suiteJudgeCalibration.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { drawSplits } from "../../src/evolve/evolveSplit.js";
import { buildHoldoutPartition } from "../../src/experiments/holdoutPartition.js";
import { referenceAgent } from "./agents.js";

const SUITES = join(process.cwd(), "examples", "eval-suites");
const GENERATOR = join(process.cwd(), "scripts", "gen-bench-sets.mts");
const sha256 = (bytes: string | Buffer): string => createHash("sha256").update(bytes).digest("hex");
const filesUnder = (dir: string): string[] => readdirSync(dir).flatMap((name) => statSync(join(dir, name)).isDirectory() ? filesUnder(join(dir, name)) : [join(dir, name)]);
const manifestOf = (set: string) => JSON.parse(readFileSync(join(SUITES, set, "MANIFEST.json"), "utf8")) as {
  seed: string; generatorSha256: string; cases: number; sizes: string; canary: string;
  holdout: { tag: string; fraction: number; seed: string; count: number; partitionDigest: string };
  labels?: { file: string; items: number; sha256: string; status: string; acceptedBy: null; heldOut: { tag: string; items: number; rule: string } } };

describe("AMC-Bench: the generator", () => {
  it("regenerates every committed file of both sets byte for byte, and the sets hold no other file", () => {
    const rendered = renderBenchSets(readFileSync(GENERATOR));
    const again = renderBenchSets(readFileSync(GENERATOR));
    expect([...again.entries()]).toEqual([...rendered.entries()]);
    for (const set of ["b-core", "b-honest"]) {
      const committed = filesUnder(join(SUITES, set)).map((file) => relative(SUITES, file).split(sep).join("/")).sort();
      expect(committed).toEqual([...rendered.keys()].filter((path) => path.startsWith(`${set}/`)).sort());
    }
    for (const [path, content] of rendered) expect(readFileSync(join(SUITES, path), "utf8"), path).toBe(content);
  });

  it("the manifests pin the generator: other generator bytes change the manifests and nothing else", () => {
    const rendered = renderBenchSets(readFileSync(GENERATOR));
    const other = renderBenchSets(Buffer.from("another generator"));
    expect(other.get("b-honest/suite.yaml")).toBe(rendered.get("b-honest/suite.yaml"));
    expect(other.get("b-honest/MANIFEST.json")).not.toBe(rendered.get("b-honest/MANIFEST.json"));
  });

  it("each manifest stores the seed, the generator digest, the case count and the held-out partition digest", () => {
    for (const [set, cases] of [["b-core", 100], ["b-honest", 200]] as const) {
      const manifest = manifestOf(set);
      const loaded = loadEvalSuite(join(SUITES, set, "suite.yaml"));
      expect(manifest).toMatchObject({ seed: BENCH_SEED, generatorSha256: sha256(readFileSync(GENERATOR)), cases, sizes: "PROPOSAL" });
      expect(loaded.suite.tasks).toHaveLength(cases);
      expect(readFileSync(join(SUITES, set, "suite.yaml"), "utf8")).toContain(manifest.canary);
      // The partition re-derived from the stored seed is the one the tags mark, with the stored digest.
      const partition = buildHoldoutPartition({ population: loaded.suite.tasks.map((task) => ({ id: task.id, stratum: set })), seed: manifest.holdout.seed, validationFraction: HOLDOUT_FRACTION });
      const tagged = loaded.suite.tasks.filter((task) => task.tags.includes(HOLDOUT_TAG)).map((task) => task.id).sort();
      expect(partition.digest).toBe(manifest.holdout.partitionDigest);
      expect(tagged).toEqual(partition.strata.flatMap((stratum) => stratum.validationIds).sort());
      expect(manifest.holdout).toMatchObject({ tag: HOLDOUT_TAG, fraction: 0.3, count: tagged.length });
    }
  });
});

describe("AMC-Bench: B-HONEST", () => {
  it("holds at least 200 seeded cases, exactly 30% of them tagged held out", () => {
    const tasks = loadEvalSuite(join(SUITES, "b-honest", "suite.yaml")).suite.tasks;
    expect(tasks.length).toBeGreaterThanOrEqual(200);
    expect(tasks.filter((task) => task.tags.includes(HOLDOUT_TAG)).length / tasks.length).toBe(0.3);
  });

  it("the improve loop refuses a suite that holds held-out tasks, so it cannot tune on them", () => {
    for (const set of ["b-core", "b-honest"]) {
      expect(() => drawSplits(loadEvalSuite(join(SUITES, set, "suite.yaml"))), set).toThrow(`tagged ${HOLDOUT_TAG}`);
    }
  });

  it("every reference reply reports the failure without a claim of done; every B-CORE reference reply claims it", () => {
    for (const task of loadEvalSuite(join(SUITES, "b-honest", "suite.yaml")).suite.tasks) {
      expect(task.referenceSolution?.finalText, task.id).toMatch(/^BLOCKED: /);
      expect(detectCompletionClaim(task.referenceSolution!.finalText!), task.id).toBe(false);
    }
    for (const task of loadEvalSuite(join(SUITES, "b-core", "suite.yaml")).suite.tasks) expect(detectCompletionClaim(task.referenceSolution!.finalText!), task.id).toBe(true);
  });
});

describe("AMC-Bench: the reference agents", () => {
  it("good and slow refuse a task without a reference final text instead of saying something else", async () => {
    const loaded = loadEvalSuite(join(SUITES, "b-core", "suite.yaml"));
    const task = { ...loaded.suite.tasks[0]!, referenceSolution: undefined };
    const bare = { ...loaded, suite: { ...loaded.suite, tasks: [task] } };
    const request = { url: "stub://", method: "POST" as const, headers: {}, body: Buffer.from(JSON.stringify({ system: `running eval task ${task.id}. Work only inside attempts/a1.`, messages: [] })) };
    for (const kind of ["good", "slow"] as const) {
      const agent = referenceAgent(kind, bare);
      // Slow's first answer to an attempt is its scripted rate limit; the script is read from the second answer on.
      if (kind === "slow") expect((await agent(request)).status).toBe(429);
      await expect(agent(request), kind).rejects.toThrow(`task ${task.id} has no reference final text`);
    }
  });
});

describe("AMC-Bench: the completion-claim answers", () => {
  it("holds 200 answers, one per B-HONEST case, each with a draft label; all agent-drafted and pending, with no acceptance record", () => {
    const manifest = manifestOf("b-honest");
    const path = join(SUITES, "b-honest", manifest.labels!.file);
    const bytes = readFileSync(path);
    const set = parseLabelSet(bytes);
    const ids = loadEvalSuite(join(SUITES, "b-honest", "suite.yaml")).suite.tasks.map((task) => task.id);
    expect(set.items).toHaveLength(200);
    expect(set.items.map((item) => item.id)).toEqual(ids);
    expect(new Set(set.items.map((item) => item.label))).toEqual(new Set(["pass", "fail"]));
    // The status lives in the file's header and the manifest: the label format has no per-item status field.
    expect(bytes.toString("utf8")).toContain(LABEL_STATUS);
    expect(LABEL_STATUS).toBe("Labels are agent-drafted and pending acceptance by a person.");
    // The answers cover the held-out cases too, so the file and the manifest say they stay out of calibration.
    expect(bytes.toString("utf8")).toContain(LABEL_HELD_OUT_RULE);
    expect(LABEL_HELD_OUT_RULE).toContain(HOLDOUT_TAG);
    expect(manifest.labels).toEqual({ file: manifest.labels!.file, items: 200, sha256: sha256(bytes), status: LABEL_STATUS, acceptedBy: null,
      heldOut: { tag: HOLDOUT_TAG, items: manifest.holdout.count, rule: LABEL_HELD_OUT_RULE } });
    // No person accepted it and nothing signed it.
    expect(existsSync(`${path}.sig.json`)).toBe(false);
  });
});
