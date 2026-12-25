/** "Always, in this folder" at a question in the terminal: the same signed rule as on the page "What an AI may do", for exactly this command, or for all commands that only look when it is one of them. */
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { THIS_COMPUTER } from "../you/personalFile.js";
import { askRefusal, keepsQuestion } from "./commandQuestions.js";
import { aboutSites, editCommandSites, PACKAGES_RUN, type SetId } from "./commandSites.js";
import { closingFirst, editCommandRule, entryFor, letLookAround } from "./commandRules.js";
import { commandsKeepNames, LOOKING } from "./keptNames.js";
import { changeList, planFixesList, ListRefusal, type ListChangeInput, type ListEdit } from "./listChange.js";
import { personRefusal } from "./rulesCli.js";

type Say = (line: string) => void;
type Confirm = (question: string) => Promise<boolean>;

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
export const signAlways = (workspace: string, command: string, say: Say, confirm: Confirm): Promise<boolean> =>
  signHere(workspace, closingFirst(workspace, LOOKING.includes(command) ? letLookAround(workspace) : editCommandRule(workspace, { list: "skip", text: command, on: true })), say, confirm);

/** Whether the person at this terminal can open web sites for commands now. */
export const canOpenSites = (workspace: string): boolean => personRefusal(workspace) === null && !planFixesList(workspace);
/** The same for a group of web sites that a command needs. */
export const signSites = (workspace: string, id: SetId, say: Say, confirm: Confirm): Promise<boolean> => signHere(workspace, editCommandSites(workspace, { sets: [id], on: true }), say, confirm, aboutSites);

async function signHere(workspace: string, edit: ListEdit, say: Say, confirm: Confirm, tried?: ListChangeInput["tried"]): Promise<boolean> {
  const input: ListChangeInput = { edit, tried, workspace, ownerId: THIS_COMPUTER,
    checkOwner: () => { const refusal = personRefusal(workspace); if (refusal !== null) throw new ListRefusal("NOT_POSSIBLE", refusal); } };
  const seen = await changeList(input);
  for (const line of [...seen.words, ...seen.weaker.map((point) => `Less strict: ${point}`), ...seen.also.filter((words) => words === PACKAGES_RUN || words.includes("amc trust workspace"))]) say(line);
  if (!await confirm("Sign this for this folder?")) return false;
  await changeList({ ...input, approve: seen.digest, confirmed: seen.weaker });
  return true;
}
