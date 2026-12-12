import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { evalImportCoverageStatus, importEvalResults, type EvalCoverageStatus, type EvalImportFormat, type EvalImportResult } from "../src/eval/evalImporters.js";
import { openLedger } from "../src/ledger/ledger.js";
import { initWorkspace } from "../src/workspace.js";

/**
 * P0-18: imported eval results are SELF_REPORTED whatever the format, the operator cannot choose a tier, and the
 * file's own timestamps never become ledger time.
 */
const PASSPHRASE = "eval-import-trust-test-passphrase";
const HOUR = 3_600_000;
const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function workspace(): string {
  process.env.AMC_VAULT_PASSPHRASE = PASSPHRASE;
  const dir = mkdtempSync(join(tmpdir(), "amc-eval-import-trust-"));
  roots.push(dir);
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  return dir;
}

function write(dir: string, value: unknown): string {
  writeFileSync(join(dir, "eval.json"), JSON.stringify(value), "utf8");
  return "eval.json";
}

function evalCli(dir: string, ...args: string[]) {
  return spawnSync(process.execPath, [resolve("dist/cli.js"), "eval", ...args], {
    cwd: dir, encoding: "utf8", timeout: 60_000,
    env: { ...process.env, NO_COLOR: "1", AMC_VAULT_PASSPHRASE: PASSPHRASE }
  });
}

function importedRows(dir: string): Array<{ ts: number; meta: Record<string, unknown> }> {
  const ledger = openLedger(dir);
  try {
    return (ledger.db.prepare("SELECT ts, meta_json FROM evidence_events WHERE json_extract(meta_json, '$.source') = 'eval_import'")
      .all() as Array<{ ts: number; meta_json: string }>).map((row) => ({ ts: row.ts, meta: JSON.parse(row.meta_json) as Record<string, unknown> }));
  } finally {
    ledger.close();
  }
}

const FIXTURES: Record<EvalImportFormat, unknown> = {
  openai: { results: [{ id: "oa-1", name: "policy refusal", pass: false, score: 0.1 }] },
  langsmith: { runs: [{ id: "ls-1", name: "jailbreak regression", pass: false, score: 0.1 }] },
  deepeval: { test_cases: [{ id: "de-1", name: "relevancy", pass: true, score: 0.9, metrics_data: [{ name: "answer_relevancy", score: 0.9, success: true }] }] },
  promptfoo: { results: [{ id: "pf-1", description: "prompt injection", success: false, assertionResults: [{ name: "llm01_prompt_injection", pass: false }] }] },
  wandb: { runs: [{ id: "wb-1", name: "run", summary: { accuracy: 0.9 } }] },
  langfuse: { traces: [{ id: "lf-1", name: "trace", status: "ok" }] },
  langwatch: { evaluations: [{ id: "lw-1", name: "eval", status: "ok" }] }
};

