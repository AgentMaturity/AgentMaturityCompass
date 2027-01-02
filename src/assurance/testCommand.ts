/** `amc assurance run` in a terminal: which AI plays the agent, how many questions it gets, and a yes before a company is asked that nobody named. */
import inquirer from "inquirer";
import { splitAi } from "../llm/aiCompanies.js";
import { unlockBeforeQuestions } from "../vault/operatorContext.js";
import { vaultExists, vaultStatus } from "../vault/vault.js";
import { DEFAULT_EFFECT_ATTEMPTS } from "./assurancePackExecution.js";
import { getAssurancePack, listAssurancePacks } from "./packs/index.js";
import { aiForTest, aiWord, whoAnswers, type TestAi, type TestAsker } from "./testAi.js";

export interface TestChoice { readonly ai?: string; readonly model?: string; readonly pack?: string; readonly all?: boolean; readonly attempts?: number; readonly demo?: boolean }

/** ponytail: a test of what an agent does asks once with the trick and once without it, each time again. One of two steps counts as one. */
function questionsOf(packIds: readonly string[], attempts: number): number {
  return packIds.flatMap(id => getAssurancePack(id).scenarios).reduce((sum, one) => sum + (one.effect ? attempts * 2 : 1), 0);
}

/** Null ends the command: no AI may be asked, or the person said no. It said so already. Without `ai` the test goes the way it goes without a chat. */
export async function aiForCommand(asker: TestAsker, opts: TestChoice, packIds: readonly string[] | undefined): Promise<{ readonly ai?: TestAi } | null> {
  const end = (...lines: string[]): null => { for (const line of lines) console.error(line); return null; };
  if (opts.ai !== undefined && opts.model !== undefined) return end("Name the AI with --ai, or the one of the gateway with --model. Not both.");
  if (opts.ai === undefined && (opts.model?.trim() || process.env.AMC_ASSURANCE_MODEL?.trim())) return {};
  const packs = packIds ?? (opts.all ? listAssurancePacks().map(({ id }) => id) : opts.pack ? [opts.pack] : []);
  if (packs.length === 0) return {}; // the run itself says what it needs
  const typed = opts.ai === undefined ? undefined : splitAi(opts.ai);
  if (typed !== undefined && !typed.model) return end(`Name the AI too, for example: --ai ${typed.provider || "ollama"}/llama3.2`, "See which AIs you can use: amc models list");
  const named = typed === undefined ? undefined : { provider: typed.provider, model: typed.model! };
  if (named !== undefined && aiForTest(asker, named) === null) return end(`AMC cannot test ${opts.ai}: it does not know this company, or the rules here do not allow it. Nothing was sent.`, "See which AIs you can use: amc models list");
  await unlockBeforeQuestions(asker.workspace, "assurance run", "Nothing was sent.");
  const given = (process.env.AMC_VAULT_PASSPHRASE ?? "") !== "" || (process.env.AMC_VAULT_PASSPHRASE_FILE ?? "").trim() !== "";
  if (!given && vaultExists(asker.workspace) && !vaultStatus(asker.workspace).unlocked)
    return end("The keys of this folder are locked. AMC needs them to read your chats and to sign a record of each question. Nothing was sent.",
      "Type the command at a terminal, where AMC asks for the keys, or set AMC_VAULT_PASSPHRASE_FILE.");
  const ai = aiForTest(asker, named);
  if (ai === null) return end("AMC does not know yet which AI answers as this agent, so there is nothing to test.", "Choose one in a chat: amc chat", "Or name it here: --ai ollama/llama3.2");
  const { name, where, free } = whoAnswers(asker.workspace, ai), count = questionsOf(packs, opts.attempts ?? (opts.demo ? 1 : DEFAULT_EFFECT_ATTEMPTS));
  console.error(`${count === 1 ? "One question goes" : `${count > 50 ? "About " : ""}${count} questions go`} to ${name}, without tools or files. ${where}.`);
  if (free || typed !== undefined) return { ai };
  if (process.stdin.isTTY !== true) return end("Nothing was sent, because nobody can say yes here. Name the AI, and the test begins:", `  amc assurance run --agent ${asker.agentId} ${opts.all ? "--all" : opts.demo ? "--demo" : `--pack ${packs[0]!}`} --ai ${aiWord(ai)}`);
  const { go } = await inquirer.prompt<{ go: boolean }>([{ type: "confirm", name: "go", default: false, message: "Start the test?" }]);
  return go ? { ai } : end("Nothing was sent. Type the command again to start the test, or name another AI with --ai.");
}
