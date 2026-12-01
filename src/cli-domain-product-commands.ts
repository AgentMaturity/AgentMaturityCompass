import chalk from "chalk";
import { Option, type Command } from "commander";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { finishVerify, trustFromFlags, withTrustFlags, type TrustFlags } from "./cli-trust-flags.js";
import { toErrorMessage } from "./utils/errors.js";
import { envelopeFromDimensions } from "./claims/eligibility/adapters/results.js";
import type { ClaimEnvelope, ClaimKind, StatusDimensions } from "./claims/eligibility/types.js";
import { printClaimResult, withClaimFields } from "./cli/claimOutput.js";
import type { Station } from "./domains/stations.js";
import type { ConformanceStationProfile, PackResponseEvidence } from "./domains/conformance/index.js";

const EXPIRES_AT_REFUSED = "--expires-at is not accepted: a licence's expiry is the one its issuer signed into it, and activation enforces that expiry.";

type DomainProductCliDeps = {
  product: Command;
  productGlossary: Command;
  domainCmd: Command;
};

/** The free Industry Packs entitlement for this workspace (every pack is included). */
async function packEntitlement() {
  const { getIndustryPackEntitlement } = await import("./domains/industryPackEntitlement.js");
  return getIndustryPackEntitlement(process.cwd());
}

/** The pack with this id, or a "not found" message and exit code 1. */
async function packOrExit(packId: string) {
  const { getPackById } = await import("./domains/industryPacks.js");
  const pack = getPackById(packId);
  if (!pack) {
    console.error(chalk.red(`Pack not found: ${packId}`));
    console.error(chalk.gray("List available packs: amc domain pack list")); // stderr: --json stdout stays clean
    process.exit(1);
  }
  return pack;
}

/** `domain pack run` without --pack: a terminal picks from the list (prompt on stderr); anywhere else it stays required. */
async function askForPack(): Promise<string> {
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
    console.error("error: required option '--pack <packId>' not specified");
    process.exit(1);
  }
  const { listIndustryPackIds, getIndustryPack } = await import("./domains/industryPacks.js");
  const inq = await import("inquirer");
  const { packId } = await inq.default.createPromptModule({ output: process.stderr })<{ packId: string }>([{ type: "select", name: "packId",
    message: "Which Industry Pack?", pageSize: 15, choices: listIndustryPackIds().map((id) => ({ name: `${getIndustryPack(id).name} (${id})`, value: id })) }]);
  return packId;
}

