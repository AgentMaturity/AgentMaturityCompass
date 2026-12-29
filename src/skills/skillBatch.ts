import { setImmediate } from "node:timers/promises";
import { StepRefusal } from "../studio/localOwner.js";
import { listSkillsForPage } from "./skillDesk.js";
import { planSkillDecision, refuseBeforeDeciding, type SkillStep } from "./skillSteps.js";

/**
 * Several skills accepted in one step, for a person who comes with many. Only a skill that waits, that AMC read whole and
 * in which its scan found nothing (`fitsTheList`, skillDesk.ts) goes this way. The page says before the password that
 * nobody opened these texts, and each signed row says so too. Stopping stays one at a time.
 */
export const MOST_AT_ONCE = 50;
interface SkillVersion { readonly name: string; readonly digest: string }

/** Refuses before a password is asked for. It reads the list again and does not trust what the page sent. */
export async function checkBatch(workspace: string, wanted: readonly SkillVersion[]): Promise<void> {
  refuseBeforeDeciding(workspace);
  if (wanted.length > MOST_AT_ONCE) throw new StepRefusal(400, "SKILL_TOO_MANY", `Take at most ${MOST_AT_ONCE} at once. Nothing was changed.`);
  const { skills } = await listSkillsForPage(workspace);
  for (const { name, digest } of wanted) {
    const now = skills.find(one => one.name === name && one.digest === digest);
    if (now === undefined) throw new StepRefusal(409, "SKILL_CHANGED", `${name} changed meanwhile. Open the list again. Nothing was changed.`);
    if (!now.fitsTheList) throw new StepRefusal(409, "SKILL_NEEDS_READING", `${name} cannot be taken from the list. Open it and read it. Nothing was changed.`);
  }
}

interface BatchAnswer { readonly accepted: readonly string[]; readonly left: readonly { readonly name: string; readonly why: string }[] }

/** One after the other, each checked again. One that changed meanwhile is left out, and the ones before it stay accepted. `accept` answers false when the person may go on no more. */
export async function acceptBatch(workspace: string, wanted: readonly SkillVersion[], accept: (skill: string, step: SkillStep) => Promise<boolean>): Promise<BatchAnswer> {
  const accepted: string[] = [], left: { name: string; why: string }[] = [];
  const versions = new Map(wanted.map(one => [JSON.stringify([one.name, one.digest]), one]));
  for (const { name, digest } of versions.values()) {
    await setImmediate();
    try {
      if (!await accept(name, planSkillDecision(workspace, name, digest, "accept"))) break;
      accepted.push(name);
    } catch (error) {
      if (!(error instanceof StepRefusal)) throw error;
      left.push({ name, why: error.code === "SKILL_CHANGED" ? `${name} changed meanwhile, so AMC did not accept it. Open the list again.` : `AMC did not accept ${name}. ${error.message}` });
    }
  }
  return { accepted, left };
}
