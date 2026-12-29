/**
 * The one way to change the signed list of tools. An owner first sees what changes and what gets less strict, and signs
 * nothing. Then the owner sends back the fingerprint of exactly that, with every point that gets less strict, and AMC
 * signs. The earlier list is kept, and two signed rows name the lists before and after.
 */
import { join } from "node:path";
import YAML from "yaml";
import { loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { configWeakenings } from "../domains/operatingProfiles/operatingProfileActivation.js";
import { onlyQuestionsDiffer } from "../toolhub/listFits.js";
import { canGoBack, copyPath, endWords, questionsThatEnd } from "../governor/workingRules.js";
import { kindOutcomes, rulesInForce } from "../governor/yesOutcomes.js";
import { ControlFileLockError, withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import { assertOwnerMode } from "../mode/mode.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { houseChanged } from "../org/houseEvents.js";
import { assertOrgPairsCurrent, captureOrgPairs, orgPairBytes, type OrgPairsSnapshot } from "../org/preparedOrgPairs.js";
import { workspaceTrustVerdict } from "../security/workspaceTrust.js";
import { NativeTaskDescriptors } from "../studio/nativeTaskDescriptors.js";
import { loadVerifiedToolsConfigSnapshot, prepareToolsConfigPair, toolsConfigPath, toolsSchemaIssue } from "../toolhub/toolhubValidators.js";
import { toolsConfigSchema, type ToolDefinition, type ToolsConfig } from "../toolhub/toolsSchema.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { OWN_YES_TOOLS } from "./callRule.js";
import type { LastWeek, WeekCounts } from "./lastWeek.js";
import { listNotTrusted, ListRefusal } from "./listRefusal.js";
import { LIST_CHANGED, LIST_STARTED, parseList } from "./listRows.js";
import { ownYesReturns, previewOwnYes, signOwnYes, staysWords, withoutOwnYes, type OwnYesKind } from "./ownYes.js";
import { changeWords, shortOutcome, weakerWords } from "./ruleWords.js";

export { ListRefusal };
const changed = (cause?: unknown): ListRefusal => new ListRefusal("RULES_CHANGED", "It changed while you were reading. Open it again.", cause);
export const PLAN_FIXES_LIST = "A signed plan fixes the list of tools here. So change .amc/tools.yaml yourself, sign it with amc tools sign, then make a new plan: amc catalog compile.";

/**
 * Makes the change in the opened file, so that remarks and order stay. It may answer with the list it meant, and AMC then
 * checks that the file says exactly that, or with the bytes of a whole earlier list.
 */
export type ListEdit = (document: YAML.Document.Parsed, now: ToolsConfig) => ToolsConfig | Buffer | void;
export interface ListPreview {
  readonly signed: false;
  /** What the owner sends back to sign exactly this. */
  readonly digest: string;
  readonly words: readonly string[];
  /** Every point that makes AMC less strict. The owner confirms each of them. */
  readonly weaker: readonly string[];
  /** What the change does to questions, chats and other places. The numbers may move while the owner reads. */
  readonly also: readonly string[];
  /** The owner types the password once more to sign this. */
  readonly password?: true;
  /** What the change would have done to the calls of the last seven days, when the owner asked for it. */
  readonly lastWeek?: LastWeek;
}
export interface ListSigned extends Omit<ListPreview, "signed"> { readonly signed: true; readonly eventId: string; readonly listDigest: string }
/** The file that a rule came from. The signed row holds its name and its fingerprint, never what it says. */
export interface RuleSource { readonly file: string; readonly sha256: string; readonly line?: number; readonly rules?: number }
export interface ListChangeInput {
  readonly workspace: string; readonly ownerId: string;
  /** Throws once the owner is no longer signed in. */
  readonly checkOwner: () => void;
  readonly edit: ListEdit;
  /** The digest of the preview. Without it AMC only says what would change. */
  readonly approve?: string;
  /** The points of `weaker` that the owner confirmed. */
  readonly confirmed?: readonly string[];
  /** The files that the rules came from. */
  readonly from?: readonly RuleSource[];
  /** What else the owner reads first, about the list now and then. */
  readonly tried?: (before: ToolsConfig, after: ToolsConfig) => string | null;
  /** Looks at the last seven days again, under the list now and then. */
  readonly lastWeek?: (lists: readonly [ToolsConfig, ToolsConfig], digest: string) => Promise<LastWeek>;
  /** What the owner read about the last seven days before signing. The signed row holds the numbers. */
  readonly weekOf?: (digest: string) => WeekCounts | undefined;
  /** What the words say about a call of a tool that comes on, when a second change follows and alters the answer. Undefined: the usual words. */
  readonly outcomeOf?: (tool: ToolDefinition) => string | undefined;
  /** The own yes that the owner signs right after this change, so the words do not say that an older one ends. */
  readonly signsNext?: readonly OwnYesKind[];
}

/** Whether a signed plan names the one list of tools that counts. A plan that AMC cannot read counts as one that does. */
export function planFixesList(workspace: string): boolean {
  try { return loadActiveCompiledPolicy(workspace)?.runtimePolicy.toolPipeline.toolsConfigSha256 !== undefined; } catch { return true; }
}

/** The version only says which AMC can read the file, and an example only tests a rule. Neither limits a call. */
const NO_LIMIT = /^tools: (?:version|allowedTools\[[^\]]+\]\.ruleExamples) /;
export const lessStrict = (before: ToolsConfig, after: ToolsConfig): string[] => configWeakenings.tools(before, after).filter((point) => !NO_LIMIT.test(point));
/** "From AGENTS.md, line 3, line 9." A name with other signs than plain ones is not repeated. */
function fromWords(from: readonly RuleSource[]): string[] {
  const files = new Map<string, string[]>();
  for (const { file, line, rules } of from) {
    const name = /^[A-Za-z0-9._/-]{1,120}$/.test(file) ? file : "a file with another name";
    files.set(name, [...(files.get(name) ?? []), ...(line === undefined ? [] : [`line ${line}`]), ...(rules === undefined ? [] : [rules === 1 ? "1 rule" : `${rules} rules`])]);
  }
  return [...files].map(([name, lines]) => `From ${[name, ...new Set(lines)].join(", ")}.`);
}
interface Planned { readonly held: OrgPairsSnapshot; readonly before: Buffer; readonly next: Buffer; readonly digest: string; readonly words: readonly string[]; readonly weaker: readonly string[]; readonly lists: readonly [ToolsConfig, ToolsConfig]; readonly ends: readonly OwnYesKind[] }

function edited(bytes: Buffer, now: ToolsConfig, edit: ListEdit): { readonly next: Buffer; readonly then: ToolsConfig } {
  const document = YAML.parseDocument(bytes.toString("utf8"));
  const meant = edit(document, now), next = Buffer.isBuffer(meant) ? meant : Buffer.from(document.toString({ lineWidth: 0 }));
  try {
    const then = parseList(next);
    // An alias in the file could change a second place with the first one.
    if (!Buffer.isBuffer(meant) && canonicalize(then) !== canonicalize(toolsConfigSchema.parse(meant ?? document.toJS()))) throw new Error("the file does not say what was meant");
    return { next, then };
  } catch (error) {
    const issue = toolsSchemaIssue(error);
    throw new ListRefusal("NOT_POSSIBLE", `AMC could not write this into the list of tools${issue === null ? "" : `: ${issue}`}. Nothing changed.`, error);
  }
}

function plan({ workspace, edit, outcomeOf, from = [], signsNext = [] }: ListChangeInput): Planned {
  const path = toolsConfigPath(workspace), held = captureOrgPairs([path]), before = orgPairBytes(held, path);
  const snapshot = loadVerifiedToolsConfigSnapshot(workspace), { config, digestSha256 } = snapshot;
  if (before === null || config === null || digestSha256 === null) throw new ListRefusal("RULES_NOT_TRUSTED", listNotTrusted(workspace, snapshot));
  if (sha256Hex(before) !== digestSha256) throw changed();
  if (planFixesList(workspace)) throw new ListRefusal("PLAN_FIXES_LIST", PLAN_FIXES_LIST);
  const { next, then } = edited(before, config, edit);
  if (canonicalize(then) === canonicalize(config)) throw new ListRefusal("NOTHING_TO_CHANGE", "There is nothing to change. The list says this already.");
  // The rules of the workspace. The stricter rules of one agent stay out of the answer.
  const now = { ...rulesInForce(workspace), own: { state: "none", digest: null } as const, tools: then, toolsDigest: sha256Hex(next) }, { ends, stays } = ownYesReturns(now, config, then);
  const rules = now.approvals === null || ends.length === 0 ? now : { ...now, approvals: withoutOwnYes(now.approvals, ends) };
  const kinds = new Map(kindOutcomes(rules).map((kind) => [kind.actionClass, kind]));
  const { words } = changeWords(config, then, (tool) => outcomeOf?.(tool) ?? (tool.context?.kind === "mcp" ? "" : shortOutcome(OWN_YES_TOOLS.has(tool.name) ? kindOutcomes(rules, [tool.actionClass], tool.name)[0]! : kinds.get(tool.actionClass)!)));
  const weaker = [...new Set([...lessStrict(config, then).map((point) => weakerWords(point, config, then)), ...stays.map(staysWords)])], told = ends.filter((kind) => !signsNext.includes(kind));
  const seen = { words: [...(words.length > 0 ? words : ["Only a note or an example changes."]), ...(told.length > 0 ? previewOwnYes(twoAgain(workspace, told)).words : []), ...fromWords(from)], weaker };
  return { held, before, next, ...seen, ends, lists: [config, then], digest: sha256Hex(canonicalize({ ...seen, ...(from.length > 0 ? { from } : {}), before: digestSha256, next: sha256Hex(next) })) };
}

const twoAgain = (workspace: string, kinds: readonly OwnYesKind[]) => ({ rules: rulesInForce(workspace), kinds, on: false, fenced: true });

/** The chat in which the person signs goes on by itself. Every other one offers this button (src/console/assets/chat/whole.js, `newRules`). */
const GO_ON = "does not go on by itself, open it and press “Go on under the new rules”. When AMC cannot copy a chat, you can still read it.";
/** What else happens: questions and chats that end, and places that have to hear of the new list. */
function alsoChanges(workspace: string, before: string, lists: Planned["lists"]): string[] {
  let chats: string[] = [];
  const goesOn = onlyQuestionsDiffer(...lists), waiting = questionsThatEnd(workspace, 1);
  if (!goesOn) try {
    const open = new NativeTaskDescriptors(workspace).list().filter((task) => task.tools === "workspace" && !task.closed && task.toolsDigest === before).length;
    chats = open === 0 ? [] : [`${open === 1 ? "1 open chat began under the old rules. If it" : `${open} open chats began under the old rules. If one`} ${GO_ON}`];
  } catch { chats = [`Open chats may stop here, because the list of tools changes. If one ${GO_ON}`]; }
  const trust = workspaceTrustVerdict(workspace);
  return [...(goesOn ? waiting === 0 ? [] : [`${waiting === 1 ? "One open question is" : `${waiting} open questions are`} looked at again under the new rules.`] : endWords(waiting)), ...chats, "Rules for one agent stay as they are when they are stricter.",
    ...(trust.state === "trusted" && trust.reason === "consented" ? ["Trust this folder again afterwards. In a terminal: amc trust workspace"] : []),
    ...(canGoBack(workspace) ? ["An owner can still go back to the rules before the working rules. After this change that way back is gone."] : [])];
}

/** Without `approve` it only says what would change, and writes nothing. */
export async function changeList(input: ListChangeInput): Promise<ListPreview | ListSigned> {
  const { workspace, approve } = input;
  const allowed = (): void => { input.checkOwner(); assertOwnerMode(workspace, "tools sign"); };
  allowed();
  if (approve === undefined) {
    const { before, digest, words, weaker, lists } = plan(input), week = await input.lastWeek?.(lists, digest);
    if (week !== undefined) allowed(); // that took a while
    const said = input.tried?.(...lists) ?? null;
    return { signed: false, digest, words, weaker, also: [...(said === null ? [] : [said]), ...alsoChanges(workspace, sha256Hex(before), lists)], ...(week === undefined ? {} : { lastWeek: week }) };
  }
  if (process.env.AMC_NO_SIGN === "1") throw new ListRefusal("RULES_NOT_TRUSTED", "AMC runs without signing here, so it changed nothing.");
  try {
    return await withControlFileLockAsync({ root: join(workspace, ".amc"), name: "working-rules", operation: async () => {
      const planned = asSeen(input, approve), { before, next, digest, words, weaker } = planned;
      const open = weaker.filter((point) => input.confirmed?.includes(point) !== true);
      if (open.length > 0) throw new ListRefusal("CONFIRM_WEAKER", `This makes AMC less strict. Confirm each point first: ${open.join(" ")}`);
      const also = alsoChanges(workspace, sha256Hex(before), planned.lists), again = () => twoAgain(workspace, planned.ends);
      // First the stricter half: a stop in between leaves the old list, and two people for its tools.
      if (planned.ends.length > 0) await signOwnYes(input, previewOwnYes(again()), again);
      let eventId: string;
      // Two people count by now, so AMC does not say that nothing changed.
      try { eventId = await publish(input, planned, allowed); } catch (error) { throw planned.ends.length > 0 ? stopped(error) : error; }
      return { signed: true, digest, words, weaker, also, eventId, listDigest: sha256Hex(next) };
    } });
  } catch (error) { throw error instanceof ControlFileLockError ? changed(error) : error; }
}

function asSeen(input: ListChangeInput, approve: string): Planned {
  let planned: Planned;
  try { planned = plan(input); }
  // Somebody was faster: what the owner asked for has nothing to change any more.
  catch (error) { throw error instanceof ListRefusal && error.code === "NOTHING_TO_CHANGE" ? changed(error) : error; }
  if (planned.digest !== approve) throw changed();
  return planned;
}

const stopped = (error: unknown): ListRefusal => new ListRefusal("CHANGE_STOPPED", "The change stopped half-way. Open the page again to see which rules count now.", error);

async function publish({ workspace, ownerId, from = [], weekOf }: ListChangeInput, { held, before, next, digest, words, weaker }: Planned, allowed: () => void): Promise<string> {
  const lastWeek = weekOf?.(digest), row = { ownerUserId: ownerId, approvedDigest: digest, previousDigest: sha256Hex(before), digest: sha256Hex(next), words, weaker, ...(from.length > 0 ? { from } : {}), ...(lastWeek === undefined ? {} : { lastWeek }) };
  let startedEventId = "";
  try {
    const list = await prepareToolsConfigPair(workspace, next, { beforePublish: allowed });
    try { assertOrgPairsCurrent(held); } catch (error) { throw changed(error); }
    writeFileAtomic(copyPath(workspace, row.previousDigest), before, 0o600);
    startedEventId = appendOpsAuditEvent({ workspace, auditType: LIST_STARTED, severity: "HIGH", payload: row }).eventId;
    list.publish();
    const { eventId } = appendOpsAuditEvent({ workspace, auditType: LIST_CHANGED, severity: "HIGH", payload: { ...row, startedEventId } });
    houseChanged(workspace, "HOUSE_RULES_CHANGED");
    return eventId;
  } catch (error) {
    throw startedEventId === "" ? error : stopped(error);
  }
}
