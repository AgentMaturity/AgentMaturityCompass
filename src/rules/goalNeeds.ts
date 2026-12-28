/**
 * What `/goal` needs from the signed list before its first round: commands, a check that says when the goal is reached,
 * and helpers, because one works in each round. All that is missing goes into one paper, so the person signs once. Nobody
 * is asked here: the terminal shows the paper (./alwaysHere.ts), and a page can sign the same one.
 */
import { suggestChecks, tellsWhenDone } from "../toolhub/checkSuggestions.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { aboutChecks } from "./checkWords.js";
import { letCommandsRun } from "./commandsOn.js";
import { changeList, ListRefusal, type ListEdit, type ListPreview, type ListSigned } from "./listChange.js";
import { editMyChecks, foundAs, type FoundChecks } from "./myChecks.js";
import type { OwnYesKind } from "./ownYes.js";
import { byName } from "./ruleWords.js";
import { switchTools } from "./toolSwitch.js";

export type GoalNeed = "commands" | "check" | "helpers";
/** What the signed list of this folder lacks, in the order in which the paper names it. */
export function goalNeeds(workspace: string): readonly GoalNeed[] {
  const { config } = loadVerifiedToolsConfigSnapshot(workspace), here = config === null ? null : byName(config);
  return [...(here?.has("bash") ? [] : ["commands" as const]), ...(tellsWhenDone(config?.tools.afterEdits?.checks ?? []) ? [] : ["check" as const]), ...(here?.has("delegate") ? [] : ["helpers" as const])];
}

/** The body that npm writes into every new project. It only says that there are no tests. */
const NO_TESTS = /no test specified/;
/** The one check that AMC proposes: the tests of the project, else the first check that it finds and that changes no file. The command comes from the fixed table of AMC, never from a file. */
export function proposedCheck(workspace: string): FoundChecks["found"][number] | null {
  const off = goalNeeds(workspace).includes("commands"); // then the paper itself says whether the command may run
  const found = suggestChecks(workspace).suggestions.filter(({ preflight, note, shownScript = "" }) => (off || preflight?.ok === true) && note === undefined && !NO_TESTS.test(shownScript));
  const one = found.find(({ id }) => id === "test") ?? found[0];
  return one === undefined ? null : foundAs(one);
}

/** Beside the commands: the check, when the goal needs one, and helpers. What is there already stays as it is. */
const goalEdit = (workspace: string, check: string | undefined): ListEdit => (document, now) => {
  const known = suggestChecks(workspace).suggestions.find(({ command }) => command === check), kind = known && foundAs(known).kind;
  const listed = now.tools.afterEdits?.checks.find(({ command }) => command === check); // AMC proposes no check that is on the list already
  if (known?.note !== undefined || (listed !== undefined && !tellsWhenDone([listed]))) throw new ListRefusal("NOT_POSSIBLE", "This command only tidies the files, so it cannot show that the goal is reached. Name another one.");
  return switchTools(workspace, ["delegate"], true)(document, check === undefined ? now : editMyChecks(workspace, { keep: [{ command: check, kind }] })(document, now) as ToolsConfig);
};

/** Without `approve` it says what would change. `ownYes` counts only when this paper switches commands on. */
export const letGoalsRun = (input: Parameters<typeof letCommandsRun>[0], ownYes: readonly OwnYesKind[], check?: string): Promise<ListPreview | ListSigned> => goalNeeds(input.workspace).includes("commands")
  ? letCommandsRun(input, ownYes, [], goalEdit(input.workspace, check)) : changeList({ ...input, edit: goalEdit(input.workspace, check), tried: aboutChecks });