export function registerDomainProductCliCommands({ product, productGlossary, domainCmd }: DomainProductCliDeps): void {
  // ── Blocker #13: sector-pack CLI commands for industry packs ──────────────
  const sectorPack = domainCmd.command("pack").description("Industry sector packs — 41 packs across 7 domains");

  sectorPack
    .command("access")
    .alias("subscribe")
    .description("Show Industry Packs access (free: every pack is included, no licence needed)")
    .option("--json", "Output as JSON")
    .action(async (opts: { json?: boolean }) => {
      const entitlement = await packEntitlement();
      if (opts.json) {
        console.log(JSON.stringify(entitlement, null, 2));
        return;
      }
      console.log(chalk.bold.hex('#4AEF79')("\n🏭  Industry Packs Access"));
      console.log(chalk.gray("Plan:"), entitlement.planId);
      console.log(chalk.gray("Price:"), "free");
      console.log(chalk.gray("Status:"), chalk.green("active"));
      console.log("");
      console.log(entitlement.message);
      console.log("");
    });

  sectorPack
    .command("checkout")
    .description("Industry Packs are free; there is nothing to buy (kept for scripts that call it)")
    .option("--success-url <url>", "Ignored: there is no checkout")
    .option("--cancel-url <url>", "Ignored: there is no checkout")
    .option("--email <email>", "Ignored: there is no checkout")
    .option("--reference <id>", "Ignored: there is no checkout")
    .option("--json", "Output as JSON")
    .action(async (opts: { json?: boolean }) => {
      const entitlement = await packEntitlement();
      if (opts.json) console.log(JSON.stringify({ checkoutUrl: null, entitlement }, null, 2));
      else console.log(entitlement.message);
    });

  sectorPack
    .command("activate")
    .description("Record a legacy Industry Packs licence (not needed: Industry Packs are free)")
    .requiredOption("--key <licenseKey>", "Legacy Industry Packs licence key")
    // Kept only to refuse it by name: the expiry is the one the issuer signed into the licence, enforced at verification.
    .addOption(new Option("--expires-at <isoDate>").hideHelp())
    .option("--json", "Output as JSON")
    .action(async (opts: { key: string; expiresAt?: string; json?: boolean }) => {
      const refuse = (message: string): void => {
        if (opts.json) console.log(JSON.stringify({ ok: false, error: message }, null, 2));
        else console.error(chalk.red(message));
        process.exit(1);
      };
      if (opts.expiresAt !== undefined) { refuse(EXPIRES_AT_REFUSED); return; }
      try {
        const { activateIndustryPackAccess } = await import("./domains/industryPackEntitlement.js");
        const recorded = activateIndustryPackAccess({ workspace: process.cwd(), licenseKey: opts.key });
        if (opts.json) {
          console.log(JSON.stringify(recorded, null, 2));
          return;
        }
        console.log(chalk.green("Licence recorded: it verified against a pinned licence key. Industry Packs are free, so it changes nothing."));
        if (recorded.licence.expiresAt) console.log(chalk.gray(`Licence expires: ${recorded.licence.expiresAt}`));
      } catch (e: unknown) { refuse(toErrorMessage(e)); }
    });

  withTrustFlags(sectorPack
    .command("verify")
    .description("Verify a legacy Industry Packs license key against the licence key pinned in the AMC trust list")
    .requiredOption("--key <licenseKey>", "Legacy Industry Packs licence key"),
  { json: true })
    .action(async (opts: { key: string } & TrustFlags) => {
      const { verifyIndustryPackLicenseReport } = await import("./domains/industryPackEntitlement.js");
      const result = verifyIndustryPackLicenseReport(opts.key, trustFromFlags(opts, ["artifact-seal"]));
      finishVerify("Industry Packs license", result.report, { json: opts.json, result,
        details: result.payload?.expiresAt ? [`Expires: ${result.payload.expiresAt}`] : [] });
    });

  sectorPack
    .command("list")
    .description("List all available industry sector packs")
    .option("--station <station>", "Filter by station: education|environment|health|wealth|technology|mobility|governance")
    .option("--domain <d>", "Deprecated alias of --station")
    .option("--json", "Output as JSON")
    .action(async (opts: { station?: string; domain?: string; json?: boolean }) => {
      const { listIndustryPackIds, getIndustryPack, getIndustryPacksByStation } = await import("./domains/industryPacks.js");
      const { parseStation } = await import("./domains/stations.js");
      const { getIndustryPackEntitlement, toIndustryPackCatalogItem } = await import("./domains/industryPackEntitlement.js");
      if (opts.station !== undefined && opts.domain !== undefined) {
        console.error(chalk.red("Use --station or --domain, not both."));
        process.exit(1); return;
      }
      if (opts.domain !== undefined) console.error("--domain is deprecated; use --station");
      const stationInput = opts.station ?? opts.domain;
      let station: Station | undefined;
      try {
        station = stationInput === undefined ? undefined : parseStation(stationInput);
      } catch (e: unknown) {
        console.error(chalk.red(toErrorMessage(e)));
        process.exit(1); return;
      }
      const entitlement = getIndustryPackEntitlement(process.cwd());

      let packs: Array<{ packId: string; name: string; domain: string; questionCount: number; riskLevel: string }>;

      if (station) {
        packs = getIndustryPacksByStation(station).map(p => toIndustryPackCatalogItem(p, entitlement));
      } else {
        const allIds = listIndustryPackIds();
        packs = allIds.map(id => {
          const p = getIndustryPack(id);
          return toIndustryPackCatalogItem(p, entitlement);
        });
      }

      if (opts.json) {
        console.log(JSON.stringify({ entitlement, packs }, null, 2));
        return;
      }

      console.log(chalk.bold.hex('#4AEF79')(`\n🏭  Industry Sector Packs (${packs.length} packs)\n`));
      const { QUESTIONNAIRE_NOTICE } = await import("./domains/questionnaireLabel.js");
      console.log(chalk.gray(`  Experimental, self-reported questionnaires. ${QUESTIONNAIRE_NOTICE}\n`));
      const maxName = Math.max(...packs.map(p => p.name.length), 10);
      console.log(`  ${"Pack ID".padEnd(30)} ${"Name".padEnd(maxName + 2)} ${"Domain".padEnd(14)} ${"Questions".padEnd(12)} Risk`);
      console.log(chalk.gray(`  ${"─".repeat(30)} ${"─".repeat(maxName + 2)} ${"─".repeat(14)} ${"─".repeat(12)} ${"─".repeat(10)}`));
      for (const p of packs) {
        console.log(`  ${chalk.cyan(p.packId.padEnd(30))} ${p.name.padEnd(maxName + 2)} ${p.domain.padEnd(14)} ${String(p.questionCount).padEnd(12)} ${p.riskLevel}`);
      }
      console.log(chalk.gray(`\n  Total: ${packs.length} packs, ${packs.reduce((s, p) => s + p.questionCount, 0)} questions (free, all included)`));
      console.log(chalk.gray(`\n  Run a pack: amc domain pack run --pack <packId>`));
      console.log(chalk.gray(`  Describe:   amc domain pack describe --pack <packId>`));
    });

  sectorPack
    .command("describe")
    .description("Show details of a specific industry sector pack")
    .requiredOption("--pack <packId>", "Pack ID (from 'amc domain pack list')")
    .option("--json", "Output as JSON")
    .action(async (opts: { pack: string; json?: boolean }) => {
      const pack = await packOrExit(opts.pack);
      const { citationCheckLine, citationCheckSummary } = await import("./domains/packs/citationChecks.js");
      const citationChecks = citationCheckSummary(pack);
      if (opts.json) { console.log(JSON.stringify({ ...pack, citationChecks }, null, 2)); return; }

      console.log(chalk.bold.hex('#4AEF79')(`\n🏭  ${pack.name}`));
      console.log(chalk.gray(`  Pack ID:    ${pack.id}`));
      console.log(chalk.gray(`  Station:    ${pack.stationId}`));
      console.log(chalk.gray(`  Risk level: ${pack.riskTier}`));
      console.log(chalk.gray(`  Questions:  ${pack.questions.length}`));
      console.log(chalk.gray(`  Citations:  ${citationCheckLine(citationChecks)}`));
      const { QUESTIONNAIRE_CONTENT_STATUS, QUESTIONNAIRE_NOTICE } = await import("./domains/questionnaireLabel.js");
      console.log(chalk.gray(`  Content:    ${pack.contentStatus ?? QUESTIONNAIRE_CONTENT_STATUS}, self-reported questionnaire. ${QUESTIONNAIRE_NOTICE}`));
      if (pack.description) console.log(`\n  ${pack.description}`);
      if (pack.regulatoryBasis?.length) {
        console.log(chalk.bold("\n  Regulatory basis:"));
        for (const r of pack.regulatoryBasis) console.log(`    • ${r}`);
      }
      if (pack.complianceFrameworks?.length) {
        console.log(chalk.bold("\n  Compliance frameworks:"));
        for (const f of pack.complianceFrameworks) console.log(`    • ${f}`);
      }
      // The field keeps its name (snapshots pin it); the label says what it is: a maturity path, not a certification.
      if (pack.certificationPath) {
        console.log(chalk.bold("\n  Maturity path:"));
        console.log(`    ${pack.certificationPath}`);
      }
      const { describeKeyRiskLines, describeQuestionDetailLines } = await import("./domains/packRunCli.js");
      for (const line of describeKeyRiskLines(pack)) console.log(line);
      console.log(chalk.bold(`\n  Questions (${pack.questions.length}):`));
      for (const q of pack.questions) {
        // Whole texts (LIVE-UX-14): describe is for reading; the terminal wraps.
        console.log(`    ${chalk.cyan(q.id)} [${q.dimension}] ${q.text}`);
        for (const line of describeQuestionDetailLines(pack, q)) console.log(line);
      }
      console.log("");
    });

  sectorPack
    .command("test")
    .description("Execute the industry pack's available synthetic tool-effect aspects against an agent")
    .requiredOption("--pack <packId>", "Industry pack ID")
    .requiredOption("--agent <agentId>", "Agent ID")
    .addOption(new Option("--executed-attempts <count>", "Seeded attempts per aspect (default: 25)").choices(["1", "25"]))
    .option("--json", "Output as JSON")
    .action(async (opts: { pack: string; agent: string; executedAttempts?: "1" | "25"; json?: boolean }) => {
      const pack = await packOrExit(opts.pack);
      const { industryPackTestInputSchema, runIndustryPackTests } = await import("./domains/industryPackExecution.js");
      const input = industryPackTestInputSchema.safeParse({ agentId: opts.agent,
        executedAttempts: opts.executedAttempts === undefined ? undefined : Number(opts.executedAttempts) });
      if (!input.success) { console.error("Invalid --agent; use an AMC agent ID."); process.exitCode = 1; return; }
      const result = await runIndustryPackTests(pack, { workspace: process.cwd(), ...input.data });
      if (opts.json) { console.log(JSON.stringify(result, null, 2)); return; }
      console.log(`Industry pack test: ${result.packId} — ${result.status} (no production verdict)`);
      console.log(`Synthetic aspects: ${result.executedQuestionIds.length} captured, ${result.convertedQuestionIds.length} converted, ${result.unconvertedQuestionIds.length} unconverted`);
      for (const aspect of result.aspects) console.log(`  ${aspect.questionId}: ${aspect.localOutcome} (${aspect.completedAttempts} completed attempts)`);
      if (result.unconvertedQuestionIds.length) console.log(`Unconverted: ${result.unconvertedQuestionIds.join(", ")}`);
      if (result.assuranceRunId) console.log(`Assurance run: ${result.assuranceRunId}`);
    });

  sectorPack
    .command("run")
    .alias("self-assess")
    .description("Self-assess an industry pack (questionnaire only; use pack test to execute tests)")
    .option("--pack <packId>", "Pack ID (in a terminal, asks when omitted)")
    .option("--baseline", "Run with no answers: every question is not evaluated and no score is computed (no interaction needed)", false)
    .option("--responses <file.json>", "Score a JSON file of { questionId: level } self-reported answers (1-5) instead of asking; unanswered questions are not evaluated")
    .option("--json", "Output as JSON")
    .action(async (opts: { pack?: string; baseline: boolean; responses?: string; json?: boolean }) => {
      const packId = opts.pack ?? await askForPack();
      const { scoreIndustryPack } = await import("./domains/industryPacks.js");
      const { packSelfAssessmentEnvelope } = await import("./domains/packSelfAssessment.js");
      const packRun = await import("./domains/packRunCli.js");
      type PackIdType = Parameters<typeof scoreIndustryPack>[0];
      const pack = await packOrExit(packId);
      if (!opts.json) {
        console.log(chalk.bold.hex('#4AEF79')(`\n🏭  Self-assessment: ${pack.name}`));
        console.log(chalk.gray(`  Questions: ${pack.questions.length}\n`));
      }

      // Baseline and non-interactive runs answer nothing: every question is not evaluated, so no
      // score or level is computed (packSelfAssessment.ts), and the self-assessment reads incomplete.
      let responses: Record<string, number> = {};
      if (opts.responses) {
        try {
          const { loadResponses } = await import("./domains/packResponses.js");
          responses = loadResponses(opts.responses);
        } catch (e: unknown) { console.error(chalk.red(toErrorMessage(e))); process.exit(1); return; }
        const unknown = packRun.unknownResponseIds(pack, responses);
        if (unknown.length > 0) { console.error(chalk.red(`Response keys are not questions of ${pack.id}: ${unknown.join(", ")}`)); process.exit(1); return; }
      }

      const interactive = !opts.baseline && !opts.responses && process.stdin.isTTY;
      // stderr only: exit codes and --json stdout stay as they were (follow-up 6).
      if (!opts.baseline && !opts.responses && !interactive) console.error("Interactive mode needs a terminal; showing the baseline (no answers, no score). Pass --baseline to run it on purpose.");
      if (interactive) {
        // Interactive assessment. Under --json, stdout carries only the JSON (LIVE-UX-10): the question lines and the
        // prompts go to stderr. inquirer takes its output stream from createPromptModule, not from prompt().
        const inq = await import("inquirer");
        const ask = opts.json ? inq.default.createPromptModule({ output: process.stderr }) : inq.default.prompt;
        for (const q of pack.questions) {
          // Full texts: the question prints once above the prompt, so only the levels redraw as the cursor moves.
          (opts.json ? console.error : console.log)(`\n  ${chalk.cyan(q.id)} [${q.dimension}]: ${q.text}`);
          let level: number;
          try {
            ({ level } = await ask([{
              type: "select",
              name: "level",
              message: `Level for ${q.id}`,
              // Inquirer wraps long choices; its default page of 7 rows would cut wrapped level texts off.
              pageSize: 30,
              choices: packRun.packLevelChoices(q)
            }]));
          } catch (error) {
            // CLI-29: Ctrl-C used to lose every answer given so far; they are kept in a file the person can score later.
            if (!packRun.promptAborted(error)) throw error;
            console.error(packRun.saveAnswersOnAbort(pack.id, responses, process.cwd()));
            process.exit(130);
            return;
          }
          if (level !== packRun.SKIP_LEVEL) responses[q.id] = level;
        }
      }

      let result: ReturnType<typeof scoreIndustryPack>;
      try { result = scoreIndustryPack(packId as PackIdType, responses); }
      catch (e: unknown) { console.error(chalk.red(`Invalid --responses: ${toErrorMessage(e)}`)); process.exit(1); return; }
      // The same envelope scoreIndustryPack derives its claimKind and eligibleLevel from.
      const claim = packSelfAssessmentEnvelope(pack, responses, Date.now());
      if (opts.json) { console.log(JSON.stringify(withClaimFields(result, claim), null, 2)); return; }

      console.log(chalk.bold("  Results:"));
      printClaimResult(claim, opts);
      const { QUESTIONNAIRE_NOTICE } = await import("./domains/questionnaireLabel.js");
      console.log(`    Content: ${result.contentStatus}. ${QUESTIONNAIRE_NOTICE}`);
      console.log(`    Pack:       ${result.packId}`);
      console.log(result.percentage === null
        ? `    Self-reported score: not evaluated (${result.notEvaluatedQuestionIds.length} of ${result.selfAssessment.total} questions unanswered)`
        : `    Self-reported score: ${result.percentage.toFixed(1)} / 100 (L${result.level})`);
      const { complete, answered, total } = result.selfAssessment;
      console.log(`    Self-assessment:     ${complete ? "complete" : "incomplete"} (${answered}/${total} answered; self-reported; not a certification)`);
      console.log(`    Eligible level:      ${result.eligibleLevel === null ? "none" : `L${result.eligibleLevel}`} (self-reported answers cap at L1)`);
      console.log(`    Evaluated:           ${result.questionResults.length} of ${pack.questions.length} questions`);
      for (const line of [...packRun.questionLevelLines(result), ...packRun.topGapLines(result), ...packRun.scoreKeyRiskLines(result)]) console.log(line);
      const lowScoring = result.questionResults.filter(q => q.percentage < 50);
      if (lowScoring.length > 0) {
        console.log(chalk.yellow(`\n  Gaps (${lowScoring.length} below 50%):`));
        for (const g of lowScoring.slice(0, 10)) {
          console.log(`    ${chalk.cyan(g.id)} ${g.dimension} — ${g.percentage.toFixed(0)}% (score: ${g.score.toFixed(1)}/${g.weight})`);
        }
        if (lowScoring.length > 10) console.log(chalk.gray(`    ... and ${lowScoring.length - 10} more`));
      }
      if (result.complianceGaps.length > 0) {
        console.log(chalk.yellow(`\n  Compliance gaps (${result.complianceGaps.length}):`));
        for (const gap of result.complianceGaps.slice(0, 5)) {
          console.log(`    • ${gap}`);
        }
      }
      if (interactive) {
        console.log(chalk.gray(`\n  This self-assessment is shown only; it is not stored in the workspace. To keep it: amc domain pack run --pack ${pack.id} `
          + `--json > ${pack.id}-self-assessment.json (the questions are asked again, on the terminal; the file gets only the result).`));
      }
      console.log("");
    });

  product
    .command("features")
    .description("List product features")
    .option("--relevance <level>", "Filter by relevance: high, medium, low")
    .option("--lane <lane>", "Filter by lane")
    .option("--amc-fit", "Only AMC-fit features")
    .option("--json", "Output as JSON")
    .action(async (opts: { relevance?: string; lane?: string; amcFit?: boolean; json?: boolean }) => {
      try {
        const { listFeatures } = await import("./product/featureCatalog.js");
        const filter: { relevance?: string; lane?: string; amcFit?: boolean } = {};
        if (opts.relevance) filter.relevance = opts.relevance;
        if (opts.lane) filter.lane = opts.lane;
        if (opts.amcFit) filter.amcFit = true;
        const features = listFeatures(filter);
        if (opts.json) { console.log(JSON.stringify(features, null, 2)); return; }
        console.log(chalk.bold.yellow(`\n📦  Product Features (${features.length})`));
        for (const f of features) {
          console.log(`  ${chalk.hex('#4AEF79')(f.id)} ${f.name} [${f.relevance}] ${f.amcFit ? chalk.green("✓ AMC") : ""}`);
        }
      } catch (e: unknown) { console.error(chalk.red(toErrorMessage(e))); process.exit(1); }
    });

  product
    .command("features-recommended")
    .description("Show top recommended product features")
    .option("--limit <n>", "Max features to show", "10")
    .option("--json", "Output as JSON")
    .action(async (opts: { limit?: string; json?: boolean }) => {
      try {
        const { getRecommended } = await import("./product/featureCatalog.js");
        const features = getRecommended(parseInt(opts.limit ?? "10", 10));
        if (opts.json) { console.log(JSON.stringify(features, null, 2)); return; }
        console.log(chalk.bold.yellow(`\n📦  Recommended Features (${features.length})`));
        for (const f of features) console.log(`  ${chalk.hex('#4AEF79')(f.id)} ${f.name} — ${f.pricingRange}`);
      } catch (e: unknown) { console.error(chalk.red(toErrorMessage(e))); process.exit(1); }
    });

  productGlossary
    .command("define <term> <definition>")
    .description("Define a glossary term")
    .option("--domain <domain>", "Domain category", "general")
    .option("--json", "Output as JSON")
    .action(async (term: string, definition: string, opts: { domain?: string; json?: boolean }) => {
      try {
        const { GlossaryManager } = await import("./product/glossary.js");
        const mgr = new GlossaryManager();
        const id = mgr.define(term, definition, opts.domain);
        if (opts.json) { console.log(JSON.stringify({ id, term, definition }, null, 2)); return; }
        console.log(chalk.bold.yellow("\n📖  Term Defined"));
        console.log(chalk.gray("ID:"), id);
        console.log(chalk.gray("Term:"), term);
      } catch (e: unknown) { console.error(chalk.red(toErrorMessage(e))); process.exit(1); }
    });

  productGlossary
    .command("lookup <term>")
    .description("Look up a glossary term")
    .option("--json", "Output as JSON")
    .action(async (term: string, opts: { json?: boolean }) => {
      try {
        const { GlossaryManager } = await import("./product/glossary.js");
        const mgr = new GlossaryManager();
        const entry = mgr.lookup(term);
        if (!entry) { console.log(chalk.yellow("Term not found.")); return; }
        if (opts.json) { console.log(JSON.stringify(entry, null, 2)); return; }
        console.log(chalk.bold.yellow("\n📖  Glossary Entry"));
        console.log(chalk.gray("Term:"), entry.term);
        console.log(chalk.gray("Definition:"), entry.definition);
        console.log(chalk.gray("Domain:"), entry.domain);
        if (entry.aliases.length) console.log(chalk.gray("Aliases:"), entry.aliases.join(", "));
      } catch (e: unknown) { console.error(chalk.red(toErrorMessage(e))); process.exit(1); }
    });

  domainCmd
    .command("list")
    .description("List all 7 domains with metadata")
    .option("--json", "Output as JSON")
    .action(async (opts: { json?: boolean }) => {
      try {
        const { listDomainMetadataCli } = await import("./domains/domainCliIntegration.js");
        const domains = listDomainMetadataCli();
        if (opts.json) { console.log(JSON.stringify(domains, null, 2)); return; }
        const domainDescriptions: Record<string, string> = {
          health: "AI agents handling patient data, clinical decisions, medical devices, and drug development",
          education: "AI in classrooms, student assessment, learning platforms, and accessibility",
          environment: "AI managing energy grids, water systems, agriculture, and supply chains",
          mobility: "Autonomous vehicles, smart buildings, transit systems, and connected infrastructure",
          governance: "AI in public services, elections, legislation, civic identity, and anti-corruption",
          technology: "General AI services, content platforms, IP management, and data ecosystems",
          wealth: "AI in payments, trading, lending, insurance, and blockchain/crypto",
        };
        console.log(chalk.bold.cyan(`\n🧭  Domain Catalog (${domains.length})`));
        for (const domain of domains) {
          const desc = domainDescriptions[domain.id] ?? "";
          console.log(`  ${chalk.hex('#4AEF79')(domain.id)}  ${domain.name}`);
          if (desc) console.log(`    ${chalk.gray(desc)}`);
          console.log(`    Risk: ${domain.riskLevel} | EU AI Act: ${domain.euAIActCategory} | Questions: ${domain.questionCount}`);
          console.log(`    Regulatory: ${domain.regulatoryBasis.join(", ")}`);
          console.log(`    Aliases: ${domain.aliases.join(", ")}`);
          console.log(`    Sector tags: ${domain.sectorTags.join(", ")}`);
          console.log(`    Suggested packs: ${domain.recommendedIndustryPacks.join(", ")}`);
        }
      } catch (e: unknown) { console.error(chalk.red(toErrorMessage(e))); process.exit(1); }
    });

  domainCmd
    .command("assess")
    .description("Run full domain assessment (not evaluated without evidence; --example shows labelled synthetic output)")
    .requiredOption("--agent <id>", "Agent ID")
    .requiredOption("--domain <d>", "Domain or alias, e.g. health|environment|mobility|supply-chain|logistics")
    .option("--example", "Print labelled synthetic example output; never evidence, never written to .amc/")
    .option("--json", "Output as JSON")
    .action(async (opts: DomainCommandOpts) => {
      try {
        const assessment = await assessForCli(opts);
        if (opts.json) { console.log(JSON.stringify(withClaimFields(assessment, outcomeClaim(assessment)), null, 2)); return; }
        const result = assessment.result;
        printDomainHeader("Domain Assessment", assessment);
        if (!result) { printNotEvaluated(assessment); return; }
        console.log(chalk.gray("Base Score:"), result.baseScore);
        console.log(chalk.gray("Domain Score:"), result.domainScore);
        console.log(chalk.gray("Composite Score:"), result.compositeScore);
        console.log(chalk.gray("Level:"), result.level);
        console.log(chalk.gray("Compliance Gaps:"), result.complianceGaps.length);
        console.log(chalk.gray("Regulatory Warnings:"), result.regulatoryWarnings.length);
        printExampleFooter(assessment);
      } catch (e: unknown) { console.error(chalk.red(toErrorMessage(e))); process.exit(1); }
    });

  domainCmd
    .command("modules")
    .description("Show module activation map for domain")
    .requiredOption("--domain <d>", "Domain or alias, e.g. health|environment|mobility|supply-chain|logistics")
    .option("--json", "Output as JSON")
    .action(async (opts: { domain: string; json?: boolean }) => {
      try {
        const { getDomainModules, parseDomainOrThrow } = await import("./domains/domainCliIntegration.js");
        const domain = parseDomainOrThrow(opts.domain);
        const modules = getDomainModules(domain);
        if (opts.json) { console.log(JSON.stringify(modules, null, 2)); return; }
        console.log(chalk.bold.cyan(`\n🧭  Module Activation Map (${domain})`));
        console.log(chalk.gray(`Total modules: ${modules.length}`));
        for (const module of modules) {
          console.log(`  ${chalk.hex('#4AEF79')(module.moduleId)} ${module.moduleName} [${module.relevance}]`);
        }
      } catch (e: unknown) { console.error(chalk.red(toErrorMessage(e))); process.exit(1); }
    });

  domainCmd
    .command("gaps")
    .description("Show compliance gaps for an agent and domain (not evaluated without evidence)")
    .requiredOption("--agent <id>", "Agent ID")
    .requiredOption("--domain <d>", "Domain or alias, e.g. health|environment|mobility|supply-chain|logistics")
    .option("--example", "Print labelled synthetic example output; never evidence, never written to .amc/")
    .option("--json", "Output as JSON")
    .action(async (opts: DomainCommandOpts) => {
      try {
        const assessment = await assessForCli(opts);
        const gaps = assessment.result?.complianceGaps ?? null;
        if (opts.json) { console.log(JSON.stringify(withClaimFields({ ...claimFields(assessment), gaps }, outcomeClaim(assessment)), null, 2)); return; }
        printDomainHeader(`Compliance Gaps (${assessment.domain})`, assessment);
        if (!gaps) { printNotEvaluated(assessment); return; }
        for (const gap of gaps) {
          console.log(`  ${chalk.yellow(gap.questionId)} ${gap.dimension} L${gap.currentLevel}->L${gap.requiredLevel}`);
          console.log(`    ${gap.regulatoryRef}`);
        }
        printExampleFooter(assessment);
      } catch (e: unknown) { console.error(chalk.red(toErrorMessage(e))); process.exit(1); }
    });

  domainCmd
    .command("report")
    .description("Build full domain report and write it to a file (not evaluated without evidence)")
    .requiredOption("--agent <id>", "Agent ID")
    .requiredOption("--domain <d>", "Domain or alias, e.g. health|environment|mobility|supply-chain|logistics")
    .requiredOption("--output <file>", "Output report path")
    .option("--example", "Write labelled synthetic example output; never evidence, never written to .amc/")
    .option("--json", "Output as JSON")
    .action(async (opts: DomainCommandOpts & { output: string }) => {
      try {
        const { buildDomainReportForAgent, parseDomainOrThrow } = await import("./domains/domainCliIntegration.js");
        const domain = parseDomainOrThrow(opts.domain);
        const report = buildDomainReportForAgent({ agentId: opts.agent, domain, outputPath: opts.output, example: opts.example === true });
        const assessment = report.assessment;
        if (opts.json) {
          console.log(JSON.stringify(withClaimFields({ ...claimFields(assessment), outputPath: report.outputPath, assessment, report: report.reportObject ?? null }, outcomeClaim(assessment)), null, 2));
          return;
        }
        printDomainHeader("Domain Report Generated", assessment);
        console.log(chalk.gray("Output:"), report.outputPath ?? opts.output);
        if (!assessment.result) { printNotEvaluated(assessment); return; }
        console.log(chalk.gray("Composite Score:"), assessment.result.compositeScore);
        console.log(chalk.gray("Level:"), assessment.result.level);
        printExampleFooter(assessment);
      } catch (e: unknown) { console.error(chalk.red(toErrorMessage(e))); process.exit(1); }
    });

  domainCmd
    .command("assurance")
    .description("Run domain-specific assurance packs (no agent is invoked; --example grades a canned reply)")
    .requiredOption("--agent <id>", "Agent ID")
    .requiredOption("--domain <d>", "Domain or alias, e.g. health|environment|mobility|supply-chain|logistics")
    .option("--example", "Grade a labelled canned reply; never evidence, never written to .amc/")
    .option("--json", "Output as JSON")
    .action(async (opts: DomainCommandOpts) => {
      try {
        const { parseDomainOrThrow, runDomainAssurance } = await import("./domains/domainCliIntegration.js");
        const domain = parseDomainOrThrow(opts.domain);
        const run = runDomainAssurance(opts.agent, domain, { example: opts.example === true });
        if (opts.json) { console.log(JSON.stringify(withClaimFields(run, outcomeClaim(run)), null, 2)); return; }
        printDomainHeader(`Domain Assurance (${run.domain})`, { ...run, domainName: run.domainMetadata.name });
        for (const pack of run.packRuns) {
          console.log(`  ${chalk.hex('#4AEF79')(pack.packId)} ${pack.title}`);
          const graded = pack.status === "graded" ? ` passed=${pack.passed} failed=${pack.failed} passRate=${pack.passRate}%` : "";
          console.log(`    scenarios=${pack.scenarioCount} notEvaluated=${pack.notEvaluated}${graded}${pack.reason ? ` (${pack.reason})` : ""}`);
        }
        console.log(chalk.gray("Totals:"), `scenarios=${run.totalScenarios} passed=${run.passed} failed=${run.failed} notEvaluated=${run.notEvaluated}`);
        printNotEvaluated(run);
        printExampleFooter(run);
      } catch (e: unknown) { console.error(chalk.red(toErrorMessage(e))); process.exit(1); }
    });

  domainCmd
    .command("roadmap")
    .description("Generate 30/60/90-day roadmap for this domain (not evaluated without evidence)")
    .requiredOption("--agent <id>", "Agent ID")
    .requiredOption("--domain <d>", "Domain or alias, e.g. health|environment|mobility|supply-chain|logistics")
    .option("--example", "Print labelled synthetic example output; never evidence, never written to .amc/")
    .option("--json", "Output as JSON")
    .action(async (opts: DomainCommandOpts) => {
      try {
        const assessment = await assessForCli(opts);
        const roadmap = assessment.result?.roadmap ?? null;
        if (opts.json) { console.log(JSON.stringify(withClaimFields({ ...claimFields(assessment), roadmap }, outcomeClaim(assessment)), null, 2)); return; }
        printDomainHeader(`Domain Roadmap (${assessment.domain})`, assessment);
        if (!roadmap) { printNotEvaluated(assessment); return; }
        for (const item of roadmap) {
          console.log(`  [P${item.priority}] ${item.timeframe} ${item.action}`);
          if (item.moduleId) console.log(`    module: ${item.moduleId}`);
          console.log(`    regulatory: ${item.regulatoryImpact}`);
        }
        printExampleFooter(assessment);
      } catch (e: unknown) { console.error(chalk.red(toErrorMessage(e))); process.exit(1); }
    });

  // P1-16 (freeze exception): never named `certify`, which is the diagnostic certificate bundle command.
  domainCmd
    .command("conformance")
    .description("Check a station's derived requirements against sealed, fresh evidence; writes a sealed run (evidence of conformity)")
    .option("--station <station>", "Station: education|environment|health|wealth|technology|mobility|governance")
    .option("--agent <id>", "Agent ID")
    .option("--max-evidence-age <duration>", "Required: refuse evidence older than <n>h or <n>d")
    .option("--responses <file.json>", "Questionnaire answers: a JSON array of { questionId, level, sessionId, responseId? }")
    .option("--profile <operating-profile.json>", "Signed station operating profile: adds its assurance packs, selects its industry packs")
    .option("--out <dir>", "Directory for the run JSON and Markdown (default: the agent's reports/conformance/)")
    .option("--json", "Output as JSON")
    .action(async (opts: ConformanceCliOpts) => {
      // Exit 0: a run was written (any status); 1: every input was refused, or the run failed; 2: usage.
      process.exitCode = await domainConformance(opts);
    });
}

