/**
 * "My own yes is enough", for an owner who works alone: to run a command behind the fence of this computer, to open web
 * pages with AMC's own tools, and to use the tools of one tool program (./programYes.ts). The signed rule of the kind names the tools and keeps its number (rules/callRule.ts). When a second person who may say yes joins,
 * AMC asks whether it should be two again, until an owner answers. For a tool program it is two again at once.
 */
import YAML from "yaml";
import { approvalPolicyPath, captureApprovalPolicyPublication, createFirstApprovalPolicySync } from "../approvals/approvalPolicyEngine.js";
import { approvalPolicySchema, type ApprovalClassPolicy, type ApprovalPolicy } from "../approvals/approvalPolicySchema.js";
import { peopleState } from "../auth/firstPerson.js";
import type { UserRole } from "../auth/roles.js";
import { loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { newestSignedRows } from "../governor/newestSignedRow.js";
import { peopleWho, rulesInForce, type RulesInForce } from "../governor/yesOutcomes.js";
import { managedApprovalRule } from "../managed/managedFloorMerge.js";
import { assertOwnerMode } from "../mode/mode.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { houseChanged } from "../org/houseEvents.js";
import { captureOrgPairs, orgPairBytes } from "../org/preparedOrgPairs.js";
import { ordinaryWorkspace } from "../studio/regulatedWorkspace.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import type { ActionClass } from "../types.js";
import { approvalRuleForCall, OWN_YES_TOOLS } from "./callRule.js";
import { ListRefusal } from "./listRefusal.js";

const TWO_PEOPLE = "Two people work here, so two have to say yes.";
const WHO_IS_HERE = "AMC cannot say who works here, so two people have to say yes.";
/** As many names as the rule takes (approvals/approvalPolicySchema.ts). */
const MOST_NAMES = 16;
/** What an own yes can be enough for. Every sentence names this and nothing else. */
export type OwnYesKind = "commands" | "web" | ProgramYesKind;
/** One tool program, as the person allowed it: `mcp:<its name>:<the fingerprint of that yes>`. The rule holds these words as they are. */
export type ProgramYesKind = `mcp:${string}`;
interface About { readonly actionClass: ActionClass; readonly first: string; readonly does: string; readonly what: string; readonly started: string; readonly changed: string; readonly kept: string }
const KINDS = {
  commands: { actionClass: "WRITE_HIGH", first: "bash", does: "run a command", what: "a command", started: "OWN_YES_FOR_COMMANDS_STARTED", changed: "OWN_YES_FOR_COMMANDS_CHANGED", kept: "OWN_YES_FOR_COMMANDS_KEPT" },
  web: { actionClass: "NETWORK_EXTERNAL", first: "web_fetch", does: "open a web page or search the web", what: "a web page or a search", started: "OWN_YES_FOR_WEB_PAGES_STARTED", changed: "OWN_YES_FOR_WEB_PAGES_CHANGED", kept: "OWN_YES_FOR_WEB_PAGES_KEPT" }
} as const satisfies Readonly<Record<Exclude<OwnYesKind, ProgramYesKind>, About>>;
const OWN_YES_KINDS = Object.keys(KINDS) as (keyof typeof KINDS)[];
const isProgram = (kind: OwnYesKind): kind is ProgramYesKind => kind.startsWith("mcp:");
/** Everything up to the fingerprint, so that a new yes to a program takes the place of the one before. */
const programOf = (kind: ProgramYesKind): string => kind.slice(0, kind.lastIndexOf(":") + 1);
const about = (kind: OwnYesKind): About => {
  if (!isProgram(kind)) return KINDS[kind];
  const id = kind.split(":")[1]!;
  return { actionClass: "WRITE_HIGH", first: `mcp_${id}_${"0".repeat(16)}`, does: `use a tool of ${id}`, what: `a tool of ${id}`, started: "OWN_YES_FOR_TOOL_PROGRAMS_STARTED", changed: "OWN_YES_FOR_TOOL_PROGRAMS_CHANGED", kept: "OWN_YES_FOR_TOOL_PROGRAMS_KEPT" };
};
const toolsOf = (kind: OwnYesKind): string[] => isProgram(kind) ? [kind] : [...OWN_YES_TOOLS].filter(([, actionClass]) => actionClass === KINDS[kind].actionClass).map(([name]) => name);
const ruleOf = (policy: ApprovalPolicy | null, kind: OwnYesKind): ApprovalClassPolicy | undefined => policy?.approvalPolicy.actionClasses[about(kind).actionClass];
const callOf = (kind: OwnYesKind) => ({ toolName: about(kind).first, actionClass: about(kind).actionClass });

const alone = (rule: Pick<ApprovalClassPolicy, "requiredApprovals" | "requireDistinctUsers">): boolean => rule.requiredApprovals <= 1 && !rule.requireDistinctUsers;
export const ownYesOn = (policy: ApprovalPolicy | null, kind: OwnYesKind): boolean => toolsOf(kind).some((name) => ruleOf(policy, kind)?.ownYesFor?.includes(name) === true);
/** One yes counts for everything of this kind here, for example in a folder from `amc init --coding`. */
export const oneIsEnough = (policy: ApprovalPolicy | null, kind: OwnYesKind): boolean => { const rule = ruleOf(policy, kind); return rule !== undefined && alone(rule); };

const withNames = (policy: ApprovalPolicy, on: boolean, kinds: readonly OwnYesKind[]): ApprovalPolicy => kinds.reduce((now, kind) => {
  const { ownYesFor, ...rule } = ruleOf(now, kind)!, tools = toolsOf(kind), others = (ownYesFor ?? []).filter((name) => isProgram(kind) ? !name.startsWith(programOf(kind)) : !tools.includes(name));
  const names = on ? [...others, ...tools] : others;
  return { approvalPolicy: { ...now.approvalPolicy, actionClasses: { ...now.approvalPolicy.actionClasses, [about(kind).actionClass]: { ...rule, ...(names.length > 0 ? { ownYesFor: names } : {}) } } } };
}, policy);
export const withoutOwnYes = (policy: ApprovalPolicy, kinds: readonly OwnYesKind[]): ApprovalPolicy => withNames(policy, false, kinds);

/**
 * The roles of the one person whose yes it would be, or why there is none. A person at the terminal of this computer answers as an
 * owner (approvals/approvalQuorum.ts): while nobody has made an account that is the only person here, and afterwards the one account has to be an owner's.
 */
function rolesHere({ people, workspace }: RulesInForce, terminal: boolean): readonly UserRole[] | string {
  if (people === null) return WHO_IS_HERE;
  if (people.length > 1) return TWO_PEOPLE;
  const [person] = people;
  if (!terminal) return person?.roles ?? "Make your account first. Then AMC knows whose yes it is.";
  try { return peopleState(workspace) !== "owner" || person?.roles.includes("OWNER") ? ["OWNER"] : "Only an owner can say here that one yes is enough."; } catch { return WHO_IS_HERE; }
}

/** Why the own yes cannot count here, or null. `fenced` says whether commands run in the fence, now or after the change that comes with it. `terminal`: the person signs at the terminal of this computer. */
export function ownYesRefusal(rules: RulesInForce, kind: OwnYesKind, fenced: boolean, terminal = false): string | null {
  const { approvals, organisation, workspace } = rules, { actionClass, does, what } = about(kind), call = callOf(kind);
  if (approvals === null || ruleOf(approvals, kind) === undefined) return "AMC could not check the rules about who has to say yes. Look at them in House rules first.";
  if (isProgram(kind)) {
    if (!ordinaryWorkspace(workspace)) return "This folder is for regulated work, so two people have to say yes.";
    if (organisation.state !== "none") return `Your organisation has rules here, so its number of people stays for ${what}.`;
    if (withNames(approvals, true, [kind]).approvalPolicy.actionClasses[actionClass]!.ownYesFor!.length > MOST_NAMES) return "Your own yes is enough for as many tool programs as AMC can keep. Ask two people again for one of them first.";
  }
  if (kind === "commands" && !fenced) return "Commands need a fence here, so that your own yes can be enough.";
  const roles = rolesHere(rules, terminal), then = approvalRuleForCall(withNames(approvals, true, [kind]), call);
  if (typeof roles === "string") return roles;
  if (!roles.some((role) => then.rolesAllowed.includes(role))) return `The rules here do not let you say yes when an agent wants to ${does}. Look at them in House rules.`;
  try { if (!alone(managedApprovalRule(organisation, then, call.toolName, actionClass))) return `Your organisation asks two people for ${what}.`; }
  catch { return "AMC could not check the rules of your organisation, so two people have to say yes."; }
  try {
    const planned = loadActiveCompiledPolicy(workspace)?.runtimePolicy.approvals[actionClass];
    if (planned !== undefined && !alone(planned)) return `A signed plan asks two people for ${what}. That stays until the plan itself asks for one.`;
  } catch { return "AMC could not check the signed plan, so two people have to say yes."; }
  return terminal ? namedOwnerRefusal(workspace, rules) : null;
}
/** Why the terminal makes no rule less strict here, or null: only the page asks for the name and the password of an owner. That counts for regulated work, a signed plan, an organisation's rules and more than one account. */
export function namedOwnerRefusal(workspace: string, rules: RulesInForce = rulesInForce(workspace)): string | null {
  const stop = "The terminal cannot make the rules of this folder less strict.";
  try {
    if (!ordinaryWorkspace(workspace) || rules.organisation.state !== "none" || loadActiveCompiledPolicy(workspace) != null) return stop;
    return typeof rolesHere(rules, true) === "string" ? stop : null;
  } catch { return stop; }
}

/** Whether this list has a tool of the kind that asks for the own yes. */
const inUse = ({ tools }: ToolsConfig, kind: keyof typeof KINDS): boolean => tools.allowedTools.some(({ name, context, nativeSandbox }) =>
  context?.kind !== "mcp" && toolsOf(kind).includes(name) && (kind !== "commands" || (nativeSandbox !== undefined && nativeSandbox.remote === undefined)));
/**
 * An own yes from before, when its tool comes back into the list. For commands it always ends: the owner signs it again,
 * with the password. For web pages it stays only while it could be signed today, on the page or at the terminal, and the owner reads that it does.
 */
export function ownYesReturns(rules: RulesInForce, before: ToolsConfig, after: ToolsConfig): { readonly ends: readonly OwnYesKind[]; readonly stays: readonly OwnYesKind[] } {
  const back = OWN_YES_KINDS.filter((kind) => ownYesOn(rules.approvals, kind) && !oneIsEnough(rules.approvals, kind) && !inUse(before, kind) && inUse(after, kind));
  const ends = back.filter((kind) => kind === "commands" || (ownYesRefusal(rules, kind, true) !== null && ownYesRefusal(rules, kind, true, true) !== null));
  return { ends, stays: back.filter((kind) => !ends.includes(kind)) };
}
export const staysWords = (kind: OwnYesKind): string => `Your own yes from before is enough to ${about(kind).does} in a chat.`;

/** For what AMC asks an owner if it should be two people again: a second one may say yes now, and nobody has answered since. */
export const asksForTwoAgain = (rules: RulesInForce): OwnYesKind[] => OWN_YES_KINDS.filter((kind) => {
  if (!ownYesOn(rules.approvals, kind) || oneIsEnough(rules.approvals, kind)) return false;
  const here = peopleWho(rules, approvalRuleForCall(rules.approvals!, callOf(kind))), { changed, kept } = KINDS[kind];
  if (here !== null && here < 2) return false;
  try { return newestSignedRows(rules.workspace, [changed, kept], 1)[0]?.meta_json.includes(kept) !== true; } catch { return true; }
});

export interface OwnYesPreview { readonly digest: string; readonly words: readonly string[]; readonly weaker: readonly string[] }
interface Asked { readonly rules: RulesInForce; readonly kinds: readonly OwnYesKind[]; readonly on: boolean; readonly fenced: boolean; readonly terminal?: boolean }

/** What changes when the own yes begins or ends to be enough. Throws when AMC would not sign it. */
export function previewOwnYes({ rules, kinds, on, fenced, terminal }: Asked): OwnYesPreview {
  const policy = rules.approvals;
  if (kinds.every((kind) => ownYesOn(policy, kind) === on)) throw new ListRefusal("NOTHING_TO_CHANGE", "There is nothing to change. The rules say this already.");
  for (const kind of on ? kinds : []) { const refusal = ownYesRefusal(rules, kind, fenced, terminal); if (refusal !== null) throw new ListRefusal("NOT_POSSIBLE", refusal); }
  const people = (kind: OwnYesKind): string => { const { requiredApprovals: needed } = ruleOf(policy, kind)!; return needed === 2 ? "two" : String(needed); };
  const words = kinds.map((kind) => on ? `Your own yes is enough to ${about(kind).does} in a chat. A question waits 15 minutes.${isProgram(kind) ? " AMC still asks before each call. Two people have to say yes again when its tools change and you allow the new ones, or when a second person joins." : ""}`
    : `To ${about(kind).does}, an agent needs a yes from ${people(kind)} different people again.`);
  const weaker = on ? kinds.map((kind) => `One yes is enough for ${about(kind).what}, and it may be yours. Until now ${people(kind)} people had to say yes.`) : [];
  return { digest: sha256Hex(canonicalize({ before: policy, then: withNames(policy!, on, kinds), words, weaker })), words, weaker };
}

export interface OwnYesChange { readonly workspace: string; readonly ownerId: string; readonly checkOwner: () => void }
/** What stays when an owner keeps the own yes. */
export const keptWords = (kind: OwnYesKind): string => `Your own yes stays enough to ${about(kind).does}.`;

/** Signs what `seen` said. `again` reads the rules once more, so nothing that changed in between is signed over. */
export async function signOwnYes({ workspace, ownerId, checkOwner }: OwnYesChange, seen: OwnYesPreview, again: () => Asked): Promise<string> {
  // From the first file to the signing event AMC cannot judge by these rules. A refusal there would only leave them so, and the writer sees by itself when somebody else changes them.
  let writing = false;
  const beforePublish = (): void => { if (!writing) checkOwner(); assertOwnerMode(workspace, "policy approval edit"); };
  const changed = new ListRefusal("RULES_CHANGED", "It changed while you were reading. Open it again."), path = approvalPolicyPath(workspace);
  beforePublish();
  if (previewOwnYes(again()).digest !== seen.digest) throw changed;
  if (orgPairBytes(captureOrgPairs([path]), path) === null) createFirstApprovalPolicySync(workspace); // no question was asked here yet
  const previous = captureOrgPairs([path]), bytes = orgPairBytes(previous, path), { rules, kinds, on } = again();
  if (bytes === null || rules.approvals === null || previewOwnYes(again()).digest !== seen.digest) throw changed;
  const document = YAML.parseDocument(bytes.toString("utf8")), then = withNames(rules.approvals, on, kinds);
  for (const kind of kinds) {
    const place = ["approvalPolicy", "actionClasses", about(kind).actionClass, "ownYesFor"], names = ruleOf(then, kind)!.ownYesFor;
    if (names === undefined) document.deleteIn(place); else document.setIn(place, names);
  }
  const next = Buffer.from(document.toString());
  if (canonicalize(approvalPolicySchema.parse(YAML.parse(next.toString("utf8")))) !== canonicalize(then)) throw changed;
  const prepared = await captureApprovalPolicyPublication(workspace, next, { previous, beforePublish }).prepare();
  prepared.assertCurrent();
  const write = (row: "started" | "changed"): string => kinds.map((kind, at) => appendOpsAuditEvent({ workspace, auditType: about(kind)[row], severity: "HIGH",
    payload: { ownerUserId: ownerId, on, words: [seen.words[at]!], weaker: on ? [seen.weaker[at]!] : [], previousDigest: sha256Hex(bytes), digest: sha256Hex(next) } }).eventId)[0]!;
  write("started");
  try {
    prepared.publish(() => { writing = true; });
    await prepared.appendSigned();
    const eventId = write("changed");
    houseChanged(workspace, "HOUSE_RULES_CHANGED");
    return eventId;
  } catch (error) { throw new ListRefusal("CHANGE_STOPPED", "The change stopped half-way. Open the page again to see which rules count now.", error); }
}

/** The owner read the question and keeps the own yes. */
export function keepOwnYes({ workspace, ownerId, checkOwner }: OwnYesChange, rules: RulesInForce, kind: OwnYesKind): string {
  checkOwner();
  assertOwnerMode(workspace, "policy approval edit");
  if (!asksForTwoAgain(rules).includes(kind)) throw new ListRefusal("NOTHING_TO_CHANGE", "There is nothing to change. The rules say this already.");
  const { eventId } = appendOpsAuditEvent({ workspace, auditType: about(kind).kept, severity: "HIGH", payload: { ownerUserId: ownerId, people: rules.people?.length ?? null } });
  houseChanged(workspace, "HOUSE_RULES_CHANGED");
  return eventId;
}
