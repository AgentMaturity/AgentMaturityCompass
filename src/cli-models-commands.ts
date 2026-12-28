/**
 * `amc models`: the AIs this computer can use (`list`, over myAis), the one that new chats begin with (`first`), and
 * where the questions for a company go (`address`). With a
 * protocol, an address or a key name of your own, `list` prints a provider's own list instead (`trust: "advisory"`,
 * `modelSupport: "not-probed"`). The names, addresses and forms of the lists are the ones the Studio page uses.
 */
import chalk from "chalk";
import type { Command } from "commander";
import { credentialRef } from "./credentials/credentialRef.js";
import { CredentialVaultLockedError } from "./credentials/credentialsVault.js";
import type { LocalCredentialsService } from "./credentials/localCredentialsService.js";
import { companyListFor } from "./llm/companyModels.js";
import type { MyAis } from "./llm/myAis.js";
import { placeOf } from "./llm/workspaceAis.js";
import type { KnownModel } from "./a4/modelChoices.js";
import { chatAiNames, companyNamed } from "./setup/nativeFirstUseGuide.js";
import { withFirst } from "./studio/chatStart.js";
import { aiName, mainAi } from "./you/aboutYouCompanies.js";
import { terminalPerson } from "./you/aboutYouPerson.js";
import { changeAboutYou, choiceSchema } from "./you/aboutYouStore.js";
import { THIS_COMPUTER } from "./you/personalFile.js";
import type { AddressOptions } from "./cli/modelsAddress.js";
import { ranThroughProxy } from "./cli/throughProxy.js";
import { toErrorMessage } from "./utils/errors.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";
import { wrapLine } from "./utils/terminalMarkdown.js";
import { isVaultLockedError } from "./vault/vaultLockedError.js";

const MAX_SHOWN_CHARS = 200;
const show = (value: string): string => escapeTerminalControls(value.length > MAX_SHOWN_CHARS ? `${value.slice(0, MAX_SHOWN_CHARS)}…` : value);

interface ListOptions { provider?: string; protocol?: string; baseUrl?: string; credential?: string; credentialsHome?: string; credentialsFile?: string; json?: boolean }
const keysOf = ({ credentialsHome: home, credentialsFile: file }: ListOptions): { home?: string; file?: string } => ({ ...(home === undefined ? {} : { home }), ...(file === undefined ? {} : { file }) });

/** The saved keys for `only`, or for every AI. An AI on this computer needs none, so a key store that stays closed does not hide it. */
async function storeOf(opts: ListOptions, only?: string): Promise<LocalCredentialsService> {
  const { openStore, openStoreForPerson } = await import("./cli-credentials-commands.js"), keys = keysOf(opts);
  const name = only === undefined ? undefined : opts.credential ?? placeOf(process.cwd(), only)?.keyName;
  try { return await openStoreForPerson(name === undefined ? keys : { ...keys, needs: [name === null ? null : credentialRef(name)] }); }
  catch (error) {
    if (only !== undefined || !(error instanceof CredentialVaultLockedError)) throw error;
    wrapLine(error.message, process.stderr.columns ?? null).forEach(line => { console.error(line); });
    return openStore({ ...keys, allowLocked: true });
  }
}

/** The company's own list as it is, over enumerateRemoteModels: nothing is pinned, routed or added to the reviewed catalog. */
async function listAction(opts: ListOptions): Promise<void> {
  const { provider } = opts;
  if (provider === undefined) throw new Error("Name the company too, for example: --provider anthropic");
  const { enumerateRemoteModels } = await import("./llm/modelEnumeration.js");
  const result = await enumerateRemoteModels({ workspace: process.cwd(), providerId: provider, protocol: opts.protocol ?? companyListFor(provider)?.protocols[0] ?? provider,
    ...(opts.baseUrl === undefined ? {} : { baseUrl: opts.baseUrl }), ...(opts.credential === undefined ? {} : { credentialRef: credentialRef(opts.credential) }),
    credentials: await storeOf(opts, provider) });
  if (opts.json === true) { console.log(JSON.stringify(result, null, 2)); return; }
  console.log(chalk.bold(`${result.models.length} model(s) from ${show(result.source)}`));
  console.log(chalk.gray(`  trust ${result.trust}, model support ${result.modelSupport}, coverage ${result.coverage}, retrieved ${result.retrievedAt}: the provider's list, not checked by AMC`));
  for (const model of result.models) console.log(`  ${show(model.model)}`);
}

