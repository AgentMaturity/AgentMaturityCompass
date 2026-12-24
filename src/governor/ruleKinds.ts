/** The nine kinds of action as House rules shows them: what a yes leads to here, whether there is a switch for it, and the note beside the rule. */
import type { ActionClass } from "../types.js";
import { reviewOverdue } from "./controlNote.js";
import { WHAT, dayWords, forReal } from "./workingRules.js";
import { kindOutcomes, organisationRefuses, rulesInForce, workingRulesMissing } from "./yesOutcomes.js";

export interface RuleKind {
  readonly actionClass: ActionClass; readonly what: string; readonly state: string; readonly sentence: string;
  /** Null: no choice here. Otherwise whether a yes lets it run for real now. */
  readonly forReal: boolean | null;
  /** The switch for the working rules turns this kind on. */
  readonly working: boolean;
  /** No button of AMC changes this kind. */
  readonly byFile: boolean;
  readonly why: string | null; readonly reviewBy: string | null; readonly lookAgain: string | null; readonly overdue: boolean;
}

const WITH_A_SWITCH: readonly ActionClass[] = ["READ_ONLY", "WRITE_LOW", "WRITE_HIGH", "NETWORK_EXTERNAL"];

/** For the whole workspace, so without the stricter rules of one agent. Null: AMC cannot check the signed rules. */
export function ruleKinds(workspace: string, now = new Date()): RuleKind[] | null {
  try {
    const rules = { ...rulesInForce(workspace), own: { state: "none" as const, digest: null } };
    if (rules.policyState !== "signed") return null;
    const { actions } = rules.governor().policy, missing = workingRulesMissing(rules)?.kinds ?? [];
    return kindOutcomes(rules).map(({ actionClass, outcome, afterYes, sentence }): RuleKind => {
      const rule = actions.find((one) => one.actionClass === actionClass), byFile = !WITH_A_SWITCH.includes(actionClass) || rule === undefined || rule.sensitive === true;
      return { actionClass, what: WHAT[actionClass], sentence, byFile, working: missing.includes(actionClass),
        state: outcome === "runs" ? "Runs on its own" : { runs: "For real after a yes", simulated: "Only tried out", refused: "Does not run", unknown: "Not known" }[afterYes],
        forReal: actionClass === "NETWORK_EXTERNAL" && !byFile && !organisationRefuses(rules, actionClass) ? forReal(rule) : null,
        why: rule?.why ?? null, reviewBy: rule?.reviewBy ?? null, lookAgain: rule?.reviewBy === undefined ? null : dayWords(rule.reviewBy), overdue: rule?.reviewBy !== undefined && reviewOverdue(rule.reviewBy, now) };
    });
  } catch { return null; }
}
