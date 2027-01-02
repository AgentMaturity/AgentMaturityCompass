/** `amc usage --left`: each company with a saved key says what is left, or AMC names the page where it stands. */
import type { Command } from "commander";
import chalk from "chalk";
import { openStoreForPerson } from "../cli-credentials-commands.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { AI_COMPANIES } from "../llm/aiCompanies.js";
import { companyLeft } from "../llm/companyBalance.js";
import { placedKey } from "../llm/companyRequest.js";
import { ranThroughProxy } from "./throughProxy.js";

async function showLeft(json: boolean): Promise<void> {
  const store = await openStoreForPerson({});
  try {
    const mine = AI_COMPANIES.flatMap(({ id }) => { const key = placedKey(process.cwd(), id, name => store.resolve(credentialRef(name))); return key === null ? [] : [{ id, key }]; });
    const answers = await Promise.all(mine.map(({ id, key }) => companyLeft(process.cwd(), id, key)));
    if (json) { console.log(JSON.stringify(answers, null, 2)); return; }
    if (answers.length === 0) console.log("AMC has no key from an AI company yet. Add one, for example: amc credentials set OPENROUTER_API_KEY");
    for (const { name, words, page } of answers) console.log(`${chalk.bold(name)}: ${words}\n  ${page}`);
    console.log(chalk.gray("If you have a ChatGPT plan: https://chatgpt.com/codex/settings/usage"));
  } finally { await store.close(); }
}

export async function usageLeft(command: Command, json: boolean): Promise<void> {
  try {
    const other = command.options.find(option => !["left", "json"].includes(option.attributeName()) && command.getOptionValueSource(option.attributeName()) === "cli");
    if (other !== undefined) throw new Error(`${other.long} does not go with --left. A company tells only what is left now.`);
    if (!ranThroughProxy(process.cwd())) await showLeft(json);
  } catch (error) {
    console.error(chalk.red(`AMC could not ask what is left: ${error instanceof Error ? error.message : String(error)}`));
    process.exitCode = 1;
  }
}
