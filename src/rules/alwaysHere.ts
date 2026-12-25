/** "Always, in this folder" at a question in the terminal: the same signed rule as on the page "What an AI may do", for exactly this command, or for all commands that only look when it is one of them. */
import type { Need } from "../tools/builtin/askUserTool.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { THIS_COMPUTER } from "../you/personalFile.js";
import { askRefusal, CLOSE_NAMES_FIRST, keepsQuestion } from "./commandQuestions.js";
import { aboutSites, editCommandSites, PACKAGES_RUN, type SetId } from "./commandSites.js";
import { commandsRefusal, letCommandsRun, rulesNow } from "./commandsOn.js";
import { closingFirst, editCommandRule, entryFor, letLookAround } from "./commandRules.js";
import { LOOKING } from "./keptNames.js";
import { changeList, planFixesList, ListRefusal, type ListChangeInput, type ListEdit, type ListPreview, type ListSigned } from "./listChange.js";
import { oneIsEnough } from "./ownYes.js";
import { letPagesOpen } from "./pagesOn.js";
import { personRefusal } from "./rulesCli.js";

type Say = (line: string) => void;
type Confirm = (question: string) => Promise<boolean>;

/** Whether the person at this terminal can sign such a rule for this command now. In doubt the terminal does not offer it. */
export function canAlways(workspace: string, { command, workdir }: { readonly command: string; readonly workdir: string }): boolean {
  if (workdir !== "." || keepsQuestion(command) !== null || personRefusal(workspace) !== null) return false;
  try {
    entryFor("skip", command);
    const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace);
    return signatureValid && config !== null && [null, CLOSE_NAMES_FIRST].includes(askRefusal(workspace, config)) && !planFixesList(workspace);
  } catch { return false; }
}

/** Shows the rule, what it makes less strict and what the person has to do afterwards, and signs it after one yes. False: the person did not say yes, and nothing changed. */
export const signAlways = (workspace: string, command: string, say: Say, confirm: Confirm): Promise<boolean> =>
  signHere(workspace, closingFirst(workspace, LOOKING.includes(command) ? letLookAround(workspace) : editCommandRule(workspace, { list: "skip", text: command, on: true })), say, confirm);

/** Whether the person at this terminal can open web sites for commands now. */
export const canOpenSites = (workspace: string): boolean => personRefusal(workspace) === null && !planFixesList(workspace);
/** The same for a group of web sites that a command needs. */
export const signSites = (workspace: string, id: SetId, say: Say, confirm: Confirm): Promise<boolean> => signHere(workspace, editCommandSites(workspace, { sets: [id], on: true }), say, confirm, aboutSites);

/** Why the person at this terminal cannot open commands or a web page in this folder now, or null. Where two people have to say yes, a signature here would lead to a question that nobody can answer alone. */
export function staysOffHere(workspace: string, need: Need): string | null {
  const refusal = need === "command" ? commandsRefusal(workspace) : null;
  if (refusal !== null) return refusal;
  if (!canOpenSites(workspace)) return "An owner opens this in AMC, on the page What an AI may do.";
  return oneIsEnough(rulesNow(workspace).approvals, need === "command" ? "commands" : "web") ? null
    : `Two people have to say yes to ${need === "command" ? "a command" : "a web page"} here. When you work alone, your own yes can be enough: make your account with amc account, then open the page What an AI may do and ${need === "command" ? "switch commands on" : "add the site"} there.`;
}
/** Commands inside the fence of this folder, or the pages of one site, each with a question, as the page signs it (./commandsOn.ts, ./pagesOn.ts). True: it is open now. */
export async function signNeed(workspace: string, { page }: { readonly page?: string }, say: Say, confirm: Confirm): Promise<boolean> {
  const input = { workspace, ownerId: THIS_COMPUTER, checkOwner: personOnly(workspace), confirmOwner: () => Promise.reject(new ListRefusal("NOT_POSSIBLE", "This needs the page What an AI may do.")) };
  return await shownAndSigned((more) => page === undefined ? letCommandsRun({ ...input, ...more, terminal: true }, []) : letPagesOpen({ ...input, ...more }, new URL(page).hostname, false), say, confirm, () => true);
}

const personOnly = (workspace: string) => (): void => { const refusal = personRefusal(workspace); if (refusal !== null) throw new ListRefusal("NOT_POSSIBLE", refusal); };
async function shownAndSigned(change: (more: Pick<ListChangeInput, "approve" | "confirmed">) => Promise<ListPreview | ListSigned>, say: Say, confirm: Confirm, tells: (words: string) => boolean): Promise<boolean> {
  const seen = await change({});
  for (const line of [...seen.words, ...seen.weaker.map((point) => `Less strict: ${point}`), ...seen.also.filter(tells)]) say(line);
  if (!await confirm("Sign this for this folder?")) return false;
  await change({ approve: seen.digest, confirmed: seen.weaker });
  return true;
}

async function signHere(workspace: string, edit: ListEdit, say: Say, confirm: Confirm, tried?: ListChangeInput["tried"]): Promise<boolean> {
  const input: ListChangeInput = { edit, tried, workspace, ownerId: THIS_COMPUTER, checkOwner: personOnly(workspace) };
  return await shownAndSigned((more) => changeList({ ...input, ...more }), say, confirm, (words) => words === PACKAGES_RUN || words.includes("amc trust workspace"));
}
