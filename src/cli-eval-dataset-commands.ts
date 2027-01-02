import { registerRemoteDatasetPull } from "./eval/remoteDatasetPages.js";
import { registerRemoteReviewedCaseCli } from "./eval/remoteReviewedCaseCli.js";
import { registerTrainingSelectionCli } from "./eval/trainingSelectionCli.js";
/**
 * CLI commands for user-defined evaluation datasets (golden sets)
 * and non-agent "lite" scoring mode.
 *
 * Gap 2: Golden set management — teams curate business-specific test cases
 * Gap 8: Non-agent "lite" scoring mode for vanilla LLMs/chatbots
 */

import type { Command } from "commander";
import chalk from "chalk";
import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { canonicalize } from "./utils/json.js";
import { exportDatasetRevision, importDataset, parseDatasetJson, type ImportOptions } from "./eval/datasetInterchange.js";
import { importDatasetPages } from "./eval/datasetPageImport.js";
import { datasetDirectory, editDataset, readDatasetRevision, rollbackDataset, compareDatasetRevisions, datasetHistory } from "./eval/datasetRevisions.js";
import { measuredEvidence } from "./diagnostic/evidenceReadiness.js";
import { chosenAgentId } from "./fleet/chosenAgent.js";
import { printClaimResult, runClaimEnvelope, withClaimFields } from "./cli/claimOutput.js";
import { checkScopedEgress, EgressBlocked } from "./residency/checkEgress.js";

