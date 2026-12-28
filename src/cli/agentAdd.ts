import { join } from "node:path";
import type { Command } from "commander";
import chalk from "chalk";
import inquirer from "inquirer";
import YAML from "yaml";
import { addAgentInteractive, askForAi, listAgents, loadAgentConfig, needsKeyName, signedAgentConfig, signFirst, updateAgentProvider, type AgentConfig, type NewAgentGiven } from "../fleet/registry.js";
import { agentAddFromObserved } from "../fleet/fleetCli.js";
import { prepareGatewayConfigPair, verifyGatewayConfigSignature, type GatewayConfig } from "../gateway/config.js";
import { captureOrgPairs, type OrgPairsSnapshot } from "../org/preparedOrgPairs.js";
import { reviewPresetProposal } from "../presets/presetProposals.js";
import { listProviderTemplates, providerTemplateChoices } from "../providers/providerTemplates.js";
import { unlockBeforeQuestions } from "../vault/operatorContext.js";

interface AddOptions {
  json?: boolean; practiceTarget?: string; conversationTarget?: string; model?: string; approveTarget?: string; revokeTarget?: string;
  fromObserved?: string; owner?: string; preset?: string; description?: string; clonePreset?: string; approvePreset?: string;
  name?: string; job?: string; ai?: string; address?: string; key?: string; id?: string; details?: boolean;
}

/** Something in the command names a new agent. */
const isNew = ({ name, job, ai, address, key, id, details }: AddOptions): boolean => [name, job, ai, address, key, id, details].some((value) => value !== undefined);

/**
 * The AI that new chats of the person at this terminal begin with, as the file of an agent names it, and where each AI answers and with which key.
 * `asks`: the person chooses from the list, so the programs on this computer stand there one by one, each with its address.
 */
async function knownAis(workspace: string, asks: boolean): Promise<Pick<NewAgentGiven, "usual" | "programs" | "addressOf">> {
  const [{ usualAis }, { placeOf }, { lookupProviderCatalog }, { credentialOptionalOrigin }, { COMPANY_OF_TEMPLATE }, { STUDIO_LOCAL_PROVIDERS }, { aiName }] = await Promise.all([
    import("../setup/nativeChatSetupIo.js"), import("../llm/workspaceAis.js"), import("../llm/providerCatalog.js"), import("../llm/providers/openaiCompatibleRoutes.js"),
    import("../assurance/directRoute.js"), import("../llm/studioProviders.js"), import("../you/aboutYouCompanies.js")]);
  const programs = !asks ? [] : STUDIO_LOCAL_PROVIDERS.flatMap((id) => {
    const at = placeOf(workspace, id);
    return at === null || !credentialOptionalOrigin(at.baseUrl) ? [] : [{ id, label: `${aiName(id)}, on this computer`, templateId: "local_openai", baseUrl: at.baseUrl, keyName: at.keyName }];
  });
  const addressOf = (templateId: string) => placeOf(workspace, COMPANY_OF_TEMPLATE[templateId] ?? templateId);
  const first = (await usualAis(workspace)).find((ai) => !ai.refused), place = first && placeOf(workspace, first.provider);
  if (!first || !place) return { addressOf, programs };
  const templateId = lookupProviderCatalog(first.provider)?.templateId ?? (credentialOptionalOrigin(place.baseUrl) ? "local_openai" : null);
  return { addressOf, programs, ...(templateId !== null && { usual: { label: `${first.model} (${first.name})`, templateId, baseUrl: place.baseUrl, keyName: place.keyName } }) };
}

type AgentAi = AgentConfig["provider"];
const aiCalled = ({ templateId }: AgentAi): string => providerTemplateChoices().find(({ value }) => value === templateId)?.name ?? templateId;
const saveKey = ({ auth }: AgentAi): readonly string[] => (auth.type === "none" ? [] : [`To save its key: amc credentials set ${auth.env}`]);

/** The AI of a new agent as a person reads it, and how to save its key. */
const aiLines = (ai: AgentAi): readonly string[] =>
  [`Its AI: ${aiCalled(ai)}, at ${ai.baseUrl}`, `Its key: ${ai.auth.type === "none" ? "none" : `the one named ${ai.auth.env}`}`, ...saveKey(ai)];

/** What gets signed, for a person to read before the yes: the address and its key in one line, and what stays as it is now. */
function aiPaper(ai: AgentAi, now: AgentAi): readonly string[] {
  const rows = (one: AgentAi): readonly string[] => {
    const { auth } = one, way = auth.type === "header_env" ? `the header ${auth.header}` : auth.type === "query_env" ? "the web address" : "the usual place";
    return [`Its AI: ${aiCalled(one)}`, `Where AMC asks it: ${one.baseUrl}, ${auth.type === "none" ? "without a key" : `with the key ${auth.env} in ${way}`}`, `Its path on the AMC gateway: ${one.routePrefix}`];
  };
  const before = rows(now);
  return rows(ai).map((row, at) => `  ${row}${row === before[at] ? ", as before" : ""}`);
}

/** The other agents whose words take the same path on the gateway, so the change moves them too. */
const alsoMoved = (workspace: string, agentId: string, ai: AgentAi): readonly string[] => listAgents(workspace).flatMap(({ id, configSigned }) => {
  if (id === agentId || !configSigned) return [];
  const { agentName, provider } = loadAgentConfig(workspace, id);
  return provider.routePrefix === ai.routePrefix && (provider.baseUrl !== ai.baseUrl || JSON.stringify(provider.auth) !== JSON.stringify(ai.auth)) ? [agentName] : [];
});

