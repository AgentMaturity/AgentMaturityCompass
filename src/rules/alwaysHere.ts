/** "Always, in this folder" at a question in the terminal: the same signed rule as on the page "What an AI may do", for exactly this command, or for all commands that only look when it is one of them. */
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { regulatedWorkspace } from "../studio/regulatedWorkspace.js";
import { THIS_COMPUTER } from "../you/personalFile.js";
import { askRefusal, CLOSE_NAMES_FIRST } from "./commandQuestions.js";
import { aboutSites, editCommandSites, PACKAGES_RUN, type SetId } from "./commandSites.js";
import { commandsFenced, OWN_YES_TOOLS } from "./callRule.js";
import { changeOwnYes, commandsRefusal, FENCED, letCommandsRun, ownYesView, rulesNow } from "./commandsOn.js";
import { closingFirst, editCommandRule, entryFor, letLookAround } from "./commandRules.js";
import { goalNeeds, letGoalsRun } from "./goalNeeds.js";
import { changeList, planFixesList, ListRefusal, type ListChangeInput, type ListEdit, type ListPreview, type ListSigned } from "./listChange.js";
import { onlyLooks } from "./onlyLooks.js";
import { editFolders } from "./openFolders.js";
import { namedOwnerRefusal, oneIsEnough, ownYesOn, ownYesRefusal, type ProgramYesKind } from "./ownYes.js";
import { letPagesOpen } from "./pagesOn.js";
import { programToSign } from "./programYes.js";
import { personRefusal, WHEN_SIGNED } from "./rulesCli.js";

type Say = (line: string) => void;
type Confirm = (question: string) => Promise<boolean>;

/** Whether the person at this terminal owns this folder alone, under rules of their own. */
export const signsHere = (workspace: string): boolean => personRefusal(workspace) === null && namedOwnerRefusal(workspace) === null;
/** Whether the person at this terminal can sign such a rule for this command now. In doubt the terminal does not offer it. */
export function canAlways(workspace: string, { command, workdir }: { readonly command: string; readonly workdir: string }): boolean {
  if (workdir !== "." || !signsHere(workspace)) return false;
  try {
    if (!onlyLooks(workspace, command)) entryFor("skip", command);
    const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace);
    return signatureValid && config !== null && [null, CLOSE_NAMES_FIRST].includes(askRefusal(workspace, config)) && !planFixesList(workspace);
  } catch { return false; }
}

/** Shows the rule, what it makes less strict and what the person has to do afterwards, and signs it after one yes. False: the person did not say yes, and nothing changed. */
export const signAlways = (workspace: string, command: string, say: Say, confirm: Confirm): Promise<boolean> =>
  signHere(workspace, closingFirst(workspace, onlyLooks(workspace, command) ? letLookAround(workspace) : editCommandRule(workspace, { list: "skip", text: command, on: true })), say, confirm);

/** Whether the person at this terminal can open web sites for commands now. */
export const canOpenSites = (workspace: string): boolean => signsHere(workspace) && !planFixesList(workspace);
/** The same for a group of web sites that a command needs. */
export const signSites = (workspace: string, id: SetId, say: Say, confirm: Confirm): Promise<boolean> => signHere(workspace, editCommandSites(workspace, { sets: [id], on: true }), say, confirm, aboutSites);

/** The tool program of this tool, when the person at this terminal can sign that their own yes is enough for it. */
export const programHere = (workspace: string, toolName: string): ReturnType<typeof programToSign> => signsHere(workspace) ? programToSign(workspace, toolName) : null;
export const signProgram = (workspace: string, kind: ProgramYesKind, say: Say, confirm: Confirm): Promise<boolean> =>
  shownAndSigned((more) => changeOwnYes({ ...more, workspace, ownerId: THIS_COMPUTER, checkOwner: personOnly(workspace), confirmOwner: () => Promise.reject(new ListRefusal("NOT_POSSIBLE", "This needs the page What an AI may do.")), terminal: true }, kind, true), say, confirm, () => true);

/** The site of a page, a folder outside this one that is only for reading, or everything that a goal still needs (./goalNeeds.ts), with the check that goes on the list. Without one of them it is commands alone, and with `looking` the ones that only look need no question. */
type Needed = { readonly page?: string; readonly folder?: { readonly path: string; readonly agent: string }; readonly goal?: { readonly check?: string }; readonly looking?: true };
const switchesCommands = (workspace: string, { page, folder, goal }: Needed): boolean => page === undefined && folder === undefined && (goal === undefined || goalNeeds(workspace).includes("commands"));
const THERE = "To get there, type amc up in another terminal window.";
/** The one thing to do after a refusal. Agent mode keeps amc up from starting too, so there the mode comes first. */
const wayFrom = (refusal: string): string => refusal.includes("agent mode") ? "An owner can change that at a terminal: amc mode owner."
  : refusal.includes("House rules") ? THERE : `An owner opens this on the page What an AI may do. ${THERE}`;
/**
 * Commands inside the fence of this folder, or the pages of one site, each with a question, as the page signs it (./commandsOn.ts, ./pagesOn.ts), or one more folder to read in (./openFolders.ts).
 * Where two people would have to say yes, the same paper says that the own yes of this person is enough: without it a signature here would lead
 * to a question that nobody can answer alone. A refusal names the one thing to do next.
 */
