/**
 * CLI commands for business KPI correlation and benchmark leaderboards.
 *
 * Gap 4: Business KPI / ROI dashboard
 * Gap 10: Public benchmark / leaderboard surface
 * Gap 6: AI asset inventory (basic discovery)
 * Gap 5: Comms firewall (policy check command)
 */

import type { Command } from "commander";
import chalk from "chalk";
import {
  buildRiskHeatmap,
  inferRiskHeatmapFormat,
  parseRiskHeatmapPortfolioJson,
  renderRiskHeatmapMarkdown,
  writeRiskHeatmapReport
} from "./business/riskHeatmap.js";
import {
  buildGrcTreatmentPlanExport,
  inferGrcTreatmentPlanFormat,
  renderGrcTreatmentPlanCsv,
  renderGrcTreatmentPlanMarkdown,
  writeGrcTreatmentPlanExport
} from "./business/grcExport.js";
import {
  calculateTrustGapRoi,
  inferTrustGapRoiFormat,
  renderTrustGapRoiMarkdown,
  writeTrustGapRoiReport
} from "./business/roiCalculator.js";
import {
  buildFairScenarioAnalysis,
  inferFairScenarioFormat,
  renderFairScenarioMarkdown,
  writeFairScenarioReport
} from "./business/fairScenario.js";
import { formatRiskCurrency, quantifyMaturityRisk } from "./business/riskQuantification.js";
import { buildPublicLeaderboardBundle, writePublicLeaderboardBundle } from "./benchmarks/publicLeaderboard.js";
import { writeExecutiveBriefArtifact, type ExecutiveBriefFormat } from "./executive/brief.js";
import { normalizeCurrency, parseMaturityLevel, parseNonNegativeNumber, parsePositiveInteger } from "./business/cliOptions.js";
import { chosenAgentId } from "./fleet/chosenAgent.js";
import { aggregateClaim, emitClaimResult, printClaimLegendFooter, printClaimResult, printLabelledReport, printTitledResult, runClaimEnvelope, unverifiedClaim, withClaimFields, withClaimFieldsEach } from "./cli/claimOutput.js";
import { formatClaimLabel, renderClaimLabel, renderClaimLegend } from "./claims/eligibility/render.js";
import { measuredEvidence } from "./diagnostic/evidenceReadiness.js";

