import { embeddingSelectionHtml } from "./embeddingSelectionHtml.js";
import { registerGroupOutcomeCli } from "./groupOutcomeCli.js";
import type { Command } from "commander";
import { readFileBounded } from "../utils/boundedRead.js";
import { localObservabilityPrincipal } from "../auth/observabilityPrincipal.js";
import { embeddingCohort } from "./embeddingCohorts.js";
import { predictionCohortReport } from "./predictionCohorts.js";

export function registerPredictionCohortCommands(observe: Command) {
  const model = observe
    .command("model")
    .description("Analyze a local export of scoped model predictions and delayed outcomes");
  registerGroupOutcomeCli(model);
  function ownerInput(file: string, token: string): unknown {
    const actor = localObservabilityPrincipal(process.cwd(), token);
    if (!actor.roles.includes("OWNER") || actor.roles.includes("AGENT"))
      throw new Error("A tracked human workspace owner is required.");
    return JSON.parse(readFileBounded(file, 16 * 1024 * 1024).toString("utf8"));
  }
  model
    .command("neighbors <file>")
    .requiredOption("--project <id>")
    .requiredOption("--session-token-file <path>")
    .requiredOption("--anchor <id>")
    .requiredOption("--seed <number>", "Projection and sample seed", Number)
    .option("--html", "Render a standalone accessible plot and table to standard output")
    .option("--neighbors <count>", "Nearest examples from the bounded sample", Number, 10)
    .option("--max-rows <count>", "Maximum plotted sample including anchor", Number, 200)
    .action((file, opts) => {
      const result = embeddingCohort(ownerInput(file, opts.sessionTokenFile), {
        project: opts.project,
        seed: opts.seed,
        anchor: opts.anchor,
        neighbors: opts.neighbors,
        maxRows: opts.maxRows,
      });
      console.log(opts.html ? embeddingSelectionHtml(result) : JSON.stringify(result, null, 2));
    });
  model
    .command("cohorts <file>")
    .requiredOption("--project <id>")
    .requiredOption("--session-token-file <path>")
    .action((file, opts) => {
      console.log(
        JSON.stringify(predictionCohortReport(ownerInput(file, opts.sessionTokenFile), opts.project), null, 2)
      );
    });
}
