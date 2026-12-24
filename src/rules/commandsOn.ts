/**
 * "Let agents run commands here": one step that writes the line for commands with its fence into the signed list and,
 * when the owner wants it, the rule that the own yes is enough. The list is signed first. If the second step stops,
 * commands still need as many people as before.
 */
import { budgetForAgent, loadVerifiedBudgetsConfig } from "../budgets/budgets.js";
import { rulesInForce, type RulesInForce } from "../governor/yesOutcomes.js";
import { FENCE_HIDES_NAMES } from "../sandbox/fenceFields.js";
import { nativeShellReadiness } from "../sandbox/nativeShellGate.js";
import { fencedCommandTool } from "../setup/starterProfiles.js";
import { SECRET_PATHS } from "../toolhub/closedPaths.js";
import type { ToolDefinition, ToolsConfig } from "../toolhub/toolsSchema.js";
import { sha256Hex } from "../utils/hash.js";
import { commandsFenced } from "./callRule.js";
import { commandRulesView, type CommandRulesView } from "./commandRules.js";
import { changeList, ListRefusal, type ListChangeInput, type ListEdit, type ListPreview, type ListSigned } from "./listChange.js";
import { asksForTwoAgain, oneIsEnough, ownYesOn, ownYesRefusal, previewOwnYes, signOwnYes } from "./ownYes.js";
import { namesOfToday } from "./closedNames.js";
import { byName, patternWords, readsOutside } from "./ruleWords.js";
import { closedByCompany, earlierLists, type Earlier } from "./toolSwitch.js";

const FENCE = fencedCommandTool().nativeSandbox!;

/** Why commands cannot be switched on here, or null. The way without a fence is never offered. */
export function commandsRefusal(workspace: string): string | null {
  if (closedByCompany(fencedCommandTool())) return "Your organisation does not allow commands on this computer.";
  const { decision, reason } = nativeShellReadiness(workspace);
  if (decision === "confined") return null;
  // On a Mac the reason names the way without a fence, so AMC leaves it out here.
  return `Commands need a fence here, and AMC found none.${process.platform === "darwin" || reason === null ? "" : ` ${reason}`}`;
}

interface CommandLine { readonly tool: ToolDefinition; readonly version: ToolsConfig["tools"]["version"] }
/** The line that commands get: the one that stands here or stood here last, with all its limits, and the fence around this folder without the internet and without the closed files. What ran without a question asks again. */
export function commandLine(now: ToolsConfig, earlier: Earlier): CommandLine {
  const here = byName(now).get("bash"), before = here === undefined ? earlier().find((list) => byName(list).has("bash")) : undefined;
  const last = here ?? before?.tools.allowedTools.find(({ name }) => name === "bash") ?? fencedCommandTool();
  const { questions, ...line } = last, always = questions?.always === undefined ? {} : { questions: { always: questions.always } };
  const { remote: _remote, egress: _egress, ...fence } = last.nativeSandbox ?? FENCE, then = before?.tools.version ?? now.tools.version;
  const hidden = FENCE_HIDES_NAMES ? { hiddenNames: [...new Set([...SECRET_PATHS, ...namesOfToday(now)])] } : {};
  return { tool: { ...line, ...always, nativeSandbox: { ...fence, ...hidden } }, version: FENCE_HIDES_NAMES ? 4 : then > now.tools.version ? then : now.tools.version };
}

const edit = (workspace: string): ListEdit => (document, now) => {
  const list = ["tools", "allowedTools"], at = now.tools.allowedTools.findIndex(({ name }) => name === "bash");
  if (now.tools.allowedTools[at]?.nativeSandbox !== undefined) return now; // nothing to change
  const { tool, version } = commandLine(now, earlierLists(workspace));
  if (at < 0) document.addIn(list, document.createNode(JSON.parse(JSON.stringify(tool))));
  else document.setIn([...list, at, "nativeSandbox"], document.createNode(JSON.parse(JSON.stringify(tool.nativeSandbox))));
  if (now.tools.allowedTools[at]?.questions?.skip !== undefined) document.deleteIn([...list, at, "questions", ...(tool.questions === undefined ? [] : ["skip"])]);
  if (version !== now.tools.version) document.setIn(["tools", "version"], version);
  const tools = now.tools.allowedTools;
  return { tools: { ...now.tools, version, allowedTools: at < 0 ? [...tools, tool] : tools.map((one, index) => index === at ? tool : one) } };
};

export interface CommandsView {
  /** "folder": commands run, and they can change no file here. */
  readonly state: "off" | "folder" | "on";
  /** Why they cannot be switched on, or null. */
  readonly refusal: string | null;
  /** What the owner reads first. */
  readonly about: readonly string[];
  /** What never runs, and what may run at all. Null: commands are off. */
  readonly rules: CommandRulesView | null;
  /** The rule that the own yes is enough. `refusal` says why it cannot be chosen, `ask` whether AMC asks if it should be two people again. */
  readonly ownYes: { readonly on: boolean; readonly refusal: string | null; readonly ask: boolean };
}