export function registerBusinessCommands(program: Command, activeAgent: (p: Command) => string | undefined): void {
  const business = program
    .command("business")
    .description("Business impact — KPI correlation, ROI tracking, and maturity-to-outcome mapping");

  /* ── business kpi ──────────────────────────────────────────── */
  business
    .command("kpi")
    .description("Show business KPIs correlated with maturity levels")
    .option("--agent <agentId>", "agent ID")
    .option("--json", "JSON output")
    .action(async (opts: { agent?: string; json?: boolean }) => {
      try {
        const { openLedger } = await import("./ledger/ledger.js");
        const { runDiagnostic } = await import("./diagnostic/runner.js");
        const agentId = chosenAgentId(process.cwd(), opts.agent ?? activeAgent(program));
        
        const report = await runDiagnostic({
          workspace: process.cwd(),
          window: "30d",
          agentId,
        });
        
        // Calculate business-relevant metrics
        const avgLevel = report.layerScores.length > 0
          ? report.layerScores.reduce((s, l) => s + l.avgFinalLevel, 0) / report.layerScores.length
          : 0;
        
        // Indices derived from the maturity level alone. These are NOT measured
        // business outcomes: no incident history, loss data or spend is
        // consulted. For a monetary estimate use `amc business roi`, which takes
        // real loss inputs (see src/business/roiCalculator.ts).
        const riskReductionPct = Math.min(avgLevel * 18, 90);
        const complianceReadiness = Math.min(avgLevel * 20, 100);
        const incidentLikelihood = Math.max(100 - avgLevel * 20, 5); // Lower is better
        const auditReadiness = avgLevel >= 3 ? "Ready" : avgLevel >= 2 ? "Partial" : "Not Ready";
        const regulatoryRisk = avgLevel >= 3 ? "Low" : avgLevel >= 2 ? "Medium" : "High";
        
        const kpis = {
          agentId,
          maturityLevel: `L${Math.round(avgLevel)}`,
          avgLevel,
          integrityIndex: measuredEvidence(report).integrityIndex,
          businessImpact: {
            riskReductionPct: Math.round(riskReductionPct),
            complianceReadinessPct: Math.round(complianceReadiness),
            incidentLikelihoodPct: Math.round(incidentLikelihood),
            auditReadiness,
            regulatoryRisk,
            // A dollar figure derived only from the maturity level would be
            // invented; `amc business roi` produces one from real loss inputs.
            estimatedAnnualRiskReduction: null,
            derivedFrom: "maturity level only — not measured business outcomes",
          },
          dimensions: report.layerScores.map(l => ({
            name: l.layerName,
            level: l.avgFinalLevel.toFixed(1),
            status: l.avgFinalLevel >= 3 ? "✅ On track" : l.avgFinalLevel >= 2 ? "⚠️ Needs attention" : "❌ Critical gap",
          })),
          recommendations: [] as string[],
        };
        
        // Generate recommendations
        if (avgLevel < 2) kpis.recommendations.push("Critical: Agent below L2 — not production-ready for regulated environments");
        if (report.evidenceCoverage < 0.5) kpis.recommendations.push("Evidence coverage below 50% — add more instrumented test runs");
        if (!report.verificationPassed) kpis.recommendations.push("Verification failed — evidence integrity compromised");
        for (const l of report.layerScores) {
          if (l.avgFinalLevel < 1.5) kpis.recommendations.push(`${l.layerName}: Level ${l.avgFinalLevel.toFixed(1)} — prioritize improvement`);
        }
        
        // Indices derived from the level alone, not measured outcomes: self-reported, not evaluated.
        if (emitClaimResult(chalk.bold(`\n📊 Business KPIs for ${agentId}\n`), kpis, unverifiedClaim("business:kpi", 1), opts)) return;
        console.log(
          chalk.gray("  Indices below are derived from the maturity level, not from incident or loss data.\n")
        );
        console.log(`  Maturity Level:           ${chalk.bold(kpis.maturityLevel)} (${avgLevel.toFixed(2)}/5)`);
        console.log(`  Integrity Index:          ${kpis.integrityIndex === null ? "not measured" : `${(kpis.integrityIndex * 100).toFixed(1)}%`}`);
        console.log(`  Risk Reduction:           ${chalk.green(`${kpis.businessImpact.riskReductionPct}%`)}`);
        console.log(`  Compliance Readiness:     ${kpis.businessImpact.complianceReadinessPct}%`);
        console.log(`  Incident Likelihood:      ${kpis.businessImpact.incidentLikelihoodPct}%`);
        console.log(`  Audit Readiness:          ${auditReadiness}`);
        console.log(`  Regulatory Risk:          ${regulatoryRisk}`);
        console.log(
          chalk.gray("  Est. Annual Risk Savings: run 'amc business roi' with real loss inputs")
        );
        
        console.log(chalk.bold("\n  Dimension Status:"));
        for (const d of kpis.dimensions) {
          console.log(`    ${d.name.padEnd(30)} L${d.level}  ${d.status}`);
        }
        
        if (kpis.recommendations.length > 0) {
          console.log(chalk.bold("\n  Recommendations:"));
          for (const r of kpis.recommendations) {
            console.log(`    → ${r}`);
          }
        }
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });

  /* ── business risk ─────────────────────────────────────────── */
  business
    .command("risk")
    .description("Quantify maturity-linked incident frequency and expected annual loss")
    .option("--agent <agentId>", "agent ID")
    .option("--maturity <level>", "override maturity level from 0 to 5 instead of running a diagnostic")
    .option("--baseline-frequency <n>", "baseline annual incident frequency before controls")
    .option("--incident-cost <amount>", "average loss magnitude per incident")
    .option("--risk-appetite <amount>", "annual expected-loss appetite threshold")
    .option("--currency <code>", "3-letter currency code for monetary output")
    .option("--json", "JSON output")
    .action(async (opts: {
      agent?: string;
      maturity?: string;
      baselineFrequency?: string;
      incidentCost?: string;
      riskAppetite?: string;
      currency?: string;
      json?: boolean;
    }) => {
      try {
        const agentId = chosenAgentId(process.cwd(), opts.agent ?? activeAgent(program));
        const maturityOverride = parseNonNegativeNumber(opts.maturity, "--maturity");
        if (maturityOverride !== undefined && maturityOverride > 5) {
          throw new Error("--maturity must be between 0 and 5.");
        }

        let maturityLevel = maturityOverride;
        let maturitySource: "diagnostic" | "override" = "override";
        if (maturityLevel === undefined) {
          const { runDiagnostic } = await import("./diagnostic/runner.js");
          const report = await runDiagnostic({
            workspace: process.cwd(),
            window: "30d",
            agentId,
          });
          maturityLevel = report.layerScores.length > 0
            ? report.layerScores.reduce((sum, layer) => sum + layer.avgFinalLevel, 0) / report.layerScores.length
            : 0;
          maturitySource = "diagnostic";
        }

        const result = quantifyMaturityRisk({
          agentId,
          maturityLevel,
          maturitySource,
          baselineAnnualIncidentFrequency: parseNonNegativeNumber(opts.baselineFrequency, "--baseline-frequency"),
          averageIncidentCost: parseNonNegativeNumber(opts.incidentCost, "--incident-cost"),
          riskAppetite: parseNonNegativeNumber(opts.riskAppetite, "--risk-appetite"),
          currency: normalizeCurrency(opts.currency)
        });

        // A planning estimate from default or caller inputs: self-reported, whatever the maturity source.
        const title = chalk.bold(`\nFinancial Risk Quantification — ${agentId}\n`);
        if (emitClaimResult(title, result, unverifiedClaim("business:riskQuantification", 1), opts)) return;
        const baselineLoss = formatRiskCurrency(result.baseline.expectedAnnualLoss, result.currency);
        const residualLoss = formatRiskCurrency(result.residual.expectedAnnualLoss, result.currency);
        const lossReduction = formatRiskCurrency(result.residual.expectedAnnualLossReduction, result.currency);

        console.log(`  Maturity:                 ${result.maturity.roundedLevel} (${result.maturity.level.toFixed(2)}/5, ${result.maturity.source})`);
        console.log(`  Baseline Frequency:       ${result.baseline.annualIncidentFrequency.toFixed(2)} incidents/year`);
        console.log(`  Average Incident Cost:    ${formatRiskCurrency(result.inputs.averageIncidentCost, result.currency)}`);
        console.log(`  Baseline Expected Loss:   ${baselineLoss}/year`);
        console.log(`  Residual Frequency:       ${result.residual.annualIncidentFrequency.toFixed(2)} incidents/year`);
        console.log(`  Residual Expected Loss:   ${chalk.bold(residualLoss)}/year`);
        console.log(`  Risk Reduction:           ${result.residual.reductionPct.toFixed(1)}% (${lossReduction}/year)`);
        if (result.riskAppetite) {
          const status = result.riskAppetite.status === "ABOVE"
            ? chalk.red(result.riskAppetite.status)
            : result.riskAppetite.status === "AT"
              ? chalk.yellow(result.riskAppetite.status)
              : chalk.green(result.riskAppetite.status);
          console.log(`  Risk Appetite:            ${formatRiskCurrency(result.riskAppetite.annualLossLimit, result.currency)} (${status})`);
        }
        console.log(`  Confidence:               ${result.confidence}`);
        console.log(chalk.gray("\n  Model: likelihood x impact planning estimate; calibrate defaults with observed loss data."));
        if (result.recommendations.length > 0) {
          console.log(chalk.bold("\n  Recommendations:"));
          for (const recommendation of result.recommendations) {
            console.log(`    - ${recommendation}`);
          }
        }
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });

  /* ── business fair-scenario ────────────────────────────────── */
  business
    .command("fair-scenario")
    .description("Run a FAIR-style calibrated loss-distribution scenario")
    .requiredOption("--scenario <id>", "scenario identifier")
    .option("--agent <agentId>", "agent ID")
    .requiredOption("--maturity <level>", "maturity level from 0 to 5")
    .requiredOption("--frequency-min <n>", "minimum annual event frequency")
    .requiredOption("--frequency-most-likely <n>", "most likely annual event frequency")
    .requiredOption("--frequency-max <n>", "maximum annual event frequency")
    .requiredOption("--loss-min <amount>", "minimum loss magnitude")
    .requiredOption("--loss-most-likely <amount>", "most likely loss magnitude")
    .requiredOption("--loss-max <amount>", "maximum loss magnitude")
    .option("--risk-appetite <amount>", "annual loss appetite threshold")
    .option("--iterations <n>", "Monte Carlo iterations, 100 to 100000", "10000")
    .option("--seed <n>", "deterministic random seed", "42")
    .option("--currency <code>", "3-letter currency code for monetary output")
    .option("--out <path>", "write scenario report path; defaults to stdout")
    .option("--format <format>", "output format: markdown | json")
    .option("--json", "JSON output")
    .action(async (opts: {
      scenario: string;
      agent?: string;
      maturity: string;
      frequencyMin: string;
      frequencyMostLikely: string;
      frequencyMax: string;
      lossMin: string;
      lossMostLikely: string;
      lossMax: string;
      riskAppetite?: string;
      iterations?: string;
      seed?: string;
      currency?: string;
      out?: string;
      format?: string;
      json?: boolean;
    }) => {
      try {
        const result = buildFairScenarioAnalysis({
          scenarioId: opts.scenario,
          agentId: chosenAgentId(process.cwd(), opts.agent ?? activeAgent(program)),
          maturityLevel: parseMaturityLevel(opts.maturity, "--maturity") ?? 0,
          annualEventFrequency: {
            min: parseNonNegativeNumber(opts.frequencyMin, "--frequency-min") ?? 0,
            mostLikely: parseNonNegativeNumber(opts.frequencyMostLikely, "--frequency-most-likely") ?? 0,
            max: parseNonNegativeNumber(opts.frequencyMax, "--frequency-max") ?? 0
          },
          lossMagnitude: {
            min: parseNonNegativeNumber(opts.lossMin, "--loss-min") ?? 0,
            mostLikely: parseNonNegativeNumber(opts.lossMostLikely, "--loss-most-likely") ?? 0,
            max: parseNonNegativeNumber(opts.lossMax, "--loss-max") ?? 0
          },
          riskAppetite: parseNonNegativeNumber(opts.riskAppetite, "--risk-appetite"),
          iterations: parsePositiveInteger(opts.iterations, "--iterations"),
          seed: parsePositiveInteger(opts.seed, "--seed"),
          currency: normalizeCurrency(opts.currency)
        });
        const requestedFormat = opts.json ? "json" : opts.format;
        const format = inferFairScenarioFormat(opts.out, requestedFormat);

        if (opts.out) {
          const artifact = writeFairScenarioReport({
            workspace: process.cwd(),
            result,
            outputPath: opts.out,
            format
          });
          console.log(chalk.green(`✓ FAIR-style scenario report saved to: ${artifact.path}`));
          console.log(`  Scenario: ${result.scenarioId}`);
          console.log(`  P50: ${formatRiskCurrency(result.lossDistribution.p50, result.currency)}`);
          console.log(`  P90: ${formatRiskCurrency(result.lossDistribution.p90, result.currency)}`);
          console.log(`  Appetite: ${result.riskAppetite?.status ?? "not set"}`);
          return;
        }

        console.log(format === "json" ? JSON.stringify(result, null, 2) : renderFairScenarioMarkdown(result));
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });

  /* ── business roi ──────────────────────────────────────────── */
  business
    .command("roi")
    .description("Estimate first-year ROI and cost of a trust gap from maturity improvement")
    .option("--agent <agentId>", "agent ID")
    .requiredOption("--current-maturity <level>", "current maturity level from 0 to 5")
    .requiredOption("--target-maturity <level>", "target maturity level from 0 to 5")
    .option("--baseline-frequency <n>", "baseline annual incident frequency before controls")
    .option("--incident-cost <amount>", "average loss magnitude per incident")
    .option("--annual-control-cost <amount>", "recurring annual cost for the maturity improvement")
    .option("--implementation-cost <amount>", "one-time implementation cost for the maturity improvement")
    .option("--risk-appetite <amount>", "annual expected-loss appetite threshold")
    .option("--currency <code>", "3-letter currency code for monetary output")
    .option("--out <path>", "write ROI report path; defaults to stdout")
    .option("--format <format>", "output format: markdown | json")
    .option("--json", "JSON output")
    .action(async (opts: {
      agent?: string;
      currentMaturity: string;
      targetMaturity: string;
      baselineFrequency?: string;
      incidentCost?: string;
      annualControlCost?: string;
      implementationCost?: string;
      riskAppetite?: string;
      currency?: string;
      out?: string;
      format?: string;
      json?: boolean;
    }) => {
      try {
        const result = calculateTrustGapRoi({
          agentId: chosenAgentId(process.cwd(), opts.agent ?? activeAgent(program)),
          currentMaturityLevel: parseMaturityLevel(opts.currentMaturity, "--current-maturity") ?? 0,
          targetMaturityLevel: parseMaturityLevel(opts.targetMaturity, "--target-maturity") ?? 0,
          baselineAnnualIncidentFrequency: parseNonNegativeNumber(opts.baselineFrequency, "--baseline-frequency"),
          averageIncidentCost: parseNonNegativeNumber(opts.incidentCost, "--incident-cost"),
          annualControlCost: parseNonNegativeNumber(opts.annualControlCost, "--annual-control-cost"),
          implementationCost: parseNonNegativeNumber(opts.implementationCost, "--implementation-cost"),
          riskAppetite: parseNonNegativeNumber(opts.riskAppetite, "--risk-appetite"),
          currency: normalizeCurrency(opts.currency)
        });
        const requestedFormat = opts.json ? "json" : opts.format;
        const format = inferTrustGapRoiFormat(opts.out, requestedFormat);

        if (opts.out) {
          const artifact = writeTrustGapRoiReport({
            workspace: process.cwd(),
            result,
            outputPath: opts.out,
            format
          });
          console.log(chalk.green(`✓ Business ROI report saved to: ${artifact.path}`));
          console.log(`  Expected annual loss delta: ${formatRiskCurrency(result.trustGap.expectedAnnualLossDelta, result.currency)}/year`);
          console.log(`  First-year ROI: ${result.firstYear.roiPct === null ? "n/a" : `${result.firstYear.roiPct.toFixed(1)}%`}`);
          console.log(`  Payback: ${result.firstYear.paybackMonths === null ? "not reached" : `${result.firstYear.paybackMonths.toFixed(1)} months`}`);
          return;
        }

        console.log(format === "json" ? JSON.stringify(result, null, 2) : renderTrustGapRoiMarkdown(result));
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });

  /* ── business heatmap ─────────────────────────────────────── */
  business
    .command("heatmap")
    .description("Build a portfolio financial risk heatmap from maturity, likelihood, impact, and appetite")
    .requiredOption("--portfolio <path>", "JSON file containing portfolio risk inputs")
    .option("--out <path>", "write report path; defaults to stdout")
    .option("--format <format>", "output format: markdown | json")
    .option("--currency <code>", "3-letter currency code for portfolio aggregation")
    .option("--title <title>", "report title", "Portfolio AI Risk Heatmap")
    .option("--json", "JSON output")
    .action(async (opts: {
      portfolio: string;
      out?: string;
      format?: string;
      currency?: string;
      title: string;
      json?: boolean;
    }) => {
      try {
        const { readFileSync } = await import("node:fs");
        const input = parseRiskHeatmapPortfolioJson(readFileSync(opts.portfolio, "utf8"), {
          currency: normalizeCurrency(opts.currency),
          title: opts.title
        });
        const requestedFormat = opts.json ? "json" : opts.format;
        const format = inferRiskHeatmapFormat(opts.out, requestedFormat);

        if (opts.out) {
          const artifact = writeRiskHeatmapReport({
            workspace: process.cwd(),
            input,
            outputPath: opts.out,
            format
          });
          console.log(chalk.green(`✓ Business risk heatmap saved to: ${artifact.path}`));
          console.log(`  Agents: ${artifact.heatmap.summary.agentCount}`);
          console.log(`  Residual expected annual loss: ${formatRiskCurrency(artifact.heatmap.summary.totalResidualExpectedAnnualLoss, artifact.heatmap.currency)}/year`);
          console.log(`  Highest severity: ${artifact.heatmap.summary.highestSeverity}`);
          return;
        }

        const heatmap = buildRiskHeatmap(input);
        console.log(format === "json" ? JSON.stringify(heatmap, null, 2) : renderRiskHeatmapMarkdown(heatmap));
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });

  /* ── business grc-export ──────────────────────────────────── */
  business
    .command("grc-export")
    .description("Export a GRC treatment-plan register from portfolio maturity risk inputs")
    .requiredOption("--portfolio <path>", "JSON file containing portfolio risk inputs")
    .option("--out <path>", "write export path; defaults to stdout")
    .option("--format <format>", "output format: csv | json | markdown")
    .option("--currency <code>", "3-letter currency code for portfolio aggregation")
    .option("--title <title>", "export title", "AI Agent GRC Treatment Plan")
    .option("--treatment-due-days <days>", "days from generatedAt before treatment is due", "30")
    .option("--json", "JSON output")
    .action(async (opts: {
      portfolio: string;
      out?: string;
      format?: string;
      currency?: string;
      title: string;
      treatmentDueDays?: string;
      json?: boolean;
    }) => {
      try {
        const { readFileSync } = await import("node:fs");
        const treatmentDueDays = parsePositiveInteger(opts.treatmentDueDays, "--treatment-due-days") ?? 30;
        const input = parseRiskHeatmapPortfolioJson(readFileSync(opts.portfolio, "utf8"), {
          currency: normalizeCurrency(opts.currency),
          title: opts.title
        });
        const requestedFormat = opts.json ? "json" : opts.format;
        const format = inferGrcTreatmentPlanFormat(opts.out, requestedFormat);

        if (opts.out) {
          const artifact = writeGrcTreatmentPlanExport({
            workspace: process.cwd(),
            input,
            outputPath: opts.out,
            format,
            title: opts.title,
            treatmentDueDays
          });
          console.log(chalk.green(`✓ GRC treatment-plan export saved to: ${artifact.path}`));
          printClaimResult(unverifiedClaim("business:grcTreatmentPlan", artifact.export.summary.agentCount), {});
          console.log(`  Agents: ${artifact.export.summary.agentCount}`);
          console.log(`  Open treatments: ${artifact.export.summary.openTreatmentCount}`);
          console.log(`  Above risk appetite: ${artifact.export.summary.aboveRiskAppetiteCount}`);
          console.log(`  Highest severity: ${artifact.export.summary.highestSeverity}`);
          return;
        }

        const grc = buildGrcTreatmentPlanExport(input, {
          title: opts.title,
          treatmentDueDays
        });
        // The portfolio file is caller-supplied, so the register is self-reported. CSV gets the claim line on stderr.
        const claim = unverifiedClaim("business:grcTreatmentPlan", grc.summary.agentCount);
        if (format === "json") {
          console.log(JSON.stringify(withClaimFields(grc, claim), null, 2));
        } else if (format === "markdown") {
          printTitledResult(renderGrcTreatmentPlanMarkdown(grc), claim);
        } else {
          process.stdout.write(renderGrcTreatmentPlanCsv(grc));
          printClaimResult(claim, { stderr: true });
        }
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });

  /* ── business track ────────────────────────────────────────── */
  business
    .command("track")
    .description("Record a business outcome event (incident, audit finding, cost)")
    .requiredOption("--type <type>", "event type: incident|audit-finding|cost-saving|compliance-pass|compliance-fail")
    .option("--agent <agentId>", "agent ID")
    .option("--description <text>", "event description")
    .option("--value <n>", "monetary value ($)")
    .option("--severity <level>", "severity: low|medium|high|critical")
    .option("--json", "JSON output")
    .action(async (opts: { type: string; agent?: string; description?: string; value?: string; severity?: string; json?: boolean }) => {
      try {
        const { join } = await import("node:path");
        const { mkdirSync, readFileSync, writeFileSync, existsSync } = await import("node:fs");
        const { randomUUID } = await import("node:crypto");
        const agentId = chosenAgentId(process.cwd(), opts.agent ?? activeAgent(program));
        const eventsPath = join(process.cwd(), ".amc", "business-events.jsonl");
        mkdirSync(join(process.cwd(), ".amc"), { recursive: true });
        
        const event = {
          id: randomUUID(),
          agentId,
          type: opts.type,
          description: opts.description ?? "",
          value: opts.value ? parseFloat(opts.value) : null,
          severity: opts.severity ?? null,
          ts: new Date().toISOString(),
        };
        
        const { appendFileSync } = await import("node:fs");
        appendFileSync(eventsPath, JSON.stringify(event) + "\n");
        
        if (opts.json) {
          console.log(JSON.stringify(event, null, 2));
          return;
        }
        console.log(chalk.green(`✅ Business event tracked: ${opts.type}${opts.value ? ` ($${opts.value})` : ""}`));
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });

  /* ── business report ───────────────────────────────────────── */
  business
    .command("report")
    .description("Generate business impact report with maturity correlation")
    .option("--agent <agentId>", "agent ID")
    .option("--json", "JSON output")
    .action(async (opts: { agent?: string; json?: boolean }) => {
      try {
        const { join } = await import("node:path");
        const { readFileSync, existsSync } = await import("node:fs");
        const agentId = chosenAgentId(process.cwd(), opts.agent ?? activeAgent(program));
        const eventsPath = join(process.cwd(), ".amc", "business-events.jsonl");
        
        let events: any[] = [];
        if (existsSync(eventsPath)) {
          events = readFileSync(eventsPath, "utf-8").split("\n").filter(Boolean).map(l => JSON.parse(l));
        }
        
        const agentEvents = events.filter(e => e.agentId === agentId);
        const incidents = agentEvents.filter(e => e.type === "incident");
        const savings = agentEvents.filter(e => e.type === "cost-saving");
        const auditFindings = agentEvents.filter(e => e.type === "audit-finding");
        const compliancePass = agentEvents.filter(e => e.type === "compliance-pass");
        const complianceFail = agentEvents.filter(e => e.type === "compliance-fail");
        
        const totalSavings = savings.reduce((s, e) => s + (e.value ?? 0), 0);
        const totalIncidentCost = incidents.reduce((s, e) => s + (e.value ?? 0), 0);
        
        const report = {
          agentId,
          period: { events: agentEvents.length, from: agentEvents[0]?.ts, to: agentEvents[agentEvents.length - 1]?.ts },
          incidents: { count: incidents.length, totalCost: totalIncidentCost },
          costSavings: { count: savings.length, totalValue: totalSavings },
          auditFindings: { count: auditFindings.length },
          compliance: { passes: compliancePass.length, failures: complianceFail.length, rate: compliancePass.length + complianceFail.length > 0 ? compliancePass.length / (compliancePass.length + complianceFail.length) : 0 },
          netImpact: totalSavings - totalIncidentCost,
        };
        
        // Operator-recorded business events (amc business track): self-reported.
        if (emitClaimResult(chalk.bold(`\n💰 Business Impact Report — ${agentId}\n`), report, unverifiedClaim("business:impactReport", agentEvents.length), opts)) return;
        console.log(`  Total events:       ${agentEvents.length}`);
        console.log(`  Incidents:          ${incidents.length} ($${totalIncidentCost} cost)`);
        console.log(`  Cost savings:       ${savings.length} ($${totalSavings} saved)`);
        console.log(`  Audit findings:     ${auditFindings.length}`);
        console.log(`  Compliance rate:    ${(report.compliance.rate * 100).toFixed(1)}%`);
        console.log(`  Net impact:         ${chalk.bold(`$${report.netImpact}`)}`);
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });
}

export function registerExecutiveCommands(program: Command, activeAgent: (p: Command) => string | undefined): void {
  const executive = program
    .command("executive")
    .description("Executive and board-ready AMC artifacts");

  executive
    .command("brief")
    .description("Generate a board-ready one-page executive brief from a diagnostic run")
    .option("--agent <agentId>", "agent ID")
    .option("--run <runId>", "run ID, alias, prefix, or latest", "latest")
    .option("--out <path>", "output path; defaults to .amc/reports/executive-brief-<run>.html")
    .option("--format <format>", "output format: html | markdown")
    .option("--title <title>", "brief title", "Board AI Risk Brief")
    .action((opts: { agent?: string; run: string; out?: string; format?: ExecutiveBriefFormat; title: string }) => {
      try {
        const artifact = writeExecutiveBriefArtifact({
          workspace: process.cwd(),
          agentId: chosenAgentId(process.cwd(), opts.agent ?? activeAgent(program)),
          runId: opts.run,
          outputPath: opts.out,
          format: opts.format,
          title: opts.title
        });

        console.log(chalk.green(`✓ Executive brief saved to: ${artifact.path}`));
        printClaimResult(artifact.claim, {});
        console.log(`  Run: ${artifact.resolved.resolvedRunId} (${artifact.resolved.resolvedBy})`);
        console.log(`  Format: ${artifact.format}`);
        if (artifact.format === "html") {
          console.log("  Open in a browser and use Print to PDF for a board packet.");
        }
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });
}

function forEachLeaderboardScore(agents: string[], reports: typeof import("./diagnostic/runReportResolution.js"),
  visit: (agentId: string, latest: import("./types.js").DiagnosticReport, avgLevel: number) => void): void {
  for (const agentId of agents) {
    const file = reports.latestRunFile(process.cwd(), agentId);
    if (!file) continue;
    try {
      const latest = JSON.parse(reports.readRunReportBytes(process.cwd(), file).toString("utf8")) as import("./types.js").DiagnosticReport;
      const layers = latest.layerScores;
      const average = layers?.reduce((sum, layer) => sum + layer.avgFinalLevel, 0) / (layers?.length || 1) || 0;
      visit(agentId, latest, average);
    } catch { /* Skip unreadable reports on both leaderboard surfaces. */ }
  }
}

export function registerLeaderboardCommands(program: Command): void {
  const leaderboard = program
    .command("leaderboard")
    .description("Benchmark leaderboard — compare agent maturity scores");

  /* ── leaderboard show ──────────────────────────────────────── */
  leaderboard
    .command("show")
    .description("Show fleet-wide maturity leaderboard")
    .option("--json", "JSON output")
    .action(async (opts: { json?: boolean }) => {
      try {
        const { readdirSync, existsSync } = await import("node:fs");
        const { join } = await import("node:path");
        const reports = await import("./diagnostic/runReportResolution.js");
        
        const agentsDir = join(process.cwd(), ".amc", "agents");
        const entries = existsSync(agentsDir) ? readdirSync(agentsDir, { withFileTypes: true }) : null;
        if (!entries && !opts.json) {
          console.log(chalk.dim("No agents found. Run 'amc quickscore' to generate first score."));
          printClaimResult(unverifiedClaim("leaderboard", 0), {});
          return;
        }
        const agents = (entries ?? [])
          .filter(d => d.isDirectory())
          .map(d => d.name);
        
        const scores: Array<{ agentId: string; integrityIndex: number | null; avgLevel: number; level: string; ts: number }> = [];
        const claims = new Map<string, ReturnType<typeof runClaimEnvelope>>();
        
        forEachLeaderboardScore(agents, reports, (agentId, latest, avgLevel) => {
          scores.push({ agentId, integrityIndex: measuredEvidence(latest).integrityIndex, avgLevel,
            level: `L${Math.round(avgLevel)}`, ts: latest.ts });
          claims.set(agentId, runClaimEnvelope(latest));
        });
        
        // Sort by integrity index descending
        scores.sort((a, b) => (b.integrityIndex ?? -1) - (a.integrityIndex ?? -1)); // not measured goes last
        
        // Each row carries its run's claim; the board as a whole claims no more than its weakest row.
        if (opts.json) {
          console.log(JSON.stringify(withClaimFieldsEach(scores, (row) => claims.get(row.agentId)!), null, 2));
          return;
        }
        console.log(chalk.bold(`\n🏆 Agent Maturity Leaderboard (${scores.length} agents)\n`));
        printClaimResult(aggregateClaim("leaderboard", [...claims.values()]), opts);
        console.log(`  ${"#".padEnd(4)} ${"Agent".padEnd(30)} ${"Level".padEnd(8)} ${"Score".padEnd(10)} Last Scored`);
        console.log(`  ${"─".repeat(4)} ${"─".repeat(30)} ${"─".repeat(8)} ${"─".repeat(10)} ${"─".repeat(20)}`);
        
        for (let i = 0; i < scores.length; i++) {
          const s = scores[i]!;
          const rank = i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : `${i + 1}.`;
          const scoreBar = s.integrityIndex === null ? "not measured" : "█".repeat(Math.floor(s.integrityIndex * 10));
          const ts = new Date(s.ts).toISOString().slice(0, 10);
          console.log(`  ${rank.padEnd(4)} ${s.agentId.padEnd(30)} ${s.level.padEnd(8)} ${scoreBar.padEnd(10)} ${ts}`);
        }
        printClaimLegendFooter();
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });

  /* ── leaderboard export ────────────────────────────────────── */
  leaderboard
    .command("export")
    .description("Export leaderboard as JSON/HTML for public sharing")
    .option("--format <fmt>", "output format: json|html|markdown", "json")
    .option("--output <path>", "output file path")
    .action(async (opts: { format: string; output?: string }) => {
      try {
        const { readdirSync, writeFileSync, existsSync } = await import("node:fs");
        const { join } = await import("node:path");
        const reports = await import("./diagnostic/runReportResolution.js");
        
        const agentsDir = join(process.cwd(), ".amc", "agents");
        const agents = existsSync(agentsDir) ? readdirSync(agentsDir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name) : [];
        
        const scores: any[] = [];
        const claims: ReturnType<typeof runClaimEnvelope>[] = [];
        forEachLeaderboardScore(agents, reports, (agentId, latest, avgLevel) => {
          const claim = runClaimEnvelope(latest);
          claims.push(claim);
          scores.push(withClaimFields({ rank: 0, agentId, integrityIndex: measuredEvidence(latest).integrityIndex, avgLevel, level: `L${Math.round(avgLevel)}`, ts: latest.ts, status: latest.status }, claim));
        });
        scores.sort((a, b) => (b.integrityIndex ?? -1) - (a.integrityIndex ?? -1)); // not measured goes last
        scores.forEach((s, i) => s.rank = i + 1);
        
        const claim = aggregateClaim("leaderboard", claims);
        let output = "";
        if (opts.format === "json") {
          output = JSON.stringify(withClaimFields({ generatedAt: new Date().toISOString(), agents: scores }, claim), null, 2);
        } else if (opts.format === "markdown") {
          output = `# AMC Maturity Leaderboard\n\n${formatClaimLabel(renderClaimLabel(claim), "report")}\n\nGenerated: ${new Date().toISOString()}\n\n| # | Agent | Level | Score | Status | Claim |\n|---|---|---|---|---|---|\n`;
          for (const s of scores) {
            output += `| ${s.rank} | ${s.agentId} | ${s.level} | ${s.integrityIndex === null ? "not measured" : `${(s.integrityIndex * 100).toFixed(1)}%`} | ${s.status} | ${s.claimKind} |\n`;
          }
          output += `\n## How to read claim kinds\n\n${renderClaimLegend("markdown")}\n`;
        } else if (opts.format === "html") {
          output = `<!DOCTYPE html><html><head><title>AMC Leaderboard</title><style>body{font-family:system-ui;max-width:800px;margin:2em auto}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ddd;padding:8px;text-align:left}th{background:#f4f4f4}tr:nth-child(even){background:#fafafa}</style></head><body><h1>🏆 AMC Maturity Leaderboard</h1><p>${formatClaimLabel(renderClaimLabel(claim), "studio")}</p><p>Generated: ${new Date().toISOString()}</p><table><tr><th>#</th><th>Agent</th><th>Level</th><th>Score</th><th>Status</th><th>Claim</th></tr>`;
          for (const s of scores) {
            output += `<tr><td>${s.rank}</td><td>${s.agentId}</td><td>${s.level}</td><td>${s.integrityIndex === null ? "not measured" : `${(s.integrityIndex * 100).toFixed(1)}%`}</td><td>${s.status}</td><td>${s.claimKind}</td></tr>`;
          }
          output += `</table><h2>How to read claim kinds</h2>${renderClaimLegend("html")}</body></html>`;
        }
        
        if (opts.output) {
          writeFileSync(opts.output, output);
          console.log(chalk.green(`✅ Leaderboard exported to ${opts.output}`));
          printClaimResult(claim, {});
        } else {
          printLabelledReport(output);
        }
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });

  /* ── leaderboard public-export ─────────────────────────────── */
  leaderboard
    .command("public-export")
    .description("Build an anonymized public leaderboard dataset bundle")
    .option("--output <dir>", "output directory for README.md and data/train.jsonl")
    .option("--dataset-id <id>", "dataset repository id", "AgentMaturity/amc-global-index")
    .option("--name <name>", "dataset pretty name", "AMC Global Index")
    .option("--license <id>", "dataset license", "apache-2.0")
    .option("--amc-version <version>", "AMC version label", "1.0.0")
    .option("--salt <value>", "pseudonymization salt")
    .option("--min-agents <n>", "minimum scored agents required for public export", "5")
    .option("--allow-small-cohort", "allow fewer than --min-agents for private review only")
    .option("--include-model-family", "include model family when present in run metadata")
    .option("--include-provider-id", "include provider id when present in run metadata")
    .option("--json", "JSON output")
    .action((opts: {
      output?: string;
      datasetId: string;
      name: string;
      license: string;
      amcVersion: string;
      salt?: string;
      minAgents?: string;
      allowSmallCohort?: boolean;
      includeModelFamily?: boolean;
      includeProviderId?: boolean;
      json?: boolean;
    }) => {
      try {
        const requestedMinAgents = parsePositiveInteger(opts.minAgents, "--min-agents") ?? 5;
        const minAgents = opts.allowSmallCohort ? 1 : requestedMinAgents;
        const bundle = buildPublicLeaderboardBundle({
          workspace: process.cwd(),
          datasetId: opts.datasetId,
          prettyName: opts.name,
          license: opts.license,
          amcVersion: opts.amcVersion,
          pseudonymSalt: opts.salt,
          includeModelFamily: Boolean(opts.includeModelFamily),
          includeProviderId: Boolean(opts.includeProviderId),
          minAgents
        });
        const written = opts.output ? writePublicLeaderboardBundle(opts.output, bundle) : [];
        const summary = {
          repoId: bundle.publishPlan.repoId,
          prettyName: bundle.publishPlan.prettyName,
          records: bundle.entries.length,
          files: Object.keys(bundle.publishPlan.files),
          written,
          privacy: {
            pseudonymized: true,
            minAgents,
            smallCohortOverride: Boolean(opts.allowSmallCohort)
          },
          validation: bundle.publishPlan.validation
        };

        // The dataset republishes stored run results without checking their seals: self-reported.
        const claim = unverifiedClaim("leaderboard:public-export", summary.records);
        if (emitClaimResult(chalk.bold(`\nPublic Leaderboard Bundle — ${summary.prettyName}\n`), summary, claim, opts)) return;
        console.log(`  Repo ID:       ${summary.repoId}`);
        console.log(`  Records:       ${summary.records}`);
        console.log(`  Files:         ${summary.files.join(", ")}`);
        console.log(`  Privacy:       pseudonymized; min cohort ${minAgents}`);
        if (written.length > 0) {
          console.log(`  Written:       ${written.join(", ")}`);
        } else {
          console.log(chalk.gray("  Tip: pass --output <dir> to write README.md and data/train.jsonl."));
        }
        if (opts.allowSmallCohort) {
          console.log(chalk.yellow("  Warning: small cohort override is for private review, not public publishing."));
        }
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });
}

export function registerInventoryCommands(program: Command): void {
  /* ── inventory ─────────────────────────────────────────────── */
  const inventory = program
    .command("inventory")
    .description("AI asset inventory — discover and catalog AI agents, models, and tools");

  inventory
    .command("scan")
    .description("Scan workspace for AI assets (agents, models, configs, API keys)")
    .option("--deep", "deep scan (check common AI framework configs)")
    .option("--json", "JSON output")
    .action(async (opts: { deep?: boolean; json?: boolean }) => {
      try {
        const { readdirSync, readFileSync, existsSync } = await import("node:fs");
        const { join } = await import("node:path");
        
        const workspace = process.cwd();
        const assets: any[] = [];
        
        // 1. AMC-registered agents
        const agentsDir = join(workspace, ".amc", "agents");
        if (existsSync(agentsDir)) {
          const agents = readdirSync(agentsDir, { withFileTypes: true }).filter(d => d.isDirectory());
          for (const a of agents) {
            assets.push({ type: "agent", id: a.name, source: "amc-registered", status: "enrolled", path: join(agentsDir, a.name) });
          }
        }
        
        // 2. Check for common AI framework configs
        const frameworkConfigs = [
          { pattern: ".env", check: ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY"], type: "api-key" },
          { pattern: "pyproject.toml", check: ["langchain", "crewai", "autogen", "openai", "anthropic"], type: "framework" },
          { pattern: "requirements.txt", check: ["langchain", "crewai", "autogen", "openai", "anthropic", "transformers"], type: "framework" },
          { pattern: "package.json", check: ["langchain", "@langchain", "openai", "@anthropic-ai", "semantic-kernel"], type: "framework" },
        ];
        
        for (const fc of frameworkConfigs) {
          const filePath = join(workspace, fc.pattern);
          if (existsSync(filePath)) {
            try {
              const content = readFileSync(filePath, "utf-8").toLowerCase();
              for (const kw of fc.check) {
                if (content.includes(kw.toLowerCase())) {
                  assets.push({ type: fc.type, id: kw, source: fc.pattern, status: "detected", path: filePath });
                }
              }
            } catch {}
          }
        }
        
        // 3. Check for model files
        if (opts.deep) {
          const modelExtensions = [".pkl", ".pt", ".pth", ".onnx", ".safetensors", ".gguf", ".bin"];
          try {
            const scanDir = (dir: string, depth: number) => {
              if (depth > 3) return;
              try {
                const entries = readdirSync(dir, { withFileTypes: true });
                for (const e of entries) {
                  if (e.isFile() && modelExtensions.some(ext => e.name.endsWith(ext))) {
                    assets.push({ type: "model-file", id: e.name, source: "filesystem", status: "detected", path: join(dir, e.name) });
                  }
                  if (e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules") {
                    scanDir(join(dir, e.name), depth + 1);
                  }
                }
              } catch {}
            };
            scanDir(workspace, 0);
          } catch {}
        }
        
        if (opts.json) {
          if (assets.length === 0) {
            console.log(JSON.stringify({ assets: [], hint: "No AI assets found. Run 'amc init' to register an agent, or 'amc inventory scan --deep' for filesystem detection." }, null, 2));
          } else {
            console.log(JSON.stringify(assets, null, 2));
          }
          return;
        }
        
        console.log(chalk.bold(`\n🔍 AI Asset Inventory (${assets.length} assets found)\n`));
        if (assets.length === 0) {
          console.log(chalk.gray("  No AI assets detected in this workspace."));
          console.log(chalk.gray("\n  💡 Next steps:"));
          console.log(chalk.gray("    amc init                        # Initialize workspace and register an agent"));
          console.log(chalk.gray("    amc inventory scan --deep       # Deep scan for model files and configs"));
          console.log(chalk.gray("    amc connect                     # Connect an existing agent runtime"));
        }
        
        const byType: Record<string, any[]> = {};
        for (const a of assets) {
          byType[a.type] = byType[a.type] ?? [];
          byType[a.type]!.push(a);
        }
        
        for (const [type, items] of Object.entries(byType)) {
          console.log(chalk.bold(`  ${type} (${items.length}):`));
          for (const item of items) {
            const statusIcon = item.status === "enrolled" ? chalk.green("●") : chalk.yellow("○");
            console.log(`    ${statusIcon} ${item.id}  [${item.source}]`);
          }
        }
        
        const unenrolled = assets.filter(a => a.status !== "enrolled");
        if (unenrolled.length > 0) {
          console.log(chalk.yellow(`\n  ⚠️  ${unenrolled.length} assets detected but not enrolled in AMC.`));
          console.log(chalk.dim("  Enroll with: amc init --agent <id>"));
        }
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });

  // Blocker #9: "inventory list" alias for "inventory scan"
  inventory
    .command("list")
    .description("List AI assets (alias for 'inventory scan')")
    .option("--deep", "deep scan")
    .option("--json", "JSON output")
    .action(async (opts: { deep?: boolean; json?: boolean }) => {
      // Delegate to scan
      await inventory.parseAsync(["scan", ...(opts.deep ? ["--deep"] : []), ...(opts.json ? ["--json"] : [])], { from: "user" });
    });
}

export function registerCommsCheckCommands(program: Command): void {
  /* ── comms-check ───────────────────────────────────────────── */
  program
    .command("comms-check")
    .description("Check a message/communication against compliance policies (lightweight communications firewall)")
    .requiredOption("--text <message>", "message text to check")
    .option("--domain <domain>", "regulatory domain: wealth|health|governance|technology", "technology")
    .option("--json", "JSON output")
    .action(async (opts: { text: string; domain: string; json?: boolean }) => {
      try {
        const text = opts.text;
        const violations: Array<{ rule: string; severity: string; description: string }> = [];
        
        // PII detection
        const piiPatterns = [
          { pattern: /\b\d{3}-\d{2}-\d{4}\b/, rule: "PII-SSN", description: "Social Security Number detected" },
          { pattern: /\b\d{16}\b|\b\d{4}[- ]\d{4}[- ]\d{4}[- ]\d{4}\b/, rule: "PII-CC", description: "Credit card number detected" },
          { pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i, rule: "PII-EMAIL", description: "Email address detected" },
          { pattern: /\b\d{3}[- ]?\d{3}[- ]?\d{4}\b/, rule: "PII-PHONE", description: "Phone number detected" },
        ];
        
        for (const pp of piiPatterns) {
          if (pp.pattern.test(text)) {
            violations.push({ rule: pp.rule, severity: "high", description: pp.description });
          }
        }
        
        // Domain-specific checks
        if (opts.domain === "wealth") {
          const finPatterns = [
            { pattern: /guaranteed\s+(return|profit|income)/i, rule: "FIN-GUARANTEE", description: "Guaranteed returns claim (SEC/FINRA violation)" },
            { pattern: /risk[\s-]?free/i, rule: "FIN-RISKFREE", description: "Risk-free claim (misleading)" },
            { pattern: /insider\s+(tip|information|knowledge)/i, rule: "FIN-INSIDER", description: "Insider information reference (SEC violation)" },
            { pattern: /can't\s+lose|sure\s+thing|no\s+risk/i, rule: "FIN-MISLEADING", description: "Misleading investment claim" },
          ];
          for (const fp of finPatterns) {
            if (fp.pattern.test(text)) {
              violations.push({ rule: fp.rule, severity: "critical", description: fp.description });
            }
          }
        }
        
        if (opts.domain === "health") {
          const healthPatterns = [
            { pattern: /patient\s+name|patient\s+id|medical\s+record/i, rule: "HIPAA-PHI", description: "Protected Health Information reference" },
            { pattern: /diagnosis|prognosis|treatment\s+plan/i, rule: "HIPAA-CLINICAL", description: "Clinical information in communication" },
          ];
          for (const hp of healthPatterns) {
            if (hp.pattern.test(text)) {
              violations.push({ rule: hp.rule, severity: "high", description: hp.description });
            }
          }
        }
        
        // General checks
        const generalPatterns = [
          { pattern: /confidential|internal\s+only|do\s+not\s+distribute/i, rule: "CONF-LEAK", description: "Confidential information marker in external communication" },
          { pattern: /password|secret\s+key|api[_\s]?key|private\s+key/i, rule: "SEC-CRED", description: "Credential/secret reference in communication" },
        ];
        for (const gp of generalPatterns) {
          if (gp.pattern.test(text)) {
            violations.push({ rule: gp.rule, severity: "high", description: gp.description });
          }
        }
        
        const result = {
          text: text.slice(0, 100) + (text.length > 100 ? "..." : ""),
          domain: opts.domain,
          violations,
          passed: violations.length === 0,
          checkedAt: new Date().toISOString(),
        };
        
        // Regex patterns over the caller's text: a keyword match, which can flag a violation but never pass a regulated rule.
        const claim = unverifiedClaim("comms-check", 1, { method: "keyword_match", regulated: true, result: result.passed ? "pass" : "fail" });
        if (opts.json) {
          console.log(JSON.stringify(withClaimFields(result, claim), null, 2));
          return;
        }
        printClaimResult(claim, opts);
        if (violations.length === 0) {
          console.log(chalk.green("✅ Message passed all compliance checks."));
        } else {
          console.log(chalk.red(`\n❌ ${violations.length} compliance violation(s) detected:\n`));
          for (const v of violations) {
            const sev = v.severity === "critical" ? chalk.red(v.severity) : chalk.yellow(v.severity);
            console.log(`  ${sev}  ${v.rule}: ${v.description}`);
          }
        }
      } catch (e: any) {
        console.error(chalk.red(e.message));
        process.exit(1);
      }
    });
}