/** The settings of the gateway as they were signed. Others are refused: this command signs them again, and somebody else's change must not come along. */
function signedGateway(workspace: string, agentId: string): { readonly config: GatewayConfig; readonly seen: OrgPairsSnapshot } {
  const file = join(workspace, ".amc", "gateway.yaml"), seen = captureOrgPairs([file]);
  let config: GatewayConfig | undefined;
  const { reason } = verifyGatewayConfigSignature(workspace, undefined, (signed) => { config = signed; });
  if (config === undefined) throw new Error(reason === "gateway config missing" ? "This folder has no settings for the AMC gateway yet. Type: amc gateway init" : signFirst(workspace, file, agentId));
  return { config, seen };
}

/** `amc provider add`: asks which AI an agent uses from now on, shows what gets signed, and changes both files after the yes. */
export async function changeAi(workspace: string, agentId: string, details = false): Promise<readonly string[]> {
  const unchanged = "The AI of this agent was not changed.";
  const checked = () => ({ agent: signedAgentConfig(workspace, agentId).config, gateway: signedGateway(workspace, agentId) });
  if (!process.stdin.isTTY) throw new Error(`${unchanged} AMC asks which one it uses, so type this command yourself in a terminal.`);
  const { agentName, provider: now } = checked().agent;
  await unlockBeforeQuestions(workspace, "provider add", unchanged);
  const next = await askForAi({ ...await knownAis(workspace, true), now, details }), others = alsoMoved(workspace, agentId, next);
  for (const line of [`What AMC saves for ${agentName}:`, ...aiPaper(next, now),
    ...(others.length === 0 ? [] : [`  ${new Intl.ListFormat("en-GB").format(others)} ${others.length === 1 ? "takes" : "take"} the same path, so what goes through the gateway for ${others.length === 1 ? "it" : "them"} goes there too.`])]) console.log(line);
  if (!(await inquirer.prompt<{ go: boolean }>([{ type: "confirm", name: "go", message: "Save this?", default: true }])).go) return [unchanged];

  const { config, seen } = checked().gateway;
  const gateway = await prepareGatewayConfigPair(workspace, Buffer.from(YAML.stringify({
    ...config,
    upstreams: { ...config.upstreams, [next.upstreamId]: { baseUrl: next.baseUrl, auth: next.auth, providerId: next.templateId } },
    routes: [...config.routes.filter(({ prefix }) => prefix !== next.routePrefix), { prefix: next.routePrefix, upstream: next.upstreamId, stripPrefix: true, openaiCompatible: next.openaiCompatible, agentId }]
  })), { previous: seen });
  const { configPath } = updateAgentProvider(workspace, agentId, next);
  gateway.publish();
  return [chalk.green(`Saved for ${agentName} (${agentId})`), ...saveKey(next), details ? `Agent config: ${configPath}` : "AMC filled in the rest. To choose it yourself: amc provider add --details"];
}

/** The flags that a new agent still needs, where nobody is at a terminal to answer. "" when nothing is missing. */
function unsaid(given: NewAgentGiven): string {
  const { name, job, ai, address, details, addressOf } = given;
  const flags = Object.entries({ "--name": name, "--job": job, "--ai": ai }).flatMap(([flag, value]) => (value === undefined ? [flag] : []));
  const known = listProviderTemplates().find(({ id }) => id === ai);
  if (address === undefined && known && !known.defaultBaseUrl && !addressOf?.(known.id)) flags.push("--address");
  if (known && needsKeyName(given)) flags.push("--key");
  const more = flags.includes("--ai") ? " The ids for --ai are in: amc provider list" : flags.includes("--address") ? " --address is the web address of that AI."
    : flags.includes("--key") ? " --key is the name of the key for that address, or none." : "";
  const said = flags.length === 0 ? "" : `Add ${new Intl.ListFormat("en-GB").format(flags)} to the command.${more}`;
  return details ? `Leave out --details. ${said}`.trim() : said;
}

export function registerAgentAdd(agent: Command): void {
  agent.command("add")
    .description("Add an agent: what it does, its name and its AI. Or preview a local native preset for separate approval")
    .option("--name <text>", "the name of the new agent")
    .option("--job <text>", "what the new agent does, in one sentence")
    .option("--ai <id>", "the AI of the new agent, by its id (see: amc provider list)")
    .option("--address <url>", "the web address of that AI, where AMC does not know it")
    .option("--key <name>", "the name of the key for that address, or none")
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
      const { name, job, ai, address, key, id, details } = opts;
      const given = { name, job, ai, address, key, id, details, ...await knownAis(workspace, ai === undefined) }, missing = process.stdin.isTTY ? "" : unsaid(given);
      if (missing !== "") throw new Error(`No agent was added. AMC cannot ask you here, because this is not a terminal. ${missing}`);
      const { agentId, config, ...files } = await addAgentInteractive(workspace, given);
      console.log(chalk.green(`Agent added: ${agentId}`));
      console.log(`Its name: ${config.agentName}`);
      console.log(`What it does: ${config.primaryTasks.join(", ")}`);
      for (const line of aiLines(config.provider)) console.log(line);
      if (details) for (const [what, path] of [["Config", files.configPath], ["Config signature", files.configSigPath], ["Target", files.targetPath]]) console.log(`${what}: ${path}`);
      else console.log("AMC filled in the rest. To choose it yourself: amc agent add --details");
      console.log("Commands in this folder now work for this agent. To go back: amc agent use default");
    });
}