const openNeed = (workspace: string, need: Needed) => async (more: Confirmed): Promise<ListPreview | ListSigned> => {
  if (need.folder !== undefined) {
    const alone = personRefusal(workspace) ?? namedOwnerRefusal(workspace);
    if (alone !== null) throw new ListRefusal("NOT_POSSIBLE", `${alone} ${wayFrom(alone)}`);
    return await changeList({ ...more, workspace, ownerId: THIS_COMPUTER, checkOwner: personOnly(workspace), edit: editFolders(workspace, { ...need.folder, on: true }) });
  }
  const input = { ...more, workspace, ownerId: THIS_COMPUTER, checkOwner: personOnly(workspace), confirmOwner: () => Promise.reject(new ListRefusal("NOT_POSSIBLE", "This needs the page What an AI may do.")), terminal: true as const };
  const { page, goal } = need, commands = switchesCommands(workspace, need), never = commands ? commandsRefusal(workspace) : null;
  if (never !== null) throw new ListRefusal("NOT_POSSIBLE", never);
  // A goal in a folder where commands run already leaves the number of people as it is.
  const rules = rulesNow(workspace), kind = page === undefined ? "commands" : "web", one = (goal !== undefined && !commands) || oneIsEnough(rules.approvals, kind), refusal = personRefusal(workspace) ?? (one ? null : ownYesRefusal(rules, kind, true, true)) ?? namedOwnerRefusal(workspace, rules);
  if (refusal !== null) throw new ListRefusal("NOT_POSSIBLE", `${refusal} ${wayFrom(refusal)}`);
  if (rules.firewall === "untrusted") throw new ListRefusal("NOT_POSSIBLE", "AMC could not check the rules of this folder, so it refuses every step here. Look at them first: amc firewall status");
  // An own yes for commands from before ends when they come back, so it is signed again here. One for web pages goes on.
  if (page !== undefined) return await letPagesOpen(input, new URL(page).hostname, !one && !ownYesOn(rules.approvals, kind));
  return goal === undefined ? await letCommandsRun(input, one ? [] : ["commands"], [], need.looking && letLookAround(workspace, true, !one)) : await letGoalsRun(input, one ? [] : ["commands"], goal.check);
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
    // Only the check of the goal is missing, and nobody has named it yet.
    if (error.code === "NOTHING_TO_CHANGE") return need.goal !== undefined && need.goal.check === undefined ? null
      : `${need.folder === undefined ? "An owner opened it a moment ago." : error.message} It counts from your next message on.`;
    return error.code === "RULES_NOT_TRUSTED" ? `${error.message} To see what is wrong with them, type amc policy action verify in another terminal window.` : error.message;
  }
}
/** What a person signed: nothing, this, or this and that commands that only look need no question. */
type Signed = boolean | "looking";
/** Not false: it is open now. `choose` gives the letter that the person typed; with it the paper for commands also offers looking around. */
export async function signNeed(workspace: string, need: Needed, say: Say, confirm: Confirm, choose?: (question: string) => Promise<string>): Promise<Signed> {
  if (switchesCommands(workspace, need)) say(FENCED);
  const change = openNeed(workspace, need);
  if (choose === undefined || Object.keys(need).length > 0) return await shownAndSigned(change, say, confirm, () => true, need.goal !== undefined);
  const more = openNeed(workspace, { looking: true }), both = await more({}).catch((error: unknown) => { if (error instanceof ListRefusal) return null; throw error; });
  if (both === null) return await shownAndSigned(change, say, confirm, () => true);
  const alone = await change({}), lines = paper(alone);
  // Every line of the second paper that the first one does not have. One that begins as a line above goes on where that one ends.
  const added = paper(both).filter((line) => !lines.includes(line)).map((line) => line.slice(lines.find((one) => line.startsWith(one))?.length ?? 0).trim());
  for (const line of [...lines, "With l you sign this too:", ...added]) say(line);
  const key = await choose("Sign this for this folder? y signs it, l lets the AI look around too, Enter signs nothing: ");
  if (!["y", "yes", "l"].includes(key)) return false;
  const [signs, seen] = key === "l" ? [more, both] : [change, alone];
  await signs({ approve: seen.digest, confirmed: seen.weaker });
  return key === "l" ? "looking" : true;
}

const personOnly = (workspace: string) => (): void => { const refusal = personRefusal(workspace) ?? namedOwnerRefusal(workspace); if (refusal !== null) throw new ListRefusal("NOT_POSSIBLE", `${refusal} ${wayFrom(refusal)}`); };
type Confirmed = Pick<ListChangeInput, "approve" | "confirmed">;
/** The line that says that the person has to trust this folder once more, before an AI works here again. */
const trustsAgain = (words: string): boolean => words.includes("amc trust workspace");
const paper = (seen: Pick<ListPreview, "words" | "weaker" | "also">, tells: (words: string) => boolean = () => true): readonly string[] => [WHEN_SIGNED, ...seen.words, ...seen.weaker.map((point) => `Less strict: ${point}`), ...seen.also.filter(tells)];
async function shownAndSigned(change: (more: Confirmed) => Promise<Pick<ListPreview, "digest" | "words" | "weaker" | "also">>, say: Say, confirm: Confirm, tells: (words: string) => boolean, goal = false): Promise<boolean> {
  const seen = await change({});
  for (const line of paper(seen, tells)) say(line);
  if (!await confirm(goal && !seen.also.some(trustsAgain) ? "Sign this for this folder and start the goal?" : "Sign this for this folder?")) return false;
  await change({ approve: seen.digest, confirmed: seen.weaker });
  return true;
}

async function signHere(workspace: string, edit: ListEdit, say: Say, confirm: Confirm, tried?: ListChangeInput["tried"]): Promise<boolean> {
  const input: ListChangeInput = { edit, tried, workspace, ownerId: THIS_COMPUTER, checkOwner: personOnly(workspace) };
  return await shownAndSigned((more) => changeList({ ...input, ...more }), say, confirm, (words) => words === PACKAGES_RUN || trustsAgain(words));
}