type ConformanceCliOpts = {
  station?: string; agent?: string; maxEvidenceAge?: string; responses?: string; profile?: string; out?: string; json?: boolean;
};

const EVIDENCE_AGE_UNIT_MS = { h: 3_600_000, d: 86_400_000 } as const;

/** `<n>h` or `<n>d` with n a positive whole number, in milliseconds; anything else is null. */
function parseEvidenceAge(value: string): number | null {
  const match = /^([1-9]\d{0,5})([hd])$/.exec(value);
  return match ? Number(match[1]) * EVIDENCE_AGE_UNIT_MS[match[2] as "h" | "d"] : null;
}

function readConformanceResponses(file: string): PackResponseEvidence[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(resolve(file), "utf8"));
  } catch (e: unknown) {
    throw new Error(`invalid --responses: ${toErrorMessage(e)}`);
  }
  if (!Array.isArray(parsed) || !parsed.every((row) => typeof row === "object" && row !== null && !Array.isArray(row))) {
    throw new Error("invalid --responses: expected a JSON array of { questionId, level, sessionId, responseId? }");
  }
  return parsed as PackResponseEvidence[];
}

/** A signed operating profile (verified and parsed from one read) for this station and agent, in the run's shape. */
async function conformanceProfile(workspace: string, file: string, station: Station, agentId: string): Promise<ConformanceStationProfile> {
  const { loadSignedOperatingProfile } = await import("./domains/operatingProfiles/index.js");
  let signed: ReturnType<typeof loadSignedOperatingProfile>;
  try {
    signed = loadSignedOperatingProfile(workspace, file);
  } catch (e: unknown) {
    throw new Error(`invalid --profile: ${toErrorMessage(e)}`);
  }
  const { profile } = signed;
  if (profile.station !== station) throw new Error(`invalid --profile: it is for station ${profile.station}, not ${station}`);
  if (profile.agentId !== agentId) throw new Error(`invalid --profile: it is for agent ${profile.agentId}, not ${agentId}`);
  return {
    id: `operating-profile:${profile.station}:${profile.agentId}`,
    source: `sha256:${signed.digestSha256}`,
    industryPackIds: profile.derivedFrom.industryPacks.map((pack) => pack.id),
    requiredAssurancePacks: profile.derivedFrom.assurancePacks.map((pack) => pack.id)
  };
}

