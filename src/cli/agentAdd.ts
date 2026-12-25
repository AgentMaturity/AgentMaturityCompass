import type { Command } from "commander";
import chalk from "chalk";
import inquirer from "inquirer";
import { addAgentInteractive } from "../fleet/registry.js";
import { agentAddFromObserved } from "../fleet/fleetCli.js";
import { reviewPresetProposal } from "../presets/presetProposals.js";

interface AddOptions {
  json?: boolean; practiceTarget?: string; conversationTarget?: string; model?: string; approveTarget?: string; revokeTarget?: string;
  fromObserved?: string; owner?: string; preset?: string; description?: string; clonePreset?: string; approvePreset?: string;
}

export function registerAgentAdd(agent: Command): void {
  agent.command("add")
    .description("Add a fleet agent or preview a local native preset for separate approval")
    .option("--json", "return gateway practice connection details in JSON")
    .option("--practice-target <agentId>", "review a signed gateway agent for the ten fictional inbox checks")
    .option("--conversation-target <agentId>", "review a signed gateway for separately approved conversation scripts")
    .option("--model <id>", "model on the registered practice or conversation target")
    .option("--approve-target <digest>", "approve the reviewed gateway target for 30 days without sending a prompt")
    .option("--revoke-target <id>", "withdraw an earlier practice approval")
    .option("--from-observed <agentId>", "register an agent AMC has already seen, by its id (see: amc fleet status --inventory)")
    .option("--owner <name>", "the person or team answerable for the agent (with --from-observed)")
    .option("--preset <id>", "preview a native stub preset without enabling it")
    .option("--description <text>", "describe the preset without granting tools")
    .option("--clone-preset <source>", "copy a signed local stub preset")
    .option("--approve-preset <digest>", "sign the exact reviewed preview with the workspace auditor key")
    .action(async (opts: AddOptions) => {
      const workspace = process.cwd();
      if ([opts.practiceTarget, opts.conversationTarget, opts.model, opts.approveTarget, opts.revokeTarget].some(value => value !== undefined)) {
        const agentId = opts.conversationTarget ?? opts.practiceTarget;
        const purpose = opts.conversationTarget === undefined ? "practice" : "conversation";
        if (Object.keys(opts).some(key => !["practiceTarget", "conversationTarget", "model", "approveTarget", "revokeTarget", "json"].includes(key)) ||
            (opts.practiceTarget !== undefined && opts.conversationTarget !== undefined) ||
            (opts.revokeTarget === undefined ? !agentId || !opts.model : Object.keys(opts).some(key => !["revokeTarget", "json"].includes(key))))
          throw new Error("Choose one --practice-target or --conversation-target with --model and optional --approve-target, or --revoke-target alone.");
        const { loadTrustContext } = await import("../trust/trustContext.js");
        const { registerTarget, reviewTarget, revokeTarget } = await import("../targets/practiceTarget.js");
        const trust = loadTrustContext();
        const result = opts.revokeTarget !== undefined ? revokeTarget(workspace, trust, opts.revokeTarget)
          : opts.approveTarget !== undefined ? registerTarget(workspace, trust, agentId!, opts.model!, opts.approveTarget, purpose)
          : reviewTarget(workspace, trust, agentId!, opts.model!, purpose);
        if (opts.json) console.log(JSON.stringify(result, null, 2));
        else if ("digest" in result) {
          console.log(`Review ${result.agentId} with ${result.model} at ${result.destination}. No prompt was sent.`);
          if ("revokeCommand" in result) {
            console.log("This allows up to eight prompts per reviewed script. Use an isolated test agent. Sent messages cannot be recalled.");
            console.log(`To stop future turns after approval, use ${result.revokeCommand}`);
          }
          console.log(`To approve this test connection for 30 days, repeat the command with --approve-target ${result.digest}`);
        } else if ("revoked" in result) console.log(`Approval removed for ${result.targetId}.`);
        else if (purpose === "conversation") {
          console.log(`Conversation target approved until ${new Date(result.expiresAt).toISOString()}. No prompt was sent.`);
          console.log(`Stop future turns with ${result.revokeCommand}. Messages already sent cannot be recalled.`);
          console.log(`To review a script, run amc eval suite run FILE.json --conversation --target ${result.targetId}`);
        } else {
          console.log(`Practice approved until ${new Date(result.expiresAt).toISOString()}. No prompt was sent.`);
          console.log(`To send 10 fictional tickets to the test agent, run amc eval suite run @amc/practice --target ${result.targetId}`);
        }
        return;
      }
      if (opts.json) throw new Error("Use --json with --practice-target, --conversation-target or --revoke-target.");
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
