/**
 * `amc models list`: the models a provider's own list endpoint reports, over enumerateRemoteModels. The result is
 * advisory (`trust: "advisory"`, `modelSupport: "not-probed"`) and is printed as it is: nothing is pinned, routed or
 * added to the reviewed catalog. Only providers with a known list endpoint are supported; others are refused.
 * The provider names, their addresses and the forms of their lists are the ones the Studio page uses.
 */
import chalk from "chalk";
import type { Command } from "commander";
import { credentialRef } from "./credentials/credentialRef.js";
import { AI_COMPANIES } from "./llm/aiCompanies.js";
import { companyListFor, listedProviders } from "./llm/companyModels.js";
import { NATIVE_FIRST_USE_PROVIDERS } from "./setup/nativeFirstUseGuide.js";
import { withFirst } from "./studio/chatStart.js";
import { aiName } from "./you/aboutYouCompanies.js";
import { terminalPerson } from "./you/aboutYouPerson.js";
import { changeAboutYou, choiceSchema } from "./you/aboutYouStore.js";
import { THIS_COMPUTER } from "./you/personalFile.js";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

const MAX_SHOWN_CHARS = 200;
const show = (value: string): string => escapeTerminalControls(value.length > MAX_SHOWN_CHARS ? `${value.slice(0, MAX_SHOWN_CHARS)}…` : value);

interface ListOptions { provider: string; protocol?: string; baseUrl?: string; credential?: string; credentialsHome?: string; json?: boolean }

async function listAction(opts: ListOptions): Promise<void> {
  const { enumerateRemoteModels } = await import("./llm/modelEnumeration.js");
  const { openStore } = await import("./cli-credentials-commands.js");
  const result = await enumerateRemoteModels({ workspace: process.cwd(), providerId: opts.provider, protocol: opts.protocol ?? companyListFor(opts.provider)?.protocols[0] ?? opts.provider,
    ...(opts.baseUrl === undefined ? {} : { baseUrl: opts.baseUrl }), ...(opts.credential === undefined ? {} : { credentialRef: credentialRef(opts.credential) }),
    credentials: openStore(opts.credentialsHome === undefined ? {} : { home: opts.credentialsHome }) });
  if (opts.json === true) { console.log(JSON.stringify(result, null, 2)); return; }
  console.log(chalk.bold(`${result.models.length} model(s) from ${show(result.source)}`));
  console.log(chalk.gray(`  trust ${result.trust}, model support ${result.modelSupport}, coverage ${result.coverage}, retrieved ${result.retrievedAt}: the provider's list, not checked by AMC`));
  for (const model of result.models) console.log(`  ${show(model.model)}`);
}

/** The company as a person writes it: AMC's own name for it, the name of its AI, or the name of the company. */
function companyId(written: string): string {
  const word = written.trim().toLowerCase(), all = NATIVE_FIRST_USE_PROVIDERS.filter(id => id !== "stub");
  const found = all.find(id => id === word) ?? all.find(id => aiName(id).toLowerCase() === word)
    ?? AI_COMPANIES.find(({ name }) => name.toLowerCase() === word)?.id;
  if (found === undefined) throw new Error(`AMC does not know the company "${written}". Choose one of these: ${all.join(", ")}.`);
  return found;
}

/** `amc models first`: the AI that new chats begin with, in the order that `amc me` shows and the page Connections changes. */
async function firstAction(company: string, model: string): Promise<string[]> {
  const provider = companyId(company), workspace = process.cwd(), person = terminalPerson(workspace);
  if (person === null) throw new Error("AMC cannot check the accounts of this folder, so it does not know which order is yours. Look at them with: amc user verify");
  const choice = choiceSchema.parse({ provider, model: model.trim() });
  if (/\p{Cc}/u.test(choice.model)) throw new Error("The name of a model has no control characters.");
  changeAboutYou(person, value => withFirst(value, choice), { workspace });
  const { inspectNativeFirstUse } = await import("./setup/nativeFirstUseGuide.js");
  const { status, credential } = await inspectNativeFirstUse({ workspace, provider, model: choice.model });
  return [
    person === THIS_COMPUTER
      ? `${aiName(provider)} (${choice.model}) answers first in every new chat of this terminal now. Your account in the browser has its own order.`
      : `${aiName(provider)} (${choice.model}) answers first in every new chat of your account now, in the terminal and in the browser.`,
    ...(status === "needs-credential" && credential !== null ? [`AMC has no key for it yet. Add one: amc credentials set ${credential.ref}`] : [])
  ];
}

export function registerModelsCommands(program: Command): void {
  const models = program.command("models").description("Models a provider reports (advisory; nothing is pinned or routed)");
  models
    .command("first <company> <model>")
    .description("Choose the AI that new chats begin with, for example: amc models first anthropic claude-opus-5-6")
    .action(async (company: string, model: string) => {
      try { for (const line of await firstAction(company, model)) console.log(escapeTerminalControls(line)); } catch (error) {
        console.error(chalk.red(escapeTerminalControls(toErrorMessage(error))));
        process.exitCode = 1;
      }
    });
  models
    .command("list")
    .description(`List the models a provider's own list endpoint reports (${listedProviders().join(", ")})`)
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