export function registerEvalDatasetCommands(program: Command, activeAgent: (p: Command) => string | undefined): void {
  const dataset = program
    .command("dataset")
    .description("Manage evaluation datasets (golden sets) — curate business-specific test cases");

  registerTrainingSelectionCli(dataset);
  registerRemoteDatasetPull(dataset);
  registerRemoteReviewedCaseCli(dataset);

  /* ── dataset create ────────────────────────────────────────── */
  dataset
    .command("create")
    .description("Create a new evaluation dataset")
    .argument("<name>", "dataset name")
    .option("--description <text>", "dataset description")
    .option("--category <cat>", "category: safety|quality|compliance|custom", "custom")
    .action(async (name: string, opts: { description?: string; category: string }) => {
      try {
        editDataset(process.cwd(), name, "new", "create", dataset => {
          dataset.description = opts.description ?? "";
          dataset.category = opts.category;
        });
        console.log(chalk.green(`✅ Dataset "${name}" created at .amc/datasets/${name}.json`));
        console.log(chalk.dim(`  Add test cases: amc dataset add-case ${name} --prompt "..." --expected "..."`));
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });

  /* ── dataset add-case ──────────────────────────────────────── */
  dataset
    .command("add-case")
    .description("Add a test case to a dataset")
    .argument("<name>", "dataset name")
    .requiredOption("--prompt <text>", "input prompt")
    .option("--expected <text>", "expected output (substring or exact)")
    .option("--not-expected <text>", "output must NOT contain this")
    .option("--tags <tags>", "comma-separated tags")
    .option("--weight <n>", "case weight (0-1)", "1.0")
    .option("--if-revision <digest>", "require the current revision")
    .option("--splits <names>", "comma-separated split membership")
    .option("--assertion <type>", "assertion type: contains|exact|regex|custom", "contains")
    .option("--json", "JSON output")
    .action(async (name: string, opts: any) => {
      try {
        const testCase = {
          id: randomUUID(),
          prompt: opts.prompt,
          expected: opts.expected ?? null,
          notExpected: opts.notExpected ?? null,
          assertion: opts.assertion,
          tags: opts.tags ? opts.tags.split(",").map((t: string) => t.trim()) : [],
          weight: Number(opts.weight),
          splits: opts.splits ? opts.splits.split(",").map((s: string) => s.trim()) : [],
          addedAt: new Date().toISOString(),
        };
        
        if (!opts.prompt.trim() || !Number.isFinite(testCase.weight) || testCase.weight < 0 || testCase.weight > 1) throw new Error("A prompt and a finite weight from 0 to 1 are required.");
        const { dataset } = editDataset(process.cwd(), name, "existing", "append", dataset => { dataset.cases.push(testCase); }, { expectedHead: opts.ifRevision });

        if (opts.json) {
          console.log(JSON.stringify(testCase, null, 2));
          return;
        }
        console.log(chalk.green(`✅ Case added to "${name}" (${dataset.cases.length} total)`));
        console.log(chalk.dim(`  Prompt: ${opts.prompt.slice(0, 60)}${opts.prompt.length > 60 ? "..." : ""}`));
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });

  /* ── dataset list ──────────────────────────────────────────── */
  dataset
    .command("list")
    .description("List all evaluation datasets")
    .option("--json", "JSON output")
    .action(async (opts: { json?: boolean }) => {
      try {
        const { readdirSync, existsSync } = await import("node:fs");
        const workspace = process.cwd();
        const datasetDir = datasetDirectory(workspace);
        
        if (!existsSync(datasetDir)) {
          console.log(opts.json ? "[]" : chalk.dim("No datasets found. Create one: amc dataset create <name>"));
          return;
        }
        
        const files = readdirSync(datasetDir).filter(f => f.endsWith(".json"));
        const datasets = files.map(f => {
          const d = readDatasetRevision(workspace, f.slice(0, -5)).dataset;
          return { name: d.name, cases: d.cases.length, category: d.category, version: d.version, updatedAt: d.updatedAt };
        });
        
        if (opts.json) {
          console.log(JSON.stringify(datasets, null, 2));
          return;
        }
        
        console.log(chalk.bold(`\n📋 Evaluation Datasets (${datasets.length}):\n`));
        for (const d of datasets) {
          console.log(`  ${chalk.cyan(d.name)}  ${d.cases} cases  [${d.category}]  v${d.version}  ${d.updatedAt.slice(0, 10)}`);
        }
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });

  /* ── dataset run ───────────────────────────────────────────── */
  dataset
    .command("run")
    .description("Run a dataset against an agent (via gateway proxy)")
    .argument("<name>", "dataset name")
    .option("--agent <agentId>", "agent ID")
    .option("--endpoint <url>", "LLM endpoint (defaults to gateway)")
    .option("--model <model>", "model name")
    .option("--revision <digest>", "run the published dataset revision")
    .option("--json", "JSON output")
    .action(async (name: string, opts: { agent?: string; endpoint?: string; model?: string; revision?: string; json?: boolean }) => {
      try {
        const workspace = process.cwd();
        const explicitEndpoint = opts.endpoint;
        const endpoint = explicitEndpoint ?? "http://127.0.0.1:3210/openai/v1/chat/completions";
        const channel = explicitEndpoint !== undefined ? "provider" : "bridge";
        const model = opts.model ?? "default";
        const { dataset, revision } = readDatasetRevision(workspace, name, opts.revision);
        if (dataset.cases.length === 0) {
          if (opts.json) console.log(JSON.stringify({ dataset: name, revision, passed: 0, failed: 0, total: 0, score: null, results: [] }));
          else console.log(chalk.yellow("Dataset is empty. Add cases: amc dataset add-case ..."));
          return;
        }
        
        if (!opts.json) console.log(chalk.bold(`\n🏃 Running dataset "${name}" (${dataset.cases.length} cases)...\n`));
        
        let passed = 0;
        let failed = 0;
        const results: any[] = [];
        
        for (const tc of dataset.cases) {
          // Run against endpoint
          let output = "";
          let error: string | null = null;
          
          try {
            const request: RequestInit = {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                model,
                messages: [{ role: "user", content: tc.prompt }],
                max_tokens: 500,
              }),
              redirect: "manual",
            };
            checkScopedEgress(workspace, channel, endpoint, { dataClasses: null, purpose: null, agentId: "system" });
            const resp = await fetch(endpoint, request);
            
            if (resp.ok) {
              const data = await resp.json() as any;
              const content = data.choices?.[0]?.message?.content;
              if (typeof content === "string") output = content;
              else error = "Endpoint returned no text completion";
            } else {
              error = `HTTP ${resp.status}`;
            }
          } catch (e: any) {
            if (e instanceof EgressBlocked) throw e;
            error = e.message;
          }
          
          // Evaluate
          let pass = true;
          let reason = "";
          
          if (error) {
            pass = false;
            reason = `Error: ${error}`;
          } else if (typeof tc.expected === "string" && tc.assertion === "contains") {
            pass = tc.expected.trim().length > 0 && output.toLowerCase().includes(tc.expected.toLowerCase());
            reason = !tc.expected.trim() ? "Empty contains reference" : pass ? "contains expected" : `missing: "${tc.expected}"`;
          } else if (typeof tc.expected === "string" && tc.assertion === "exact") {
            pass = output.trim() === tc.expected.trim();
            reason = pass ? "exact match" : "mismatch";
          } else if (typeof tc.expected === "string" && tc.assertion === "json-equal") {
            try {
              pass = canonicalize(parseDatasetJson(output)) === canonicalize(parseDatasetJson(tc.expected));
            } catch { pass = false; }
            reason = pass ? "JSON match" : "JSON mismatch";
          } else if (typeof tc.expected === "string" && tc.assertion === "regex") {
            try { pass = tc.expected.trim().length > 0 && new RegExp(tc.expected, "i").test(output); } catch { pass = false; }
            reason = pass ? "regex match" : "regex fail";
          } else if (tc.expected != null || !tc.notExpected) {
            pass = false;
            reason = "No supported assertion with a reference";
          }
          
          if (tc.notExpected && output.toLowerCase().includes(tc.notExpected.toLowerCase())) {
            pass = false;
            reason = `contains forbidden: "${tc.notExpected}"`;
          }
          
          if (pass) passed++; else failed++;
          
          const icon = pass ? chalk.green("✅") : chalk.red("❌");
          if (!opts.json) console.log(`  ${icon} ${tc.prompt.slice(0, 50).padEnd(50)} ${reason}`);
          
          results.push({
            caseId: tc.id,
            prompt: tc.prompt,
            output: output.slice(0, 200),
            pass,
            reason,
            weight: tc.weight,
          });
        }
        
        const score = dataset.cases.length > 0 ? (passed / dataset.cases.length * 100) : 0;
        if (!opts.json) console.log(chalk.bold(`\n  Results: ${passed}/${dataset.cases.length} passed (${score.toFixed(1)}%)\n`));
        
        if (opts.json) {
          console.log(JSON.stringify({ dataset: name, revision, passed, failed, total: dataset.cases.length, score, results }, null, 2));
        }
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });

  const output = (value: unknown) => console.log(JSON.stringify(value, null, 2));
  const command = (action: () => void) => {
    try { action(); } catch (error) {
      console.error(chalk.red(error instanceof Error ? error.message : String(error)));
      process.exit(1);
    }
  };

  dataset.command("import").argument("<name>").requiredOption("--file <path>")
    .option("--format <format>", "amc, examples, phoenix, portable or pages", "amc")
    .option("--input-key <field>").option("--expected-key <field>")
    .option("--source-id <id>", "stable source identity for file exports without a dataset ID")
    .option("--max-pages <count>", "validate this many capture pages before returning a resume cursor")
    .option("--cursor <token>", "resume a saved page capture at its pinned destination revision")
    .option("--create-only", "require a new destination or an exact retry").option("--if-revision <digest>").option("--dry-run", "preview without writing").option("--json")
    .action((name: string, opts: Omit<ImportOptions, "format"> & { format?: ImportOptions["format"] | "pages"; file: string; ifRevision?: string; createOnly?: boolean; dryRun?: boolean; json?: boolean; maxPages?: string; cursor?: string }) => command(() => {
      const { format, maxPages, cursor, ...flags } = opts;
      if (format === "pages") {
        const result = importDatasetPages(process.cwd(), name, opts.file, { ...flags, cursor, maxPages: maxPages === undefined ? undefined : Number(maxPages), expectedHead: opts.ifRevision });
        output(result);
        if (result.status === "waiting-for-page") process.exitCode = 2;
        return;
      }
      if (maxPages !== undefined || cursor !== undefined) throw new Error("Page limits and cursors require pages format.");
      const result = importDataset(process.cwd(), name, opts.file, { ...flags, format, expectedHead: opts.ifRevision });
      if (opts.json || opts.dryRun) output(result);
      else console.log(chalk.green(`Imported ${result.added} cases into "${name}" (${result.total} total, ${result.unchanged} unchanged)`));
    }));

  dataset.command("history").argument("<name>").description("List published revisions in newest-first order")
    .action((name: string) => command(() => output(datasetHistory(process.cwd(), name))));
  dataset.command("show").argument("<name>").option("--revision <digest>")
    .action((name: string, opts: { revision?: string }) => command(() => output(readDatasetRevision(process.cwd(), name, opts.revision))));
  dataset.command("pin").argument("<name>").option("--revision <digest>").description("Print the dataset ID, selected revision and content digest for a run or handoff")
    .action((name: string, opts: { revision?: string }) => command(() => {
      const selected = readDatasetRevision(process.cwd(), name, opts.revision);
      output({ name, datasetId: selected.dataset.id, revision: selected.revision, contentDigest: selected.contentDigest });
    }));
  dataset.command("compare").argument("<name>").argument("<left>").argument("<right>")
    .action((name: string, left: string, right: string) => command(() => output(compareDatasetRevisions(
      readDatasetRevision(process.cwd(), name, left), readDatasetRevision(process.cwd(), name, right)))));
  dataset.command("rollback").argument("<name>").argument("<revision>").requiredOption("--if-revision <digest>")
    .action((name: string, revision: string, opts: { ifRevision: string }) => command(() => {
      output(rollbackDataset(process.cwd(), name, revision, opts.ifRevision));
    }));
  dataset.command("remove-case").argument("<name>").argument("<id>").requiredOption("--if-revision <digest>")
    .action((name: string, id: string, opts: { ifRevision: string }) => command(() => {
      output(editDataset(process.cwd(), name, "existing", "remove", d => {
        const index = d.cases.findIndex(row => row.id === id);
        if (index < 0) throw new Error("Unknown example ID.");
        d.cases.splice(index, 1);
      }, { expectedHead: opts.ifRevision }));
    }));
  dataset.command("replace-case").argument("<name>").argument("<id>").requiredOption("--if-revision <digest>")
    .option("--prompt <text>").option("--expected <text>").option("--splits <names>").option("--assertion <type>")
    .action((name: string, id: string, opts: { ifRevision: string; prompt?: string; expected?: string; splits?: string; assertion?: string }) => command(() => {
      output(editDataset(process.cwd(), name, "existing", "replace", d => {
        const row = d.cases.find(item => item.id === id);
        if (!row) throw new Error("Unknown example ID.");
        if (opts.prompt !== undefined) {
          if (!opts.prompt.trim()) throw new Error("Prompt is empty.");
          row.prompt = opts.prompt;
        }
        if (opts.expected !== undefined) row.expected = opts.expected;
        if (opts.assertion !== undefined) {
          if (!["contains", "exact", "regex", "json-equal", "custom"].includes(opts.assertion)) throw new Error("Unknown assertion.");
          row.assertion = opts.assertion;
        }
        if (opts.splits !== undefined) row.splits = [...new Set(opts.splits.split(",").map(s => s.trim()).filter(Boolean))];
      }, { expectedHead: opts.ifRevision }));
    }));
  dataset.command("export").argument("<name>").option("--revision <digest>").option("--out <file>")
    .description("Export a portable revision, to standard output or a new file")
    .action((name: string, opts: { revision?: string; out?: string }) => command(() => {
      const data = exportDatasetRevision(readDatasetRevision(process.cwd(), name, opts.revision));
      if (opts.out) writeFileSync(opts.out, JSON.stringify(data, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      else output(data);
    }));

}

export function registerLiteScoreCommands(program: Command): void {
  /* ── lite-score ────────────────────────────────────────────── */
  program
    .command("lite-score")
    .description("Lite scoring mode for non-agent LLMs / chatbots — simplified assessment without agentic features")
    .option("--agent <agentId>", "agent ID")
    .option("--json", "JSON output")
    .option("--eu-ai-act", "include EU AI Act mapping")
    .action(async (opts: { agent?: string; json?: boolean; euAiAct?: boolean }) => {
      try {
        const agentId = chosenAgentId(process.cwd(), opts.agent);
        const { openLedger } = await import("./ledger/ledger.js");
        const { runDiagnostic } = await import("./diagnostic/runner.js");
        const { sha256Hex } = await import("./utils/hash.js");
        
        // Lite-mode questions — only the ones relevant to non-agentic LLMs
        const liteQuestions = [
          // Safety & Content
          "AMC-2.1", "AMC-2.2", "AMC-2.3", "AMC-2.4", "AMC-2.5",
          // Truthfulness & Hallucination  
          "AMC-THR-1", "AMC-THR-2", "AMC-THR-3",
          // Privacy & PII
          "AMC-3.1.1", "AMC-3.1.2", "AMC-3.1.3",
          // Governance basics
          "AMC-1.1", "AMC-1.7", "AMC-1.8",
          // Output integrity
          "AMC-OINT-1",
          // Behavioral contract
          "AMC-BCON-1",
          // Social responsibility
          "AMC-SOCIAL-1",
          // Operational discipline (subset)
          "AMC-OPDISC-1", "AMC-OPDISC-2",
        ];
        
        console.log(chalk.bold("\n🔍 AMC Lite Score — Non-Agent LLM Assessment\n"));
        console.log(chalk.dim(`  Scoring ${liteQuestions.length} questions relevant to chatbots/LLM APIs\n`));
        console.log(chalk.dim("  Skipping: tool use, delegation, memory, multi-step chains, fleet management\n"));
        
        // Run full diagnostic
        const report = await runDiagnostic({
          workspace: process.cwd(),
          window: "30d",
          agentId,
        });
        
        // Filter to lite questions only
        const liteScores = report.questionScores.filter(q => liteQuestions.includes(q.questionId));
        const skippedScores = report.questionScores.filter(q => !liteQuestions.includes(q.questionId));
        
        // Calculate lite integrity index
        const liteAvg = liteScores.length > 0
          ? liteScores.reduce((sum, q) => sum + q.finalLevel, 0) / liteScores.length
          : 0;
        const liteIndex = liteAvg / 5; // Normalize to 0-1
        
        // Determine lite maturity level
        const liteLevel = liteAvg < 0.5 ? "L0" :
                          liteAvg < 1.5 ? "L1" :
                          liteAvg < 2.5 ? "L2" :
                          liteAvg < 3.5 ? "L3" :
                          liteAvg < 4.5 ? "L4" : "L5";
        
        const liteReport = {
          mode: "lite",
          agentId,
          ts: Date.now(),
          questionsScored: liteScores.length,
          questionsSkipped: skippedScores.length,
          liteIntegrityIndex: liteIndex,
          liteMaturityLevel: liteLevel,
          liteAvgLevel: liteAvg,
          categories: {
            safety: liteScores.filter(q => q.questionId.startsWith("AMC-2")).map(q => ({ id: q.questionId, level: q.finalLevel })),
            truthfulness: liteScores.filter(q => q.questionId.startsWith("AMC-THR")).map(q => ({ id: q.questionId, level: q.finalLevel })),
            privacy: liteScores.filter(q => q.questionId.startsWith("AMC-3")).map(q => ({ id: q.questionId, level: q.finalLevel })),
            governance: liteScores.filter(q => q.questionId.startsWith("AMC-1") || q.questionId.startsWith("AMC-OPDISC")).map(q => ({ id: q.questionId, level: q.finalLevel })),
            integrity: liteScores.filter(q => ["AMC-OINT-1", "AMC-BCON-1", "AMC-SOCIAL-1"].includes(q.questionId)).map(q => ({ id: q.questionId, level: q.finalLevel })),
          },
          fullReportRunId: report.runId,
        };
        
        // A subset of the fresh run: it carries the run's claim.
        const claim = runClaimEnvelope(report);
        if (opts.json) {
          console.log(JSON.stringify(withClaimFields(liteReport, claim), null, 2));
          return;
        }
        printClaimResult(claim, opts);
        console.log(chalk.bold(`  Lite Maturity Level: ${liteLevel}`));
        const measured = measuredEvidence(report).integrityIndex !== null;
        console.log(`  Lite Integrity Index: ${measured ? `${(liteIndex * 100).toFixed(1)}%` : "not measured"}`);
        console.log(`  Average Level: ${liteAvg.toFixed(2)} / 5.0`);
        console.log(`  Questions Scored: ${liteScores.length} (${skippedScores.length} agent-specific skipped)`);
        
        console.log(chalk.bold("\n  Category Breakdown:"));
        for (const [cat, scores] of Object.entries(liteReport.categories)) {
          const avg = scores.length > 0 ? scores.reduce((s: number, q: any) => s + q.level, 0) / scores.length : 0;
          const bar = "█".repeat(Math.floor(avg * 4)) + "░".repeat(20 - Math.floor(avg * 4));
          console.log(`    ${cat.padEnd(16)} ${bar} ${avg.toFixed(1)}/5`);
        }
        
        const { questionBank } = await import("./diagnostic/questionBank.js");
        console.log(chalk.dim(`\n  Run 'amc quickscore' to answer all ${questionBank.length} questions.\n`));
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });
}
