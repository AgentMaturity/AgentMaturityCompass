import { join } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { PLAN_FIXES_LIST, planFixesList } from "../rules/listChange.js";
import { changedMeanwhile, StepRefusal } from "../studio/localOwner.js";
import { lookUpSkills } from "./skillDesk.js";
import { refuseBeforeDeciding } from "./skillSteps.js";
import { isClosed, readSkillSwitches, SKILL_SWITCHES_REL, switchSkills } from "./skillSwitches.js";
import { planSkillTool } from "./skillToolGrant.js";

/**
 * May an AI start a skill by itself, or only when a person types its name? For all skills of this computer, or for one.
 * Planned first, reading only, for the page (src/api/skillsRouter.ts) and the terminal (src/cli-skills-commands.ts) alike.
 * The caller writes each step's signed row before it runs the step, and asks for a password before anything opens.
 */
export interface ByItselfStep {
  readonly row: { readonly auditType: string; readonly payload: Record<string, unknown> };
  readonly run: () => void | Promise<void>;
}

function refuseSwitching(workspace: string): void {
  refuseBeforeDeciding(workspace);
  if (process.env.AMC_NO_SIGN === "1") throw new StepRefusal(409, "SKILL_NO_SIGNING", "AMC runs without signing here, so it changed nothing.");
  if (readSkillSwitches() === "corrupt") {
    throw new StepRefusal(409, "SKILL_RECORDS_UNREADABLE", `AMC cannot read ${join(resolveAmcHome(), SKILL_SWITCHES_REL)}. Move that file aside, then try again. Nothing was changed.`);
  }
}

const switched = (which: readonly string[] | "all", byItself: boolean, by: string, about: Record<string, unknown>): ByItselfStep =>
  ({ row: { auditType: "SKILL_SWITCHED", payload: { byItself, ...about } }, run: () => { switchSkills(which, !byItself, by); } });

/** For all skills. Opening also adds the tool to the signed list of tools of this folder when it is missing there. */
export function planByItself(workspace: string, byItself: boolean, by: string): readonly ByItselfStep[] {
  refuseSwitching(workspace);
  const switches = readSkillSwitches(), closed = switches === "corrupt" || switches.all !== undefined;
  const tool = byItself ? planSkillTool(workspace) : null;
  if (tool !== null && planFixesList(workspace)) throw new StepRefusal(409, "SKILL_TOOL_LIST_PLANNED", `${PLAN_FIXES_LIST} Nothing was changed.`);
  return [
    ...(tool === null ? [] : [{ row: { auditType: "SKILL_TOOL_ADDED", payload: { tool: "skill.load", toolsSha256Before: tool.before, toolsSha256After: tool.after } }, run: tool.publish }]),
    ...(closed === byItself ? [switched("all", byItself, by, { skill: null })] : [])
  ];
}

/** For one skill, in the version that the person looks at. */
export function planOneByItself(workspace: string, name: string, digest: string | undefined, byItself: boolean, by: string): readonly ByItselfStep[] {
  refuseSwitching(workspace);
  const named = lookUpSkills(workspace, name).entries.filter(one => one.card.name === name && one.removed === undefined);
  if (named.length === 0) throw new StepRefusal(404, "SKILL_UNKNOWN", "AMC has no skill with this name. Open the list again.");
  const meant = named.filter(one => digest === undefined || one.card.digest === digest);
  if (meant.length === 0) throw changedMeanwhile("SKILL_CHANGED");
  const refuse = (code: string, words: string): StepRefusal => new StepRefusal(409, code, `${words} Nothing was changed.`);
  if (meant.some(one => one.card.onlyWhenAsked === "file")) throw refuse("SKILL_CLOSED_BY_FILE", "Its own file says so. To change it, change the file.");
  if (byItself && meant.some(one => one.card.onlyWhenAsked === "all")) throw refuse("SKILL_ALL_CLOSED", "An AI may start no skill by itself now. Open that for all skills first.");
  if (!byItself && meant.some(one => one.skill?.userInvocable === false)) throw refuse("SKILL_ONLY_AI", "Only the AI can start this skill, so nobody could use it any more. Take it out of use instead.");
  const places = meant.map(one => one.place), switches = readSkillSwitches();
  const alreadySo = places.every(place => isClosed(switches, place) !== byItself);
  return alreadySo ? [] : [switched(places, byItself, by, { skill: name, treeSha256: meant[0]!.card.digest, places })];
}
