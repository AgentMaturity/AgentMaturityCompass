/** "Always, in this folder" at a question in the terminal: the same signed rule as on the page "What an AI may do", for exactly this command, or for all commands that only look when it is one of them. */
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { THIS_COMPUTER } from "../you/personalFile.js";
import { askRefusal, keepsQuestion } from "./commandQuestions.js";
import { closingFirst, editCommandRule, entryFor, letLookAround } from "./commandRules.js";
import { commandsKeepNames, LOOKING } from "./keptNames.js";
import { changeList, planFixesList, ListRefusal, type ListChangeInput } from "./listChange.js";
import { personRefusal } from "./rulesCli.js";

/** Whether the person at this terminal can sign such a rule for this command now. In doubt the terminal does not offer it. */
export function canAlways(workspace: string, { command, workdir }: { readonly command: string; readonly workdir: string }): boolean {
  if (workdir !== "." || keepsQuestion(command) !== null || personRefusal(workspace) !== null) return false;
  try {
    entryFor("skip", command);
    const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace);
    return signatureValid && config !== null && (askRefusal(workspace, config) === null || !commandsKeepNames(config)) && !planFixesList(workspace);
  } catch { return false; }
}

/** Shows the rule, what it makes less strict and what the person has to do afterwards, and signs it after one yes. False: the person did not say yes, and nothing changed. */
export async function signAlways(workspace: string, command: string, say: (line: string) => void, confirm: (question: string) => Promise<boolean>): Promise<boolean> {
  const input: ListChangeInput = { edit: closingFirst(workspace, LOOKING.includes(command) ? letLookAround(workspace) : editCommandRule(workspace, { list: "skip", text: command, on: true })), workspace, ownerId: THIS_COMPUTER,
    checkOwner: () => { const refusal = personRefusal(workspace); if (refusal !== null) throw new ListRefusal("NOT_POSSIBLE", refusal); } };
  const seen = await changeList(input);
  for (const line of [...seen.words, ...seen.weaker.map((point) => `Less strict: ${point}`), ...seen.also.filter((words) => words.includes("amc trust workspace"))]) say(line);
  if (!await confirm("Sign this for this folder?")) return false;
  await changeList({ ...input, approve: seen.digest, confirmed: seen.weaker });
  return true;
}