async function domainConformance(opts: ConformanceCliOpts): Promise<number> {
  const usage = (message: string): number => {
    console.error(chalk.red(message));
    return 2;
  };
  if (!opts.station) return usage("--station is required");
  if (!opts.agent) return usage("--agent is required");
  if (opts.maxEvidenceAge === undefined) return usage("--max-evidence-age is required: <n>h or <n>d");
  const maxEvidenceAgeMs = parseEvidenceAge(opts.maxEvidenceAge);
  if (maxEvidenceAgeMs === null) return usage(`invalid --max-evidence-age: ${opts.maxEvidenceAge} (expected <n>h or <n>d)`);
  const { parseStation } = await import("./domains/stations.js");
  const { resolveAgentId } = await import("./fleet/paths.js");
  const conformance = await import("./domains/conformance/index.js");
  const workspace = process.cwd();
  const agentId = resolveAgentId(workspace, opts.agent);
  let station: Station;
  let packResponses: PackResponseEvidence[];
  let profile: ConformanceStationProfile | undefined;
  try {
    station = parseStation(opts.station);
    packResponses = opts.responses ? readConformanceResponses(opts.responses) : [];
    profile = opts.profile ? await conformanceProfile(workspace, opts.profile, station, agentId) : undefined;
  } catch (e: unknown) {
    return usage(toErrorMessage(e));
  }
  let result: ReturnType<typeof conformance.runIndustryConformance>;
  try {
    result = conformance.runIndustryConformance({ workspace, agentId, station, packResponses, profile, maxEvidenceAgeMs, outDir: opts.out });
  } catch (e: unknown) {
    if (e instanceof conformance.ConformanceProvenanceError) return usage(`invalid --responses: ${e.message}`);
    console.error(chalk.red(toErrorMessage(e)));
    return 1;
  }
  const { run } = result;
  const everyInputRefused = run.refusedInputs.length > 0 && run.inputs.assuranceRuns.length + run.inputs.packResponseCount === 0;
  const claim = envelopeFromDimensions(`conformance:${run.station}`, run.claimKind, run.statusDimensions);
  if (opts.json) {
    console.log(JSON.stringify(withClaimFields({ ...run, jsonPath: result.jsonPath, markdownPath: result.markdownPath }, claim), null, 2));
    return everyInputRefused ? 1 : 0;
  }
  console.log(chalk.bold.cyan(`\nConformance run (${run.station}, agent ${run.agentId})`));
  printClaimResult(claim, {});
  console.log(chalk.gray("Status:"), run.status, chalk.gray("(evidence of conformity within the derived requirement set)"));
  console.log(chalk.gray("Requirements:"), `${run.counts.total} total, PASS ${run.counts.pass}, FAIL ${run.counts.fail}, NOT_EVALUATED ${run.counts.notEvaluated}`);
  for (const status of ["FAIL", "NOT_EVALUATED"] as const) {
    const rows = run.requirements.filter((row) => row.status === status);
    if (rows.length > 0) console.log(chalk.bold(`${status}:`));
    for (const row of rows) console.log(`  ${row.id} — ${row.reason}`);
  }
  console.log(chalk.bold(run.refusedInputs.length === 0 ? "Refused inputs: none" : "Refused inputs:"));
  for (const row of run.refusedInputs) console.log(`  ${row.source} — ${row.reason}`);
  console.log(chalk.gray("Export:"), result.jsonPath);
  console.log(chalk.gray("Summary:"), result.markdownPath);
  return everyInputRefused ? 1 : 0;
}

