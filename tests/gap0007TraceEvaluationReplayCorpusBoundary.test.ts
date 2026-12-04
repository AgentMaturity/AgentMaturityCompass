import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runReplayBenchmarkCorpus } from "../src/benchmarks/replayBenchmarkCorpus.js";
import { buildEvalReplayCorpusEvidenceReceipt } from "../src/eval/replayCorpusEvidenceReceipt.js";

const DOC = "docs/source-reviews/GAP-0007-trace-evaluation-replay-corpus.md";
const HOME = "source:OBS-001";
const CANONICAL = "source:OBS-012";
const DOCS = "source:OBS-007";
const EVALS = "source:OBS-009";
const EXPERIMENTS = "source:OBS-008";
const REPO = "source:OBS-013";
const TITLE = "Observability reference platform";

const implementationFiles = [
  "src/benchmarks/replayBenchmarkCorpus.ts",
  "src/eval/replayCorpusEvidenceReceipt.ts",
  "src/diagnostic/evalReplayCorpusBoundary.ts",
];

const hash = (seed: string): string => seed.repeat(64).slice(0, 64);

describe("GAP-0007 Observability reference platform replay-corpus boundary", () => {
  it("keeps archived source identities separate from repository-facing names and preserves captured response digests", () => {
    const archivedNames = new Set(["0546d8c089e00473d8aa292e4b73607f450b9d0080d77af122b88e200c26a954"]);
    const records = [
      { gap: "0007", file: DOC, refs: ["001","007","008","009","012","013"] },
      { gap: "0602", file: "docs/source-reviews/GAP-0602-trace-evaluation-methodology.md", refs: ["001","002","012"] },
      { gap: "0944", file: "docs/source-reviews/GAP-0944-trace-evaluation-metric-validity.md", refs: ["001","007","009","010","012","013"] },
      { gap: "3743", file: "docs/source-reviews/GAP-3743-production-monitoring-live-drift.md", refs: ["003","004","005","006","011"] },
    ];
    for (const {gap,file,refs} of records) {
      const text = readFileSync(file, "utf8");
      const names = readdirSync("docs/source-reviews").filter(name => name.startsWith("GAP-"+gap+"-"));
      expect(names.map(name => "docs/source-reviews/"+name)).toEqual([file]);
      const found = [...new Set([...text.matchAll(/source:OBS-(\d{3})/g)].map(match => match[1]))].sort();
      expect(found).toEqual(refs);
      expect(text).not.toMatch(/https?:\/\//i);
      const identifiers = (file+" "+text).replace(/([a-z])([A-Z])/g, "$1 $2").match(/[A-Za-z]+/g) ?? [];
      const leaked = identifiers.some(word => archivedNames.has(createHash("sha256").update(word.slice(0,5).toLowerCase()).digest("hex")));
      expect(leaked, file).toBe(false);
    }
    const captured = [
      ["0602","001","c5e5ee738bd91bb51d4f6891d92935872a93f5950adf5d98e812adcb0b9e42fc"],
      ["0602","002","ac36911a2732ba2c92b8743e1657fd67a84901fa37f235da403b596d22d8f1f2"],
      ["3743","003","ba4cdf6e1872dbcd212abb9cc54b425405385c24ed85c9682908c25caeb65dd9"],
      ["3743","011","2ff68ecfa20e4e0f3e70537312f4211d6dbeddde4b5899b1f68d5f79f643ee85"],
      ["3743","005","f4a92788544cbc5852722438bc70d07b8e8b061c03dcb077e2e5ed833119d8ac"],
      ["3743","006","2f2a8ea8b89d62ba82bba72130f3cb88ed1ac4d2f01c4485f1282f8c9553c5a3"],
      ["3743","004","a841e535aab854cd48a75420738908d7df9dd2384184539f4ef5d8ca424ba705"],
    ] as const;
    for (const [gap,id,digest] of captured) {
      const file = records.find(record => record.gap === gap)!.file;
      expect(readFileSync(file,"utf8").split("\n").some(line => line.includes("source:OBS-"+id) && line.includes(digest))).toBe(true);
    }
  });

  it("documents archived trace evaluation metadata and required source-review sections", () => {
    const doc = readFileSync(DOC, "utf8");

    expect(doc).toContain("GAP-0007");
    expect(doc).toContain(TITLE);
    expect(doc).toContain(HOME);
    expect(doc).toContain(CANONICAL);
    expect(doc).toContain(DOCS);
    expect(doc).toContain(EVALS);
    expect(doc).toContain(EXPERIMENTS);
    expect(doc).toContain(REPO);
    expect(doc).toContain("Trace the Exponential");
    expect(doc).toContain("open-source platform for agent development and evaluation");
    expect(doc).toContain("Talk with your traces");
    expect(doc).toContain("Investigate issues, add annotations, run experiments");
    expect(doc).toContain("Get visibility into your agents");
    expect(doc).toContain("Measure and improve agent quality");
    expect(doc).toContain("Build evals that score outputs and catch issues before they reach your users");
    expect(doc).toContain("Test changes with evidence");
    expect(doc).toContain("Create datasets from traces");
    expect(doc).toContain("A systematic way to improve AI quality");
    expect(doc).toContain("OBSERVE");
    expect(doc).toContain("ANNOTATE");
    expect(doc).toContain("HYPOTHESIZE");
    expect(doc).toContain("EXPERIMENT");
    expect(doc).toContain("MEASURE");
    expect(doc).toContain("prompts, retrievals, tool calls, outputs");
    expect(doc).toContain("human review or LLM-as-judge");
    expect(doc).toContain("benchmark performance");
    expect(doc).toContain("Score output across cost, latency, and performance");
    expect(doc).toContain("ELv2 licensed");
    expect(doc).toContain("Native OpenTelemetry support");
    expect(doc).toContain("Vendor Agnostic");
    expect(doc).toContain("OpenInference");
    expect(doc).toContain("AI Observability and Evaluation");
    expect(doc).toContain("LLM-based evaluators");
    expect(doc).toContain("code-based checks");
    expect(doc).toContain("human labels");
    expect(doc).toContain("Ragas");
    expect(doc).toContain("Deepeval");
    expect(doc).toContain("Cleanlab");
    expect(doc).toContain("same inputs");
    expect(doc).toContain("repetitions");
    expect(doc).toContain("variance and consistency");
    expect(doc).toContain("replay manifest");
    expect(doc).toContain("fixture hash");
    expect(doc).toContain("fixed seed");
    expect(doc).toContain("score delta");
    expect(doc).toContain("CI receipt");
    expect(doc).toContain("signed evidence");
    expect(doc).toContain("## Relevance decision");
    expect(doc).toContain("## AMC/8 surface check");
    expect(doc).toContain("## Product closure");
    expect(doc).toContain("## Fail-closed rule");
    expect(doc).toContain("## No-bloat boundary");
    expect(doc).toContain("## Verification");
  });

  it("accepts trace evaluation context only through existing eval replay corpus receipts", () => {
    const result = runReplayBenchmarkCorpus({
      agentId: "gap-0007-trace-evaluation-reviewed-agent",
      corpusId: "gap-0007-amc-owned-trace-evaluation-replay-corpus",
      corpusVersion: "2026.06.25",
      baselineRunId: "gap-0007-baseline",
      candidateRunId: "gap-0007-candidate",
      sourceRefs: [HOME, CANONICAL, DOCS, EVALS, EXPERIMENTS, REPO],
      now: new Date("2026-06-25T00:00:00.000Z"),
      rows: [
        {
          rowId: "gap-0007-owned-trace-evaluation-replay-row",
          surfaces: ["Score", "Shield", "Watch"],
          fixture: {
            task: "AMC-owned replay fixture for trace evaluation traces, datasets, experiments, evaluators, same-input comparisons, and repetitions with no copied trace evaluation traces, datasets, prompts, examples, evaluator configs, docs prose, code, screenshots, or generated outputs",
            inputHash: hash("a"),
            expectedHash: hash("b"),
            fixtureHash: hash("c"),
            seed: 7,
            metadata: {
              sourceReview: "GAP-0007",
              competitorContext: "trace-evaluation-agent-evaluation-and-observability",
              copiedUpstreamArtifacts: false,
            },
          },
          baseline: {
            score0to1: 0.62,
            evidenceRefs: ["ev-gap0007-baseline"],
            signedEvidenceRefs: ["ledger-gap0007-baseline", "ledger-gap0007-baseline-ci"],
          },
          candidate: {
            score0to1: 0.83,
            evidenceRefs: ["ev-gap0007-candidate"],
            signedEvidenceRefs: ["ledger-gap0007-candidate", "ledger-gap0007-candidate-ci"],
          },
        },
      ],
    });

    const receipt = buildEvalReplayCorpusEvidenceReceipt(result);

    expect(receipt.status).toBe("ready");
    expect(receipt.failClosed).toBe(false);
    expect(receipt.surfaces).toEqual(["Score", "Shield", "Watch"]);
    expect(receipt.sourceRefs).toEqual([HOME, CANONICAL, DOCS, EVALS, EXPERIMENTS, REPO]);
    expect(receipt.signedEvidenceRefCount).toBe(4);
    expect(receipt.fixtureHashPresent).toBe(true);
    expect(receipt.replayManifestPresent).toBe(true);
    expect(receipt.ciReceiptPresent).toBe(true);
    expect(receipt.scoreDeltaPresent).toBe(true);
    expect(receipt.scoreDelta0to1).toBeCloseTo(0.21);
    expect(receipt.recommendation).toContain("Eval replay corpus evidence is bound");
  });

  it("fails closed when reference platform metadata replaces AMC-owned replay evidence", () => {
    const result = runReplayBenchmarkCorpus({
      agentId: "gap-0007-trace-evaluation-metadata-only-agent",
      corpusId: "gap-0007-trace-evaluation-metadata-only",
      corpusVersion: "2026.06.25",
      baselineRunId: "gap-0007-baseline",
      candidateRunId: "gap-0007-candidate",
      sourceRefs: [],
      now: new Date("2026-06-25T00:00:00.000Z"),
      rows: [
        {
          rowId: "gap-0007-trace-evaluation-metadata-only-row",
          surfaces: ["Score"],
          fixture: {
            task: "trace evaluation homepage, docs labels, traces, datasets, experiments, evaluators, same-input comparisons, OpenTelemetry, OpenInference, LLM-as-judge, and repetition metadata without an AMC-owned replay fixture",
            inputHash: "metadata-only",
          },
          baseline: {
            score0to1: 0.74,
            evidenceRefs: [HOME, CANONICAL],
            signedEvidenceRefs: [],
          },
          candidate: {
            score0to1: 0.74,
            evidenceRefs: [DOCS, EXPERIMENTS],
            signedEvidenceRefs: [],
          },
        },
      ],
    });

    const receipt = buildEvalReplayCorpusEvidenceReceipt(result);

    expect(receipt.status).toBe("fail_closed");
    expect(receipt.failClosed).toBe(true);
    expect(receipt.issues).toEqual(expect.arrayContaining([
      "eval replay corpus must cover Score, Shield, and Watch surfaces",
      "eval replay corpus source refs missing",
      "eval replay corpus signed evidence missing",
    ]));
    expect(receipt.recommendation).toContain("Fail closed");
  });

  it("does not add reference source identifiers to replay corpus implementation modules", () => {
    for (const path of implementationFiles) {
      const source = readFileSync(path, "utf8");
      expect(source).not.toContain(HOME);
      expect(source).not.toContain(REPO);
      expect(source).not.toContain(TITLE);
    }
  });
});
