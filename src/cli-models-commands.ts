/**
 * `amc models list`: the models a provider's own list endpoint reports, over enumerateRemoteModels. The result is
 * advisory (`trust: "advisory"`, `modelSupport: "not-probed"`) and is printed as it is: nothing is pinned, routed or
 * added to the reviewed catalog. Only providers with a known list endpoint are supported; others are refused.
 */
import chalk from "chalk";
import type { Command } from "commander";
import { credentialRef } from "./credentials/credentialRef.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

/** The protocol each supported provider lists under when `--protocol` is not given. */
const DEFAULT_PROTOCOL: Readonly<Record<string, string>> = { openai: "openai-chat-completions", "openai-responses": "openai-responses", deepseek: "deepseek-chat-completions" };
const MAX_SHOWN_CHARS = 200;
const show = (value: string): string => escapeTerminalControls(value.length > MAX_SHOWN_CHARS ? `${value.slice(0, MAX_SHOWN_CHARS)}…` : value);

interface ListOptions { provider: string; protocol?: string; baseUrl?: string; credential?: string; credentialsHome?: string; json?: boolean }

async function listAction(opts: ListOptions): Promise<void> {
  const { enumerateRemoteModels } = await import("./llm/modelEnumeration.js");
  const { openStore } = await import("./cli-credentials-commands.js");
  const result = await enumerateRemoteModels({ workspace: process.cwd(), providerId: opts.provider, protocol: opts.protocol ?? DEFAULT_PROTOCOL[opts.provider] ?? opts.provider,
    ...(opts.baseUrl === undefined ? {} : { baseUrl: opts.baseUrl }), ...(opts.credential === undefined ? {} : { credentialRef: credentialRef(opts.credential) }),
    credentials: openStore(opts.credentialsHome === undefined ? {} : { home: opts.credentialsHome }) });
  if (opts.json === true) { console.log(JSON.stringify(result, null, 2)); return; }
  console.log(chalk.bold(`${result.models.length} model(s) from ${show(result.source)}`));
  console.log(chalk.gray(`  trust ${result.trust}, model support ${result.modelSupport}, coverage ${result.coverage}, retrieved ${result.retrievedAt}: the provider's list, not checked by AMC`));
  for (const model of result.models) console.log(`  ${show(model.model)}`);
}

export function registerModelsCommands(program: Command): void {
  const models = program.command("models").description("Models a provider reports (advisory; nothing is pinned or routed)");
  models
    .command("list")
    .description("List the models a provider's own list endpoint reports (openai, openai-responses, deepseek)")
    .requiredOption("--provider <id>", "provider id")
    .option("--protocol <protocol>", "provider protocol (default: the provider's)")
    .option("--base-url <url>", "provider base URL (credential-free HTTP(S) origin)")
    .option("--credential <ref>", "credential reference")
    .option("--credentials-home <dir>", "credentials home directory")
    .option("--json", "print the advisory result as JSON")
    .action(async (opts: ListOptions) => {
      try { await listAction(opts); } catch (error) {
        console.error(chalk.red(`models list failed: ${show(error instanceof Error ? error.message : String(error))}`));
        process.exitCode = 1;
      }
    });
}
