import chalk from "chalk";
import { Command } from "commander";
import { writeFileSync } from "node:fs";
import { toErrorMessage } from "../utils/errors.js";
import { applyDomainToAgent } from "./domainApply.js";
import { domainControlMappingText } from "./domainControlMapping.js";
import { getPackById } from "./industryPacks.js";
import { loadResponses } from "./packResponses.js";
import {
  buildIndustryPackAudit,
  industryPackAuditClaim,
  renderIndustryPackAuditMarkdown,
  normalizeAuditFramework,
  signIndustryPackAudit,
  type IndustryPackAuditSignature,
} from "./industryPackAudit.js";
import { printLabelledReport, withClaimFields } from "../cli/claimOutput.js";
import { activateOperatingProfile } from "./operatingProfiles/operatingProfileActivation.js";
import { inspectOperatingProfileForSigning, signOperatingProfile } from "./operatingProfiles/operatingProfileSignature.js";

function collectComplianceFrameworks(value: string, previous: string[] = []): string[] {
  const next = value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return [...previous, ...next];
}

/** What a signed write prints: who signed, what the signature does not prove, and how to verify it. */
function signedBundleLines(path: string, signature: IndustryPackAuditSignature): string[] {
  const signer = signature.envelope ? ` (${signature.envelope.signer.type}, ${signature.envelope.signer.attestationLevel})` : "";
  return [
    chalk.green(`\nSigned industry-pack audit written: ${path}`),
    `  Signer: auditor key ${signature.keyFingerprint}${signer}`,
    "  Answers: self-reported. The signature shows who produced this file and that it is unchanged, not that the answers are true.",
    `  Verify: amc audit binder verify ${path} --pubkey <recorded-auditor.pub>`
  ];
}

interface OperatingProfileFlags {
  agent: string;
  signProfile?: string;
  activateProfile?: string;
  allowWidening?: boolean;
  dryRun?: boolean;
  json?: boolean;
}

/** --sign-profile signs a reviewed profile; --activate-profile activates a signed one. --dry-run writes nothing. */
function runOperatingProfileFlags(opts: OperatingProfileFlags): void {
  const workspace = process.cwd();
  const signed = opts.signProfile === undefined ? null
    : opts.dryRun ? { ...inspectOperatingProfileForSigning(workspace, opts.signProfile), written: false }
    : { sigPath: signOperatingProfile(workspace, opts.signProfile), written: true };
  const activation = opts.activateProfile === undefined ? null : activateOperatingProfile({
    workspacePath: workspace,
    profilePath: opts.activateProfile,
    agentId: opts.agent,
    dryRun: opts.dryRun,
    allowWidening: opts.allowWidening
  });
  if (opts.json) {
    console.log(JSON.stringify({ signed, activation }, null, 2));
    return;
  }
  if (signed) {
    console.log("digestSha256" in signed
      ? `Would sign ${signed.profilePath} (sha256 ${signed.digestSha256}) as ${signed.sigPath}`
      : chalk.green(`Operating profile signed: ${signed.sigPath}`));
  }
  if (activation) {
    console.log(chalk.bold.cyan(activation.dryRun ? "\nOperating profile activation (dry-run, nothing written)" : "\nOperating profile activated"));
    for (const config of activation.configs) {
      console.log(`  ${config.config}: ${config.path} sha256 ${config.sha256 ?? "(set when written)"}`);
    }
    for (const widening of activation.widenings) console.log(chalk.yellow(`  weakens ${widening}`));
    if (activation.notesDropped) {
      console.log(chalk.gray("Notes the activation drops (the profile's controls replace these; not a widening):"));
      for (const dropped of activation.notesDropped) console.log(`  drops ${dropped}`);
    }
    if (activation.recordPath) console.log(chalk.gray("Activation record:"), activation.recordPath);
  }
  console.log(chalk.gray("Self-reported configuration: a signature shows who signed the profile and that it is unchanged, not that its values are correct."));
}

