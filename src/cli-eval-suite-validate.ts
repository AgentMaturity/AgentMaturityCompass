/**
 * HL-14: `amc eval suite validate <suite>`: grades each task's bare fixture and its reference solution with the
 * evaluator's checks (src/eval/suiteValidate.ts). Exit 0 when every task holds, 1 when one fails or cannot be
 * validated, 2 when the suite does not load. It writes no ledger row and no results file.
 */
import type { Command } from "commander";
import chalk from "chalk";
import type { SuiteValidation } from "./eval/suiteValidate.js";
import { oneLineText } from "./utils/terminalEscape.js";

const t = (value: string): string => oneLineText(value, 300);

function printValidation(report: SuiteValidation): void {
  console.log(chalk.bold(`Validation of suite ${t(report.suiteId)}`));
  for (const task of report.tasks) {
    const colour = task.status === "holds" ? chalk.green : task.status === "fails" ? chalk.red : chalk.yellow;
    console.log(colour(`  task ${t(task.taskId)}: ${task.status === "cannot-be-validated" ? "cannot be validated" : task.status}`));
    for (const reason of task.reasons) console.log(`    - ${t(reason)}`);
    if (task.referenceState === "not provided") console.log(chalk.gray("    reference: not provided"));
    for (const check of task.notChecked) console.log(chalk.gray(`    not checked: ${t(check.criterion)} ${check.type}, ${check.why}`));
  }
}

async function validateAction(suitePath: string, opts: { json?: boolean; unsafeUnconfinedGraders?: boolean }): Promise<void> {
  const { loadEvalSuite } = await import("./eval/suiteLoader.js");
  const { validateSuite } = await import("./eval/suiteValidate.js");
  let loaded;
  try { loaded = loadEvalSuite(suitePath); } catch (error) {
    console.error(chalk.red(`eval suite validate: the suite does not load: ${t(error instanceof Error ? error.message : String(error))}`));
    process.exitCode = 2;
    return;
  }
  const report = await validateSuite(loaded, { workspace: process.cwd(), allowUnconfined: opts.unsafeUnconfinedGraders === true });
  if (opts.json === true) console.log(JSON.stringify(report, null, 2)); else printValidation(report);
  process.exitCode = report.ok ? 0 : 1;
}

export function registerValidate(suite: Command): void {
  suite
    .command("validate")
    .description("Grade each task's bare fixture and its reference solution: a task must not pass without work, and its reference must pass. Only required checks decide.")
    .argument("<suite>", "suite YAML (amc.eval-suite/v1)")
    .option("--unsafe-unconfined-graders", "run script/tests checks WITHOUT an OS sandbox when none is available")
    .option("--json", "Output as JSON")
    .action(async (suitePath: string, opts: { json?: boolean; unsafeUnconfinedGraders?: boolean }) => {
      try { await validateAction(suitePath, opts); } catch (error) {
        console.error(chalk.red(`eval suite validate failed: ${t(error instanceof Error ? error.message : String(error))}`));
        process.exitCode = 1;
      }
    });
}