function companyId(written: string): string {
  const found = companyNamed(written);
  if (found === null) throw new Error(`AMC does not know the company "${written}". Choose one of these: ${chatAiNames()}.`);
  return found;
}

/** `amc models first`: the AI that new chats begin with, in the order that `amc me` shows and the page Connections changes. */
async function firstAction(company: string, model: string): Promise<string[]> {
  const provider = companyId(company), workspace = process.cwd(), person = terminalPerson(workspace);
  if (person === null) throw new Error("AMC cannot check the accounts of this folder, so it does not know which order is yours. Look at them with: amc user verify");
  const name = choiceSchema.safeParse({ provider, model: model.trim() });
  if (!name.success || /\p{Cc}/u.test(name.data.model)) throw new Error("Write the name of the model as its company does, for example: amc models first anthropic claude-opus-5-6");
  const choice = name.data;
  changeAboutYou(person, value => withFirst(value, choice), { workspace });
  const { inspectNativeFirstUse } = await import("./setup/nativeFirstUseGuide.js");
  const { status, credential } = await inspectNativeFirstUse({ workspace, provider, model: choice.model });
  return [
    person === THIS_COMPUTER
      ? `${aiName(provider)} (${choice.model}) answers first in every new chat on this computer now, here and in the browser. An account with a name has its own order.`
      : `${aiName(provider)} (${choice.model}) answers first in every new chat of your account now, in the terminal and in the browser.`,
    ...(status === "needs-credential" && credential !== null ? [`AMC has no key for it yet. Add one: amc credentials set ${credential.ref}`] : []),
    `AMC did not check this name. To see the names: amc models list --provider ${mainAi(provider)}`
  ];
}

const day = (iso: string): string => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const dollars = (value: number): string => `$${value.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 4 })}`;
const MORE = { long: ", more for very long texts", busy: ", more in busy hours" };

/** What is known about one model, in the order a person asks: price, size, pictures, end. What AMC does not know is left out. */
function facts({ cost, reads, pictures, ends, leaves }: KnownModel): string {
  const over = typeof ends === "string" && ends < new Date().toISOString().slice(0, 10);
  return [
    ...(cost === "old" ? ["AMC checked this price more than 90 days ago, so it shows none"]
      : cost ? [`${dollars(cost.reads)} in, ${dollars(cost.writes)} out${cost.more === null ? "" : MORE[cost.more]}`] : []),
    ...(reads === null ? [] : [`reads ${reads.toLocaleString("en-US")} tokens at once`]),
    ...(pictures === true ? ["looks at pictures"] : []),
    ...(leaves === true ? ["runs in the cloud, not here"] : []),
    ...(ends === null ? [] : [ends === true ? "its end is announced" : `${over ? "ended" : "ends"} on ${day(ends)}`])
  ].join(" \u00b7 ");
}

/** The lines of `amc models list`: every AI this computer can use, by company, and which company did not answer. */
function listLines(ais: readonly MyAis[], words: readonly string[]): string[] {
  const sought = words.map((word) => word.toLowerCase());
  const groups = ais.map((one) => ({ ...one, models: one.models.filter(({ id, name }) => sought.every((word) => `${one.name} ${id} ${name}`.toLowerCase().includes(word))) }));
  const shown = groups.filter(({ models }) => models.length > 0), all = shown.flatMap(({ models }) => models);
  const priced = all.flatMap(({ cost }) => cost !== null && cost !== "old" ? [cost] : []);
  const silent = ais.filter((one) => one.silent).map(({ name }) => name);
  return [
    ...shown.flatMap(({ name, local, address, models, complete }) => ["", chalk.bold(`${name}${address === null ? local ? ", on this computer" : "" : `, at ${show(address)}`}`),
      ...models.map((model) => `  ${show(model.id)}${facts(model) === "" ? "" : chalk.gray(`  ${facts(model)}`)}`),
      ...(complete ? [] : [chalk.gray(`  ${name} has more models than AMC read.`)])]),
    ...(all.length > 0 ? [""] : [sought.length > 0 && ais.some(({ models }) => models.length > 0) ? `No AI here fits "${show(words.join(" "))}".`
      : "No AI can answer yet. Add a key, for example: amc credentials set ANTHROPIC_API_KEY. Or start a program such as Ollama."]),
    ...(priced.length > 0 ? ["Prices are US dollars for a million tokens. In is what the AI reads, out is what it writes.",
      ...[...new Set(priced.map(({ asOf, source }) => `AMC checked prices on ${day(asOf)}: ${source}`))]] : []),
    ...(shown.some(({ local, models }) => !local && models.some(({ cost }) => cost === null)) ? ["Where no price stands, AMC does not know it."] : []),
    ...(all.length > 0 ? ["Begin new chats with one of them: amc models first <company> <model>"] : []),
    ...ais.filter(({ problem, silent: quiet }) => problem !== null && !quiet).map(({ problem }) => chalk.yellow(escapeTerminalControls(problem!))),
    ...(silent.length > 0 ? [chalk.gray(`Not running on this computer: ${silent.join(", ")}.`)] : [])
  ];
}

