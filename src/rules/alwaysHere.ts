/** "Always, in this folder" at a question in the terminal: the same signed rule as on the page "What an AI may do", for exactly this command, or for all commands that only look when it is one of them. */
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { regulatedWorkspace } from "../studio/regulatedWorkspace.js";
import { THIS_COMPUTER } from "../you/personalFile.js";
import { askRefusal, CLOSE_NAMES_FIRST, keepsQuestion } from "./commandQuestions.js";
import { aboutSites, editCommandSites, PACKAGES_RUN, type SetId } from "./commandSites.js";
import { commandsFenced, OWN_YES_TOOLS } from "./callRule.js";
import { commandsRefusal, FENCED, letCommandsRun, ownYesView, rulesNow } from "./commandsOn.js";
import { closingFirst, editCommandRule, entryFor, letLookAround } from "./commandRules.js";
import { LOOKING } from "./keptNames.js";
import { changeList, planFixesList, ListRefusal, type ListChangeInput, type ListEdit, type ListPreview, type ListSigned } from "./listChange.js";
import { editFolders } from "./openFolders.js";
import { oneIsEnough, ownYesOn, ownYesRefusal } from "./ownYes.js";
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

type Needed = { readonly page?: string; /** A folder outside this one, only for reading. */ readonly folder?: { readonly path: string; readonly agent: string } };
const THERE = "To get there, type amc up in another terminal window.";
/** The one thing to do after a refusal. Agent mode keeps amc up from starting too, so there the mode comes first. */
const wayFrom = (refusal: string): string => refusal.includes("agent mode") ? "An owner can change that at a terminal: amc mode owner."
  : refusal.includes("House rules") ? THERE : `An owner opens this on the page What an AI may do. ${THERE}`;
/**
 * Commands inside the fence of this folder, or the pages of one site, each with a question, as the page signs it (./commandsOn.ts, ./pagesOn.ts), or one more folder to read in (./openFolders.ts).
 * Where two people would have to say yes, the same paper says that the own yes of this person is enough: without it a signature here would lead
 * to a question that nobody can answer alone. A refusal names the one thing to do next.
 */
const openNeed = (workspace: string, { page, folder }: Needed) => async (more: Confirmed): Promise<ListPreview | ListSigned> => {
  if (folder !== undefined) {
    const alone = personRefusal(workspace);
    if (alone !== null) throw new ListRefusal("NOT_POSSIBLE", `${alone} ${wayFrom(alone)}`);
    return await changeList({ ...more, workspace, ownerId: THIS_COMPUTER, checkOwner: personOnly(workspace), edit: editFolders(workspace, { ...folder, on: true }) });
  }
  const input = { ...more, workspace, ownerId: THIS_COMPUTER, checkOwner: personOnly(workspace), confirmOwner: () => Promise.reject(new ListRefusal("NOT_POSSIBLE", "This needs the page What an AI may do.")), terminal: true as const };
  const never = page === undefined ? commandsRefusal(workspace) : null;
  if (never !== null) throw new ListRefusal("NOT_POSSIBLE", never);
  const rules = rulesNow(workspace), kind = page === undefined ? "commands" : "web", one = oneIsEnough(rules.approvals, kind), refusal = personRefusal(workspace) ?? (one ? null : ownYesRefusal(rules, kind, true, true));
  if (refusal !== null) throw new ListRefusal("NOT_POSSIBLE", `${refusal} ${wayFrom(refusal)}`);
  // An own yes for commands from before ends when they come back, so it is signed again here. One for web pages goes on.
  return page === undefined ? await letCommandsRun(input, one ? [] : ["commands"]) : await letPagesOpen(input, new URL(page).hostname, !one && !ownYesOn(rules.approvals, kind));
};
/**
 * A step waits for two people and an owner works here alone: where the own yes becomes enough. Null: it is so already, or it cannot be. In doubt AMC
 * says nothing, and it never advises one person in place of two where a workspace is for regulated work.
 */
export function ownYesWay(workspace: string, toolName: string): string | null {
  if (!OWN_YES_TOOLS.has(toolName) || personRefusal(workspace) !== null || regulatedWorkspace(workspace)) return null;
  try {
    const kind = toolName === "bash" ? "commands" : "web", { on, refusal } = ownYesView(rulesNow(workspace), kind, kind === "web" || commandsFenced(workspace));
    return on || refusal !== null ? null : `You work here alone, so your own yes can be enough. On the page What an AI may do, press “Make my own yes enough”, and then ask again here. ${THERE}`;
  } catch { return null; }
}
/** Why the person at this terminal cannot open this here now, or null. */
export async function staysOffHere(workspace: string, need: Needed): Promise<string | null> {
  try { await openNeed(workspace, need)({}); return null; }
  catch (error) {
    if (!(error instanceof ListRefusal)) throw error;
    if (error.code === "NOTHING_TO_CHANGE") return `${need.folder ? error.message : "An owner opened it a moment ago."} It counts from your next message on.`;
    return error.code === "RULES_NOT_TRUSTED" ? `${error.message} To see what is wrong with them, type amc policy action verify in another terminal window.` : error.message;
  }
}
/** True: it is open now. */
export async function signNeed(workspace: string, need: Needed, say: Say, confirm: Confirm): Promise<boolean> {
  if (need.page === undefined && need.folder === undefined) say(FENCED);
  return await shownAndSigned(openNeed(workspace, need), say, confirm, () => true);
}

const personOnly = (workspace: string) => (): void => { const refusal = personRefusal(workspace); if (refusal !== null) throw new ListRefusal("NOT_POSSIBLE", refusal); };
type Confirmed = Pick<ListChangeInput, "approve" | "confirmed">;
async function shownAndSigned(change: (more: Confirmed) => Promise<ListPreview | ListSigned>, say: Say, confirm: Confirm, tells: (words: string) => boolean): Promise<boolean> {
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
