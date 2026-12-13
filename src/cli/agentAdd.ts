import type { Command } from "commander";
import chalk from "chalk";
import inquirer from "inquirer";
import { addAgentInteractive } from "../fleet/registry.js";
import { agentAddFromObserved } from "../fleet/fleetCli.js";
import { reviewPresetProposal } from "../presets/presetProposals.js";

interface AddOptions {
  fromObserved?: string; owner?: string; preset?: string; description?: string; clonePreset?: string; approvePreset?: string;
}

export function registerAgentAdd(agent: Command): void {
  agent.command("add")
    .description("Add a fleet agent or preview a local native preset for separate approval")
    .option("--from-observed <agentId>", "register an agent AMC has already seen, by its id (see: amc fleet status --inventory)")
    .option("--owner <name>", "the person or team answerable for the agent (with --from-observed)")
    .option("--preset <id>", "preview a native stub preset without enabling it")
    .option("--description <text>", "describe the preset without granting tools")
    .option("--clone-preset <source>", "copy a signed local stub preset")
    .option("--approve-preset <digest>", "sign the exact reviewed preview with the workspace auditor key")
    .action(async (opts: AddOptions) => {
      const workspace = process.cwd();
      if ([opts.preset, opts.description, opts.clonePreset, opts.approvePreset].some(value => value !== undefined)) {
        if (!opts.preset || opts.owner !== undefined || opts.fromObserved !== undefined) {
          throw new Error("Use --preset <id> separately from fleet registration.");
        }
        let description = opts.description;
        if (description === undefined && !opts.clonePreset && !opts.approvePreset && process.stdin.isTTY) {
          const answer = await inquirer.prompt([{ type: "input", name: "description", message: "Describe your local preset" }]);
          description = answer.description;
        }
        const result = await reviewPresetProposal(workspace, { id: opts.preset, description, clone: opts.clonePreset, approve: opts.approvePreset });
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      if (opts.fromObserved !== undefined) return agentAddFromObserved(workspace, opts.fromObserved, opts.owner);
      const created = await addAgentInteractive(workspace);
      console.log(chalk.green(`Agent added: ${created.agentId}`));
      console.log(`Config: ${created.configPath}`);
      console.log(`Config signature: ${created.configSigPath}`);
      console.log(`Target: ${created.targetPath}`);
    });
}
