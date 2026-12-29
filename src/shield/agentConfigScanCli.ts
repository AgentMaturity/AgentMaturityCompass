import { resolve } from "node:path";
import chalk from "chalk";
import { safety } from "../cliFormat.js";
import { writeFileAtomic } from "../utils/fs.js";
import { scanAgentConfig } from "./agentConfigScanner.js";
import { renderRuleCoverage, safeRuleCoverage } from "../rules/ruleCoverage.js";

export function runAgentConfigScanCli(params: {
  dir?: string;
  now: number;
  json?: boolean;
  out?: string;
}): void {
  const root = resolve(params.dir ?? process.cwd());
  const result = scanAgentConfig({ root, now: params.now });
  // HL-01: the commands and hosts read from the instruction files sit beside the scan, after its receipt hash: not a finding, not scored, not in the hash.
  const ruleTargets = safeRuleCoverage(root);
  const saved = { ...result, ruleTargets };
  if (params.out) {
    writeFileAtomic(resolve(params.out), JSON.stringify(saved, null, 2), 0o644);
    console.log(chalk.green(`Agent-config scan saved to: ${params.out}`));
  }
  if (params.json) {
    console.log(JSON.stringify(saved, null, 2));
    if (result.aggregateRisk === "BLOCK") process.exitCode = 1;
    return;
  }
  const rules = renderRuleCoverage(ruleTargets).join("\n");
  console.log(chalk.bold.cyan("\n🛡️  Agent Config Security Scan"));
  console.log(chalk.gray("Path:"), root);
  console.log(chalk.gray("Files scanned:"), result.filesScanned.length);
  if (result.securityLevel === null) {
    console.log(chalk.yellow("Nothing to assess: no agent configuration (CLAUDE.md, AGENTS.md, settings, hooks, MCP or agent definitions) was found here, so there is no level or score."));
    console.log(chalk.gray("Next: run this in the folder your agent works in, or pass that folder as the argument."));
    console.log(rules);
    return;
  }
  console.log(chalk.gray("Security level:"), safety(result.securityLevel, `${result.securityLevel} — ${result.riskLabel}`));
  console.log(chalk.gray("Score:"), `${result.securityScore}/100`);
  console.log(chalk.gray("Aggregate:"), safety(result.aggregateRisk, result.aggregateRisk));
  const order = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFO: 4 } as const;
  for (const f of result.findings) {
    const sc = f.severity === "CRITICAL" ? chalk.red : f.severity === "HIGH" ? chalk.yellow : chalk.gray;
    console.log(`  ${sc(f.severity)} [${f.category}] ${f.title} — ${f.file}`);
  }
  void order;
  console.log(chalk.gray("Receipt hash:"), result.receiptHash.slice(0, 16) + "...");
  console.log(rules);
  if (result.aggregateRisk === "BLOCK") process.exitCode = 1;
}
