import type { Command } from "commander";
import chalk from "chalk";
import inquirer from "inquirer";
import { addAgentInteractive, type NewAgentGiven } from "../fleet/registry.js";
import { agentAddFromObserved } from "../fleet/fleetCli.js";
import { reviewPresetProposal } from "../presets/presetProposals.js";
import { providerTemplateChoices } from "../providers/providerTemplates.js";
import { unlockBeforeQuestions } from "../vault/operatorContext.js";

interface AddOptions {
  json?: boolean; practiceTarget?: string; conversationTarget?: string; model?: string; approveTarget?: string; revokeTarget?: string;
  fromObserved?: string; owner?: string; preset?: string; description?: string; clonePreset?: string; approvePreset?: string;
  name?: string; job?: string; ai?: string; address?: string; id?: string; details?: boolean;
}

/** Something in the command names a new agent. */
const isNew = ({ name, job, ai, address, id, details }: AddOptions): boolean => [name, job, ai, address, id, details].some((value) => value !== undefined);

/**
 * The AI that new chats of the person at this terminal begin with, as the file of an agent names it, and where each AI answers.
 * `asks`: the person chooses from the list, so the programs on this computer stand there one by one, each with its address.
 */
async function knownAis(workspace: string, asks: boolean): Promise<Pick<NewAgentGiven, "usual" | "programs" | "addressOf">> {
  const [{ usualAis }, { placeOf }, { lookupProviderCatalog }, { credentialOptionalOrigin }, { COMPANY_OF_TEMPLATE }, { STUDIO_LOCAL_PROVIDERS }, { aiName }] = await Promise.all([
    import("../setup/nativeChatSetupIo.js"), import("../llm/workspaceAis.js"), import("../llm/providerCatalog.js"), import("../llm/providers/openaiCompatibleRoutes.js"),
    import("../assurance/directRoute.js"), import("../llm/studioProviders.js"), import("../you/aboutYouCompanies.js")]);
  const programs = !asks ? [] : STUDIO_LOCAL_PROVIDERS.flatMap((id) => {
    const at = placeOf(workspace, id);
    return at === null || !credentialOptionalOrigin(at.baseUrl) ? [] : [{ id, label: `${aiName(id)}, on this computer`, templateId: "local_openai", baseUrl: at.baseUrl }];
  });
  const addressOf = (templateId: string): string | null => placeOf(workspace, COMPANY_OF_TEMPLATE[templateId] ?? templateId)?.baseUrl ?? null;
  const first = (await usualAis(workspace)).find((ai) => !ai.refused), place = first && placeOf(workspace, first.provider);
  if (!first || !place) return { addressOf, programs };
  const templateId = lookupProviderCatalog(first.provider)?.templateId ?? (credentialOptionalOrigin(place.baseUrl) ? "local_openai" : null);
  return { addressOf, programs, ...(templateId !== null && { usual: { label: `${first.model} (${first.name})`, templateId, baseUrl: place.baseUrl } }) };
}

export function registerAgentAdd(agent: Command): void {
  agent.command("add")
    .description("Add an agent: what it does, its name and its AI. Or preview a local native preset for separate approval")
    .option("--name <text>", "the name of the new agent")
    .option("--job <text>", "what the new agent does, in one sentence")
    .option("--ai <id>", "the AI of the new agent, by its id (see: amc provider list)")
    .option("--address <url>", "the web address of that AI, where AMC does not know it")
    .option("--id <id>", "the id of the new agent; without it AMC makes one from the name")
    .option("--details", "also ask for its role, field, risk, address and key")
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
        if (!opts.preset || opts.owner !== undefined || opts.fromObserved !== undefined || isNew(opts)) {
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
      if (opts.fromObserved !== undefined) {
        if (isNew(opts)) throw new Error("Use --from-observed with --owner only. Leave it out to add a new agent.");
        return agentAddFromObserved(workspace, opts.fromObserved, opts.owner);
      }
      await unlockBeforeQuestions(workspace, "agent add", "No agent was added.");
      const { name, job, ai, address, id, details } = opts;
      const { agentId, config, ...files } = await addAgentInteractive(workspace, { name, job, ai, address, id, details, ...await knownAis(workspace, ai === undefined) });
      console.log(chalk.green(`Agent added: ${agentId}`));
      console.log(`Its name: ${config.agentName}`);
      console.log(`What it does: ${config.primaryTasks.join(", ")}`);
      console.log(`Its AI: ${providerTemplateChoices().find(({ value }) => value === config.provider.templateId)?.name}, at ${config.provider.baseUrl}`);
      if (config.provider.auth.type !== "none") console.log(`Its key: the one named ${config.provider.auth.env}. To save it: amc credentials set ${config.provider.auth.env}`);
      if (details) for (const [what, path] of [["Config", files.configPath], ["Config signature", files.configSigPath], ["Target", files.targetPath]]) console.log(`${what}: ${path}`);
      else console.log("AMC filled in the rest. To choose it yourself: amc agent add --details");
      console.log("Commands in this folder now work for this agent. To go back: amc agent use default");
    });
}
