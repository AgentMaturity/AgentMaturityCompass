import type { Command } from "commander";
import { writeFileSync } from "node:fs";
import { canonicalize } from "../utils/json.js";
import { prepareTrainingSelection, previewTrainingSelection } from "./trainingSelection.js";
export function registerTrainingSelectionCli(dataset: Command) {
  const prepare = dataset
    .command("training")
    .description("Prepare a consent-scoped local file from an admitted frozen experiment");
  const scope = (cmd: Command) =>
    cmd
      .requiredOption("--project <id>")
      .requiredOption("--agent <id>")
      .requiredOption("--experiment <id>")
      .requiredOption("--policy <path>")
      .requiredOption("--rights-file <path>")
      .requiredOption("--session-token-file <path>");
  const input = (o: Record<string, string>) => ({
    workspace: process.cwd(),
    project: o.project!,
    agent: o.agent!,
    experiment: o.experiment!,
    policy: o.policy!,
    rightsFile: o.rightsFile!,
    token: o.sessionTokenFile!,
  });
  scope(prepare.command("preview")).action((o) => {
    console.log(JSON.stringify(previewTrainingSelection(input(o)), null, 2));
  });
  scope(prepare.command("export"))
    .requiredOption("--confirm <digest>")
    .requiredOption("--out <file>")
    .action(async (o) => {
      const result = await prepareTrainingSelection(input(o), o.confirm);
      writeFileSync(o.out, canonicalize(result), { flag: "wx", mode: 0o600, flush: true });
      console.log(JSON.stringify({ out: o.out, digest: o.confirm, examples: result.payload.examples.length }));
    });
}