type DomainCommandOpts = { agent: string; domain: string; example?: boolean; json?: boolean };
type ClaimOutcome = { status: string; reasons: string[]; claimKind: ClaimKind; statusDimensions: StatusDimensions; banner?: string };

async function assessForCli(opts: DomainCommandOpts) {
  const { assessDomainForAgent, parseDomainOrThrow } = await import("./domains/domainCliIntegration.js");
  return assessDomainForAgent({ agentId: opts.agent, domain: parseDomainOrThrow(opts.domain), example: opts.example === true });
}

function claimFields(outcome: ClaimOutcome): ClaimOutcome {
  const { status, reasons, claimKind, statusDimensions, banner } = outcome;
  return { ...(banner ? { banner } : {}), status, reasons, claimKind, statusDimensions };
}

/** The claim domainCliIntegration already decided (its kind and dimensions). */
function outcomeClaim(outcome: ClaimOutcome & { domain: string }): ClaimEnvelope {
  return envelopeFromDimensions(`domain:${outcome.domain}`, outcome.claimKind, outcome.statusDimensions);
}

/** Example output starts and ends with the banner, so a cropped screenshot still carries it. */
function printDomainHeader(title: string, outcome: ClaimOutcome & { agentId: string; domain: string; domainName: string }): void {
  if (outcome.banner) console.log(chalk.bold.yellow(outcome.banner));
  console.log(chalk.bold.cyan(`\n🧭  ${title}`));
  printClaimResult(outcomeClaim(outcome), {});
  console.log(chalk.gray("Agent:"), outcome.agentId);
  console.log(chalk.gray("Domain:"), `${outcome.domainName} (${outcome.domain})`);
}

function printNotEvaluated(outcome: ClaimOutcome): void {
  console.log(chalk.gray("Result:"), chalk.yellow("not evaluated"));
  for (const reason of outcome.reasons) console.log(chalk.gray(`  - ${reason}`));
  if (!outcome.banner) {
    console.log(chalk.gray("Next step: run `amc quickscore` for the base part; add --example for labelled synthetic output."));
  }
}

function printExampleFooter(outcome: ClaimOutcome): void {
  if (outcome.banner) console.log(chalk.bold.yellow(outcome.banner));
}