export function registerDomainApplyCommand(domainCmd: Command): void {
  domainCmd
    .command("apply")
    .description("Apply domain-specific guardrails and industry pack rules to an agent")
    .requiredOption("--agent <id>", "Agent ID")
    .option("--domain <domain>", "Domain ID (health|education|environment|mobility|governance|technology|wealth)")
    .option("--pack <packId>", "Specific industry pack ID (for example: clinical-trials)")
    .option("--dry-run", "Preview changes without writing files", false)
    .option(
      "--compliance <frameworks>",
      "Compliance frameworks (comma-separated or repeated, e.g. EU_AI_ACT,ISO_42001)",
      collectComplianceFrameworks,
      []
    )
    .option("--file <path>", "Explicit agent config file to update")
    .option("--profile-out <path>", "Where to write the station operating profile (default: amc-operating-profiles/<agent>/<station>.operating-profile.json; never under .amc/)")
    .option("--sign-profile <path>", "Sign a reviewed operating profile with the workspace auditor key (writes <path>.sig; refuses an inconsistent profile)")
    .option("--activate-profile <path>", "Activate a signed operating profile for --agent into the six signed configs under .amc/ (refuses unsigned, edited, foreign-signed, inconsistent or weakening profiles)")
    .option("--allow-widening", "With --activate-profile: accept fragments weaker than the current signed configs, after review", false)
    .option("--audit", "Produce an auditor-ready Industry Pack audit (self-reported answers) for --pack", false)
    .option("--responses <path>", "JSON file of { questionId: level } self-reported answers (1-5): scores --audit, and without --audit proposes each pack's lowest-answered questions (default: no answers; every question is not evaluated)")
    .option("--framework <id>", "Limit the audit crosswalk to one framework (eu_ai_act|nist|iso42001|soc2|sector)")
    .option("--audit-bundle <path>", "Write the audit bundle JSON, signed by the workspace auditor key")
    .option("--no-sign", "Write --audit-bundle as checksum only, not signed")
    .option("--json", "Output as JSON")
    .action(async (opts: {
      agent: string;
      domain?: string;
      pack?: string;
      dryRun?: boolean;
      compliance: string[];
      file?: string;
      profileOut?: string;
      signProfile?: string;
      activateProfile?: string;
      allowWidening?: boolean;
      audit?: boolean;
      responses?: string;
      framework?: string;
      auditBundle?: string;
      sign: boolean;
      json?: boolean;
    }) => {
      try {
        if (opts.audit) {
          if (!opts.pack) {
            console.error(chalk.red("--audit requires --pack <packId>. List packs with `amc domain pack list`."));
            process.exit(1);
            return;
          }
          const pack = getPackById(opts.pack);
          if (!pack) {
            console.error(chalk.red(`Unknown industry pack: ${opts.pack}`));
            process.exit(1);
            return;
          }
          let framework;
          if (opts.framework) {
            framework = normalizeAuditFramework(opts.framework);
            if (!framework) {
              console.error(chalk.red(`Unknown framework: ${opts.framework} (use eu_ai_act|nist|iso42001|soc2|sector)`));
              process.exit(1);
              return;
            }
          }
          const responses = opts.responses ? loadResponses(opts.responses) : {};
          let auditReport = buildIndustryPackAudit({ pack, responses, now: Date.now(), frameworkFilter: framework });
          if (opts.auditBundle && opts.sign) {
            try {
              auditReport = signIndustryPackAudit(process.cwd(), auditReport);
            } catch (error: unknown) {
              const fix = auditReport.overall.claimKind === "synthetic_example"
                ? "Pass your answers with --responses" : "Unlock the vault (AMC_VAULT_PASSPHRASE)";
              console.error(chalk.red(`Cannot sign the industry-pack audit: ${toErrorMessage(error)}. ${fix} or pass --no-sign for a checksum-only bundle.`));
              process.exit(1);
              return;
            }
          }
          if (opts.auditBundle) {
            writeFileSync(opts.auditBundle, JSON.stringify(auditReport, null, 2));
          }
          if (opts.json) {
            console.log(JSON.stringify(withClaimFields(auditReport, industryPackAuditClaim(auditReport)), null, 2));
            return;
          }
          printLabelledReport(renderIndustryPackAuditMarkdown(auditReport));
          if (opts.auditBundle) {
            const lines = auditReport.signature
              ? signedBundleLines(opts.auditBundle, auditReport.signature)
              : [chalk.yellow(`\nAudit bundle written: ${opts.auditBundle} (checksum only — not signed)`)];
            console.log(lines.join("\n"));
          }
          return;
        }

        if (opts.signProfile !== undefined || opts.activateProfile !== undefined) {
          runOperatingProfileFlags(opts);
          return;
        }

        const result = await applyDomainToAgent({
          agentId: opts.agent,
          domain: opts.domain,
          packId: opts.pack,
          dryRun: opts.dryRun,
          compliance: opts.compliance.length > 0 ? opts.compliance : undefined,
          targetFile: opts.file,
          responses: opts.responses ? loadResponses(opts.responses) : undefined,
          workspacePath: process.cwd(),
          profileOut: opts.profileOut
        });

        if (opts.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }

        const header = result.dryRun ? "🧭  Domain Apply (dry-run)" : "🧭  Domain Apply";
        console.log(chalk.bold.cyan(`\n${header}`));
        console.log(chalk.gray("Agent:"), result.agentId);
        console.log(chalk.gray("Domain:"), result.domain);
        console.log(chalk.gray("Packs Applied:"), result.packsApplied.join(", "));
        console.log(chalk.gray("Guardrails Generated:"), result.guardrailsGenerated);
        console.log(chalk.gray("Proposed Controls (not enforced by AMC):"), result.guardrailsProposed.length);
        for (const mapping of result.experimentalControlMappings) console.log(`  ${domainControlMappingText(mapping)}`);
        console.log(chalk.gray("Assessment:"), `not evaluated (${result.assessment.reasons.join("; ")})`);
        if (result.complianceFrameworks.length > 0) {
          console.log(chalk.gray("Compliance Frameworks:"), result.complianceFrameworks.join(", "));
        }
        if (result.configFileUpdated) {
          console.log(
            chalk.gray(result.dryRun ? "Config File (would update):" : "Config File Updated:"),
            result.configFileUpdated
          );
        }
        const profile = result.operatingProfile;
        if (profile.kept) {
          console.log(chalk.gray("Operating Profile:"), `${profile.path} is signed or differs from AMC's own profile, so AMC left it as it is.`);
          console.log("  To write AMC's own profile beside it, run this command again with --profile-out <path> and another file name.");
          return;
        }
        console.log(
          chalk.gray(profile.written ? "Operating Profile:" : "Operating Profile (would write):"),
          `${profile.path} (tier=${profile.riskTier}; sign with the commands in its operatorFlow)`
        );
      } catch (error: unknown) {
        console.error(chalk.red(toErrorMessage(error)));
        process.exit(1);
      }
    });
}