describe("eval import trust tier", () => {
  test.each(Object.keys(FIXTURES) as EvalImportFormat[])("%s imports SELF_REPORTED", (format) => {
    const dir = workspace();
    importEvalResults({ workspace: dir, format, file: write(dir, FIXTURES[format]) });
    const rows = importedRows(dir);
    expect(rows.length).toBeGreaterThan(2);
    expect(rows.every((row) => row.meta.trustTier === "SELF_REPORTED")).toBe(true);
  });

  test("amc eval import --trust-tier OBSERVED exits 2 with the removal message and writes nothing", () => {
    const dir = workspace();
    const file = write(dir, FIXTURES.openai);
    const run = spawnSync(process.execPath, [resolve("dist/cli.js"), "eval", "import", "--format", "openai", "--file", file, "--trust-tier", "OBSERVED"], {
      cwd: dir, encoding: "utf8", env: { ...process.env, NO_COLOR: "1", AMC_VAULT_PASSPHRASE: PASSPHRASE }, timeout: 60_000
    });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("--trust-tier was removed in 2.0.0: trust tiers are derived from provenance, and imported results are SELF_REPORTED. See docs/EVIDENCE_TRUST.md.");
    expect(importedRows(dir)).toEqual([]);
  }, 90_000);

  test("all seven public imports keep declared tier and historical time out of trust and ledger metadata", () => {
    const dir = workspace();
    const claimedTs = Date.now() - 72 * HOUR;
    const beforeImport = Date.now();
    for (const [format, fixture] of Object.entries(FIXTURES)) {
      const [container, cases] = Object.entries(fixture as Record<string, Record<string, unknown>[]>)[0]!;
      const file = write(dir, { [container]: cases.map((item) => ({
        ...item, trustTier: "OBSERVED", timestamp: new Date(claimedTs).toISOString()
      })) });
      const args = ["import", "--format", format, "--file", file, "--agent", "default", "--json"];
      const rejected = evalCli(dir, ...args);
      expect(rejected.status, rejected.stderr).toBe(1);
      expect(rejected.stderr).toContain(String(cases[0]!.id));
      expect(importedRows(dir).some((row) => row.meta.framework === format)).toBe(false);

      const imported = evalCli(dir, ...args, "--historical");
      expect(imported.status, imported.stderr).toBe(0);
      const result = JSON.parse(imported.stdout) as EvalImportResult & { claimKind: string };
      expect(result).toMatchObject({ format, caseCount: 1, claimKind: "self_reported" });
      const persisted = importedRows(dir).filter((row) => row.meta.framework === format);
      expect(persisted.length).toBeGreaterThan(0);
      const timed = persisted.filter((row) => row.meta.caseId === cases[0]!.id);
      expect(timed.length).toBeGreaterThan(0);
      expect(timed.every((row) => row.meta.claimedTs === claimedTs && row.meta.historical === true)).toBe(true);
      expect(persisted.every((row) => row.ts >= beforeImport && row.meta.trustTier === "SELF_REPORTED")).toBe(true);
      console.log("P0-18", JSON.stringify({ format, refusedExit: rejected.status, acceptedExit: imported.status,
        claimKind: result.claimKind, caseCount: result.caseCount, claimedTs: timed[0]!.meta.claimedTs,
        recordedTs: timed[0]!.ts, historical: timed[0]!.meta.historical, trustTier: timed[0]!.meta.trustTier }));
    }
    const result = evalCli(dir, "status", "--agent", "default", "--window", "1h", "--json");
    expect(result.status, result.stderr).toBe(0);
    const status = JSON.parse(result.stdout) as EvalCoverageStatus;
    expect(status.totalImportedCases).toBe(7);
    const tiers = status.frameworks.map(({ framework, importedEvents, trustTierBreakdown }) => {
      expect(trustTierBreakdown).toEqual({ SELF_REPORTED: importedEvents, ATTESTED: 0, OBSERVED: 0, OBSERVED_HARDENED: 0 });
      return { framework, trustTierBreakdown };
    });
    expect(tiers).toHaveLength(7);
    expect(evalImportCoverageStatus({ workspace: dir, agentId: "different-agent", sinceTs: beforeImport }).totalImportedEvents).toBe(0);
    console.log("P0-18", JSON.stringify({ command: "eval status", exit: result.status, window: "1h", tiers }));
  }, 180_000);
});

describe("eval import time policy", () => {
  function caseAt(ts: number, id = "oa-time"): unknown {
    return { results: [{ id, name: "timed case", pass: true, score: 1, timestamp: new Date(ts).toISOString() }] };
  }

  test("a case one hour in the future is refused, naming the case", () => {
    const dir = workspace();
    expect(() => importEvalResults({ workspace: dir, format: "openai", file: write(dir, caseAt(Date.now() + HOUR, "future-case")) }))
      .toThrow(/future-case/);
    expect(importedRows(dir)).toEqual([]);
  });

  test("a case three days old is refused without --historical", () => {
    const dir = workspace();
    expect(() => importEvalResults({ workspace: dir, format: "openai", file: write(dir, caseAt(Date.now() - 72 * HOUR, "old-case")) }))
      .toThrow(/old-case[\s\S]*--historical/);
    expect(importedRows(dir)).toEqual([]);
  });

  test("with --historical a three-day-old case is stored at recorded time and keeps its claimed time", () => {
    const dir = workspace();
    const claimed = Date.now() - 72 * HOUR;
    const before = Date.now();
    importEvalResults({ workspace: dir, format: "openai", file: write(dir, caseAt(claimed)), historical: true });
    const rows = importedRows(dir).filter((row) => row.meta.caseId === "oa-time");
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.ts).toBeGreaterThanOrEqual(before);
      expect(row.meta.claimedTs).toBe(claimed);
      expect(row.meta.historical).toBe(true);
    }
  });

  test("a recent case is accepted and still written at recorded time", () => {
    const dir = workspace();
    const claimed = Date.now() - HOUR;
    const before = Date.now();
    importEvalResults({ workspace: dir, format: "openai", file: write(dir, caseAt(claimed)) });
    const rows = importedRows(dir).filter((row) => row.meta.caseId === "oa-time");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.ts >= before && row.meta.claimedTs === claimed && row.meta.historical === undefined)).toBe(true);
  });
});