/** Without the flags of the technical list, `--provider` only narrows the list down. */
async function myAisAction(words: readonly string[], opts: ListOptions): Promise<void> {
  const { myAis } = await import("./llm/myAis.js");
  const only = opts.provider === undefined ? undefined : mainAi(companyId(opts.provider)) as MyAis["provider"];
  const store = await storeOf(opts, only);
  try {
    const ais = await myAis({ workspace: process.cwd(), credentials: store, only });
    if (opts.json === true) { console.log(JSON.stringify(ais, null, 2)); return; }
    if (only !== undefined && ais[0]?.problem !== null) throw new Error(ais[0]?.problem ?? `AMC has no list of models for ${aiName(only)}.`);
    for (const line of listLines(ais, words)) console.log(line);
  } finally { await store.close(); }
}

export function registerModelsCommands(program: Command): void {
  const models = program.command("models").description("The AIs you can use, and the one that new chats begin with");
  models
    .command("list [words...]")
    .description("Show the AIs you can use, with price, size and end date. Words narrow the list, for example: amc models list opus")
    .option("--provider <company>", "only this company or program, for example anthropic or ollama")
    .option("--protocol <protocol>", "provider protocol (default: the provider's)")
    .option("--base-url <url>", "provider base URL (credential-free HTTP(S) origin)")
    .option("--credential <ref>", "credential reference")
    .option("--credentials-home <dir>", "credentials home directory")
    .option("--credentials-file <path>", "explicit credentials file, overriding the home layout")
    .option("--json", "print the list as JSON; with --provider, the company's own list as it is")
    .action(async (words: string[], opts: ListOptions) => {
      try {
        if (ranThroughProxy(process.cwd())) return;
        const technical = [opts.protocol, opts.baseUrl, opts.credential].some((flag) => flag !== undefined) || (opts.json === true && opts.provider !== undefined);
        if (technical && words.length > 0) throw new Error("Leave the words out when you use --protocol, --base-url or --credential, or --provider with --json.");
        await (technical ? listAction(opts) : myAisAction(words, opts));
      } catch (error) {
        console.error(chalk.red(`models list failed: ${escapeTerminalControls(toErrorMessage(error))}`));
        process.exitCode = 1;
      }
    });
  models
    .command("address [company] [address]")
    .description("Show or change where questions for an AI company go, for example to a server of your firm")
    .option("--key <name>", "the name of the key for this address, as in: amc credentials set FIRM_AI_API_KEY")
    .option("--remove", "go back to the usual address of this company")
    .option("--test", "ask the address whether it takes the key; no AI gets a question")
    .option("--reset", "start again with the usual addresses when AMC cannot check the file")
    .option("--yes", "change it without asking again")
    .action(async (company: string | undefined, address: string | undefined, options: AddressOptions) => {
      try {
        if (options.test && ranThroughProxy(process.cwd())) return;
        const { addressAction } = await import("./cli/modelsAddress.js");
        for (const line of await addressAction(process.cwd(), company, address, options, companyId)) console.log(escapeTerminalControls(line));
      } catch (error) {
        if (isVaultLockedError(error)) throw error; // a person at a terminal is asked for the key store (src/vault/operatorContext.ts)
        console.error(chalk.red(escapeTerminalControls(toErrorMessage(error))));
        process.exitCode = 1;
      }
    });
  models
    .command("first <company> [model]")
    .description("Choose the AI that new chats begin with, for example: amc models first anthropic claude-opus-5-6")
    .action(async (company: string, name?: string) => {
      try {
        const { provider, model } = name === undefined ? (await import("./llm/aiCompanies.js")).splitAi(company) : { provider: company, model: name };
        if (!model) throw new Error("Name the AI too, for example: amc models first ollama/llama3.2. amc models list shows the names.");
        for (const line of await firstAction(provider, model)) console.log(escapeTerminalControls(line));
      } catch (error) {
        console.error(chalk.red(escapeTerminalControls(toErrorMessage(error))));
        process.exitCode = 1;
      }
    });
}