export function commandsView(rules: RulesInForce & { readonly tools: ToolsConfig }, earlier: Earlier): CommandsView {
  const { workspace, tools, approvals } = rules, here = byName(tools).get("bash");
  const state = here === undefined ? "off" : here.nativeSandbox === undefined ? "folder" : "on", refusal = commandsRefusal(workspace);
  const alone = oneIsEnough(approvals);
  return { state, refusal, about: state === "on" || refusal !== null ? [] : aboutCommands(rules, commandLine(tools, earlier).tool), rules: here === undefined ? null : commandRulesView(workspace, tools),
    ownYes: { on: ownYesOn(approvals), ask: asksForTwoAgain(rules),
      refusal: alone ? "One yes is enough here, also for deleting and moving files." : ownYesRefusal(rules, state === "on" ? commandsFenced(workspace) : refusal === null) } };
}

const CLOSED_FOR_COMMANDS = "A command cannot open secret files such as .env. Programs that read .env when they start, for example tests, then fail.";
/** `git show` reads an old .env out of Git's own store, and no name closes that. */
export const KEPT_IN_GIT = "What Git has kept can still be read, for example an older .env.";
/** The sentences for the form. The last two are true today and stop people who do not know them. */
function aboutCommands({ workspace }: RulesInForce, tool: ToolDefinition): string[] {
  const never = (tool.deny?.argvRegexDenylist ?? []).map(patternWords);
  let perDay: number | undefined;
  try { perDay = budgetForAgent(loadVerifiedBudgetsConfig(workspace), "default")?.daily.maxToolExecutes.WRITE_HIGH; } catch { perDay = 0; }
  return ["Commands run inside a fence. They can change files in this folder, and they cannot reach the network. AMC asks before each one.",
    ...(tool.nativeSandbox?.hiddenNames === undefined ? [`A command can read every file in this folder, also secret ones such as .env.${readsOutside("it")} So look at it before you say yes.`]
      : [`${CLOSED_FOR_COMMANDS} ${KEPT_IN_GIT}${readsOutside("it")}`]),
    ...(never.length > 0 ? [`These never run: ${never.join(", ")}.`] : []),
    "When this folder holds more than 20,000 files, a file that another folder shares, or a socket, no command starts.",
    ...(perDay === undefined ? [] : [perDay === 1 ? "1 command may run here in a day." : `${perDay} commands may run here in a day.`])];
}

export const rulesNow = (workspace: string): RulesInForce => ({ ...rulesInForce(workspace), own: { state: "none", digest: null } });
type Change = Omit<ListChangeInput, "edit">;

/** Without `approve` it says what would change. The digest covers both files, so the owner signs what stood on the page. */
export async function letCommandsRun(input: Change, ownYes: boolean): Promise<ListPreview | ListSigned> {
  const { workspace, approve } = input, refusal = commandsRefusal(workspace);
  if (refusal !== null) throw new ListRefusal("NOT_POSSIBLE", refusal);
  const list = (more: Partial<ListChangeInput> = {}) => changeList({ ...input, approve: undefined, edit: edit(workspace), outcomeOf: ownYes ? () => "It runs inside the fence." : undefined, ...more });
  const again = () => ({ rules: rulesNow(workspace), on: true, fenced: true });
  let seen: ListPreview;
  const own = ownYes ? previewOwnYes(again()) : null;
  try { seen = await list() as ListPreview; }
  catch (error) {
    // Somebody was faster, or the owner signs an old page.
    if (approve !== undefined && error instanceof ListRefusal && error.code === "NOTHING_TO_CHANGE") throw new ListRefusal("RULES_CHANGED", "It changed while you were reading. Open it again.", error);
    throw error;
  }
  const both: ListPreview = own === null ? seen : { ...seen, words: [...seen.words, ...own.words], weaker: [...seen.weaker, ...own.weaker], digest: sha256Hex(`${seen.digest}:${own.digest}`) };
  if (approve === undefined) return both;
  if (approve !== both.digest) throw new ListRefusal("RULES_CHANGED", "It changed while you were reading. Open it again.");
  const open = both.weaker.filter((point) => input.confirmed?.includes(point) !== true);
  if (open.length > 0) throw new ListRefusal("CONFIRM_WEAKER", `This makes AMC less strict. Confirm each point first: ${open.join(" ")}`);
  const signed = await list({ approve: seen.digest }) as ListSigned;
  if (own !== null) {
    try { await signOwnYes(input, true, own, again); }
    catch (error) { throw new ListRefusal("CHANGE_STOPPED", "Commands are on now, but your own yes is not enough yet: that step stopped. Open the page again to see which rules count now.", error); }
  }
  return { ...signed, ...both, signed: true };
}

/** The own yes alone: on, or two people again. */
export async function changeOwnYes(input: Change, on: boolean): Promise<ListPreview | { readonly signed: true; readonly digest: string; readonly words: readonly string[]; readonly weaker: readonly string[]; readonly also: readonly string[]; readonly eventId: string }> {
  const { workspace, approve } = input, again = () => ({ rules: rulesNow(workspace), on, fenced: commandsFenced(workspace) });
  input.checkOwner();
  const seen = previewOwnYes(again()), also = ["A question that is open now keeps the number it was asked with."];
  if (approve === undefined) return { signed: false, ...seen, also };
  if (approve !== seen.digest) throw new ListRefusal("RULES_CHANGED", "It changed while you were reading. Open it again.");
  if (seen.weaker.some((point) => input.confirmed?.includes(point) !== true)) throw new ListRefusal("CONFIRM_WEAKER", "This makes AMC less strict. Confirm each point first.");
  return { signed: true, ...seen, also, eventId: await signOwnYes(input, on, seen, again) };
}
