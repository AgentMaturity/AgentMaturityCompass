/**
 * "My own yes is enough to run a command": for an owner who works alone, behind the fence of this computer. The signed
 * rule of the kind names the tool and keeps its number (rules/callRule.ts). When a second person who may say yes joins,
 * AMC asks whether it should be two again, until an owner answers.
 */
import YAML from "yaml";
import { approvalPolicyPath, captureApprovalPolicyPublication, createFirstApprovalPolicySync } from "../approvals/approvalPolicyEngine.js";
import { approvalPolicySchema, type ApprovalClassPolicy, type ApprovalPolicy } from "../approvals/approvalPolicySchema.js";
import { loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { newestSignedRows } from "../governor/newestSignedRow.js";
import { peopleWho, type RulesInForce } from "../governor/yesOutcomes.js";
import { managedApprovalRule } from "../managed/managedFloorMerge.js";
import { assertOwnerMode } from "../mode/mode.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { houseChanged } from "../org/houseEvents.js";
import { captureOrgPairs, orgPairBytes } from "../org/preparedOrgPairs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { approvalRuleForCall } from "./callRule.js";
import { ListRefusal } from "./listChange.js";

export const OWN_YES_CHANGED = "OWN_YES_FOR_COMMANDS_CHANGED", OWN_YES_KEPT = "OWN_YES_FOR_COMMANDS_KEPT";
export const TWO_PEOPLE = "Two people work here, so two have to say yes.";
const COMMAND = { toolName: "bash", actionClass: "WRITE_HIGH" } as const, NAMES = ["approvalPolicy", "actionClasses", "WRITE_HIGH", "ownYesFor"];

const alone = (rule: Pick<ApprovalClassPolicy, "requiredApprovals" | "requireDistinctUsers">): boolean => rule.requiredApprovals <= 1 && !rule.requireDistinctUsers;
export const ownYesOn = (policy: ApprovalPolicy | null): boolean => policy?.approvalPolicy.actionClasses.WRITE_HIGH?.ownYesFor?.includes(COMMAND.toolName) === true;
/** One yes counts for every bigger change here, for example in a folder from `amc init --coding`. */
export const oneIsEnough = (policy: ApprovalPolicy | null): boolean => { const rule = policy?.approvalPolicy.actionClasses.WRITE_HIGH; return rule !== undefined && alone(rule); };

const withName = (policy: ApprovalPolicy, on: boolean): ApprovalPolicy => {
  const { ownYesFor, ...rule } = policy.approvalPolicy.actionClasses.WRITE_HIGH!, others = (ownYesFor ?? []).filter((name) => name !== COMMAND.toolName);
  const names = on ? [...others, COMMAND.toolName] : others;
  return { approvalPolicy: { ...policy.approvalPolicy, actionClasses: { ...policy.approvalPolicy.actionClasses, WRITE_HIGH: { ...rule, ...(names.length > 0 ? { ownYesFor: names } : {}) } } } };
};

/** Why the own yes cannot count here, or null. `fenced` says whether commands run in the fence, now or after the change that comes with it. */
export function ownYesRefusal(rules: RulesInForce, fenced: boolean): string | null {
  const { approvals, people, organisation, workspace } = rules;
  if (approvals?.approvalPolicy.actionClasses.WRITE_HIGH === undefined) return "AMC could not check the rules about who has to say yes. Look at them in House rules first.";
  if (!fenced) return "Commands need a fence here, so that your own yes can be enough.";
  if (people === null) return "AMC cannot say who works here, so two people have to say yes.";
  if (people.length > 1) return TWO_PEOPLE;
  const then = approvalRuleForCall(withName(approvals, true), COMMAND), [person] = people;
  if (person === undefined) return "Make your account first. Then AMC knows whose yes it is.";
  if (!person.roles.some((role) => then.rolesAllowed.includes(role))) return "The rules here do not let you say yes to a command. Look at them in House rules.";
  try { if (!alone(managedApprovalRule(organisation, then, COMMAND.toolName, COMMAND.actionClass))) return "Your organisation asks two people for a command."; }
  catch { return "AMC could not check the rules of your organisation, so two people have to say yes."; }
  try {
    const planned = loadActiveCompiledPolicy(workspace)?.runtimePolicy.approvals.WRITE_HIGH;
    if (planned !== undefined && !alone(planned)) return "A signed plan asks two people for a command. Make the plan again first: amc catalog compile.";
  } catch { return "AMC could not check the signed plan, so two people have to say yes."; }
  return null;
}

/** Whether AMC asks an owner if it should be two people again: a second one may say yes now, and nobody has answered since. */
export function asksForTwoAgain(rules: RulesInForce): boolean {
  if (!ownYesOn(rules.approvals) || oneIsEnough(rules.approvals)) return false;
  const here = peopleWho(rules, approvalRuleForCall(rules.approvals!, COMMAND));
  if (here !== null && here < 2) return false;
  try { return newestSignedRows(rules.workspace, [OWN_YES_CHANGED, OWN_YES_KEPT], 1)[0]?.meta_json.includes(OWN_YES_KEPT) !== true; } catch { return true; }
}

export interface OwnYesPreview { readonly digest: string; readonly words: readonly string[]; readonly weaker: readonly string[] }
interface Asked { readonly rules: RulesInForce; readonly on: boolean; readonly fenced: boolean }

/** What changes when the own yes begins or ends to be enough. Throws when AMC would not sign it. */
export function previewOwnYes({ rules, on, fenced }: Asked): OwnYesPreview {
  const policy = rules.approvals;
  if (ownYesOn(policy) === on) throw new ListRefusal("NOTHING_TO_CHANGE", "There is nothing to change. The rules say this already.");
  const refusal = on ? ownYesRefusal(rules, fenced) : null;
  if (refusal !== null) throw new ListRefusal("NOT_POSSIBLE", refusal);
  const people = policy!.approvalPolicy.actionClasses.WRITE_HIGH!.requiredApprovals;
  const words = [on ? "Your own yes is enough to run a command in a chat. A question waits 15 minutes." : `A command needs a yes from ${people === 2 ? "two" : people} different people again.`];
  const weaker = on ? [`One yes is enough for a command, and it may be yours. Until now ${people === 2 ? "two" : people} people had to say yes.`] : [];
  return { digest: sha256Hex(canonicalize({ before: policy, then: withName(policy!, on), words, weaker })), words, weaker };
}

export interface OwnYesChange { readonly workspace: string; readonly ownerId: string; readonly checkOwner: () => void }

/** Signs what `seen` said. `again` reads the rules once more, so nothing that changed in between is signed over. */
export async function signOwnYes({ workspace, ownerId, checkOwner }: OwnYesChange, on: boolean, seen: OwnYesPreview, again: () => Asked): Promise<string> {
  const beforePublish = (): void => { checkOwner(); assertOwnerMode(workspace, "policy approval edit"); };
  const changed = new ListRefusal("RULES_CHANGED", "It changed while you were reading. Open it again."), path = approvalPolicyPath(workspace);
  beforePublish();
  if (previewOwnYes(again()).digest !== seen.digest) throw changed;
  if (orgPairBytes(captureOrgPairs([path]), path) === null) createFirstApprovalPolicySync(workspace); // no question was asked here yet
  const previous = captureOrgPairs([path]), bytes = orgPairBytes(previous, path), { rules } = again();
  if (bytes === null || rules.approvals === null || previewOwnYes(again()).digest !== seen.digest) throw changed;
  const document = YAML.parseDocument(bytes.toString("utf8")), then = withName(rules.approvals, on), names = then.approvalPolicy.actionClasses.WRITE_HIGH!.ownYesFor;
  if (names === undefined) document.deleteIn(NAMES); else document.setIn(NAMES, names);
  const next = Buffer.from(document.toString());
  if (canonicalize(approvalPolicySchema.parse(YAML.parse(next.toString("utf8")))) !== canonicalize(then)) throw changed;
  const prepared = await captureApprovalPolicyPublication(workspace, next, { previous, beforePublish }).prepare();
  prepared.assertCurrent();
  prepared.publish();
  await prepared.appendSigned();
  const { eventId } = appendOpsAuditEvent({ workspace, auditType: OWN_YES_CHANGED, severity: "HIGH",
    payload: { ownerUserId: ownerId, on, words: seen.words, weaker: seen.weaker, previousDigest: sha256Hex(bytes), digest: sha256Hex(next) } });
  houseChanged(workspace, "HOUSE_RULES_CHANGED");
  return eventId;
}

/** The owner read the question and keeps the own yes. */
export function keepOwnYes({ workspace, ownerId, checkOwner }: OwnYesChange, rules: RulesInForce): string {
  checkOwner();
  assertOwnerMode(workspace, "policy approval edit");
  if (!asksForTwoAgain(rules)) throw new ListRefusal("NOTHING_TO_CHANGE", "There is nothing to change. The rules say this already.");
  const { eventId } = appendOpsAuditEvent({ workspace, auditType: OWN_YES_KEPT, severity: "HIGH", payload: { ownerUserId: ownerId, people: rules.people?.length ?? null } });
  houseChanged(workspace, "HOUSE_RULES_CHANGED");
  return eventId;
}
