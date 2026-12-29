/**
 * The switch with which an owner gives an existing workspace the rules under which a yes works, and takes them back. The
 * owner first sees what changes and then signs exactly that, by its digest. The bytes of the earlier rules are kept, and a
 * signed row names the rules before and after the switch before the first file changes, so a switch that stopped half-way
 * can be finished or taken back.
 */
import { join } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { listApprovalRequests } from "../approvals/approvalChainStore.js";
import { getApprovalInboxItem } from "../approvals/approvalInbox.js";
import { approvalRuleForAction } from "../approvals/approvalPolicyEngine.js";
import { listAgents } from "../fleet/registry.js";
import { ControlFileLockError, withControlFileLock, withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import { assertOwnerMode } from "../mode/mode.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { assertOrgPairsCurrent, captureOrgFiles, captureOrgPairs, orgPairBytes, type OrgPairsSnapshot } from "../org/preparedOrgPairs.js";
import { fileTools } from "../rules/keptNames.js";
import { secretsClosed, wholeFolder } from "../rules/ruleWords.js";
import { writeRuntimeFirewallPolicyForHandler } from "../runtime/firewallPolicyAsync.js";
import { readEventPayload } from "../session/eventPayload.js";
import { rulesCopyPath } from "../toolhub/listFits.js";
import { toolsConfigSchema, type ToolDefinition, type ToolsConfig } from "../toolhub/toolsSchema.js";
import { prepareToolsConfigPair, toolsConfigPath } from "../toolhub/toolhubValidators.js";
import type { ActionClass, EvidenceEvent } from "../types.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { isVaultLockedError } from "../vault/vaultLockedError.js";
import { ACTION_CLASSES } from "./actionCatalog.js";
import { actionPolicySchema, type ActionPolicy } from "./actionPolicySchema.js";
import { withWorkingYes } from "../setup/startingRules.js";
import { ACTION_POLICY_WRITER_LOCK, actionPolicyPath, prepareActionPolicyPair, verifiedActionPolicy } from "./actionPolicyStore.js";
import { readAgentRules } from "./agentRules.js";
import { readGovernorInputs } from "./governorCli.js";
import type { ControlNote } from "./controlNote.js";
import { newestSignedRow } from "./newestSignedRow.js";
import { kindOutcomes, organisationRefuses, ORGANISATION_REFUSES, rulesInForce, workingRulesMissing, type KindOutcome, type RulesInForce } from "./yesOutcomes.js";

/** What an owner chooses for one kind by itself, with the note that says why. Only a kind that AMC has a switch for. */
interface KindWish extends Pick<ControlNote, "why" | "reviewBy"> { readonly kind: "NETWORK_EXTERNAL"; readonly forReal: boolean }
export type RulesSet = "working" | "previous" | KindWish;
export class RulesConflict extends Error {
  constructor(readonly code: "RULES_CHANGED" | "NOTHING_TO_CHANGE" | "NO_SWITCH_HERE" | "NO_WAY_BACK" | "RULES_NOT_TRUSTED" | "SWITCH_STOPPED", message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "RulesConflict";
  }
}
const changed = (cause?: unknown): RulesConflict => new RulesConflict("RULES_CHANGED", "The rules changed while you read this. Look at the changes again.", cause);
const untrusted = (what = "the rules of this workspace"): RulesConflict => new RulesConflict("RULES_NOT_TRUSTED", `AMC could not check ${what}, so it changed nothing.`);
const noEarlierRules = (): RulesConflict => new RulesConflict("NO_WAY_BACK", "There are no earlier rules to go back to.");

/** One kind of action for which something changes: its sentence before and after, and its tools after the switch. */
interface KindChange { readonly actionClass: ActionClass; readonly now: string; readonly then: string; readonly tools: readonly string[] }
export interface RulesPreview {
  readonly signed: false; readonly set: RulesSet;
  /** What the owner sends back to sign exactly this. */
  readonly digest: string;
  readonly kinds: readonly KindChange[];
  /** Tools that the signed list offers after the switch and not before, and the other way round. */
  readonly added: readonly string[]; readonly removed: readonly string[];
  readonly openRequestsThatEnd: number;
  /** Every change in full sentences. */
  readonly words: readonly string[];
}
export interface RulesSigned { readonly signed: true; readonly set: RulesSet; readonly digest: string; readonly eventId: string; readonly words: readonly string[] }

const STARTED = "WORKSPACE_RULES_SWITCH_STARTED", FINISHED = "WORKSPACE_RULES_SWITCHED";
const TOOLS = "tools.yaml", POLICY = "action-policy.yaml", FILES = [TOOLS, POLICY] as const;
type RulesFile = typeof FILES[number];
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const versions = z.object({ previous: sha256, working: sha256 });
/** The signed row of a switch: the two versions of each file, and whether the switch made the firewall that opens the tools. */
const startedRow = z.object({ auditType: z.literal(STARTED), files: z.object({ [TOOLS]: versions, [POLICY]: versions }), firewallMade: z.boolean() });
type Versions = Pick<z.infer<typeof startedRow>, "files" | "firewallMade">;

function lastSwitch(workspace: string): Versions | null {
  let row: EvidenceEvent | null;
  try { row = newestSignedRow(workspace, STARTED); } catch (error) { throw isVaultLockedError(error) ? error : untrusted(); }
  if (row === null) return null;
  const payload = readEventPayload(workspace, row);
  if (payload.status !== "ok" || sha256Hex(payload.bytes) !== row.payload_sha256) throw untrusted();
  return startedRow.parse(JSON.parse(payload.bytes.toString("utf8")));
}

export const copyPath = rulesCopyPath;
/** The bytes of an earlier version, or a refusal when its copy is gone or changed. */
export function keptCopy(workspace: string, digest: string): Buffer {
  const path = copyPath(workspace, digest), kept = orgPairBytes(captureOrgFiles([path], workspace), path);
  if (kept === null || sha256Hex(kept) !== digest) throw untrusted("its copy of the earlier rules");
  return kept;
}

/** What each kind of action is, for a person. */
export const WHAT: Readonly<Record<ActionClass, string>> = { READ_ONLY: "Reading", WRITE_LOW: "Saving or changing a file", WRITE_HIGH: "Sending, deleting or running a command",
  DEPLOY: "Going live", SECURITY: "Changing security settings", FINANCIAL: "Moving money", NETWORK_EXTERNAL: "Reaching the network", DATA_EXPORT: "Taking data out",
  IDENTITY: "Changing who has access" };
export const dayWords = (day: string): string => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { dateStyle: "long", timeZone: "UTC" });
const inside = (what: string): string => what[0]!.toLowerCase() + what.slice(1);
const offered = (rules: RulesInForce): string[] => (rules.tools?.tools.allowedTools ?? []).map((tool) => tool.name);
const ruleOf = (rules: RulesInForce, actionClass: ActionClass) => rules.governor().policy.actions.find((rule) => rule.actionClass === actionClass);
/** Whether the rule itself changes. Its note has its own sentences. */
const ruleChanges = (now: RulesInForce, then: RulesInForce, actionClass: ActionClass): boolean => {
  const [was, next] = [now, then].map((rules) => { const { why: _why, reviewBy: _reviewBy, ...rule } = ruleOf(rules, actionClass) ?? {}; return canonicalize(rule); });
  return was !== next;
};

const agentsOf = (workspace: string): string[] => [...new Set(["default", ...listAgents(workspace).map(({ id }) => id)])];

/** The agents whose score lets them do something on their own under one set of rules, and which ask first under the other. */
function aboutTheirScore(set: RulesSet, now: RulesInForce, then: RulesInForce, kinds: readonly ActionClass[]): string[] {
  const free = set === "previous" ? then : now, asking = set === "previous" ? now : then;
  if (kinds.length === 0 || free.firewall !== "open") return [];
  return agentsOf(now.workspace).flatMap((id) => {
    const inputs = readGovernorInputs(now.workspace, id), stricter = readAgentRules(now.workspace, id);
    const runs = (rules: RulesInForce): ActionClass[] => kindOutcomes({ ...rules, agentId: id, own: stricter, governor: () => ({ ...inputs, policy: rules.governor().policy }) }, kinds)
      .filter((row) => row.outcome === "runs").map((row) => row.actionClass);
    const still = runs(asking), own = runs(free).filter((kind) => !still.includes(kind)).map((kind) => inside(WHAT[kind])).join("; ");
    return own === "" ? [] : [set === "previous" ? `${id} then does this on its own again, because of its score: ${own}.`
      : `${id} does this on its own today, because of its score: ${own}. From now on it asks first. Through ToolHub AMC then only simulates it, and for programs with AMC's hooks it refuses it.`];
  });
}

export const forReal = (rule: ActionPolicy["actions"][number] | undefined): boolean => rule?.executeOnApproval === true && rule.allowExecute && !rule.requireExecTicket;

/** The rule counts for the whole kind, so an owner who thinks of web pages reads what else it opens. */
function otherServices(now: RulesInForce, kind: ActionClass): string[] {
  const votes = approvalRuleForAction(now.approvals!, kind).requiredApprovals;
  if (votes === 0) return [];
  const people = votes === 1 ? "One person still has" : `${votes === 2 ? "Two" : votes} people still have`;
  return [`Tools of other services that reach the internet then run for real as well. ${people} to say yes to them.`];
}

function noteWords(kind: ActionClass, now: RulesInForce, then: RulesInForce): string[] {
  const was = ruleOf(now, kind), next = ruleOf(then, kind), of = WHAT[kind];
  return [...(was?.why === next?.why ? [] : [next?.why === undefined ? `${of}: the note that says why goes away.` : `${of}. Why: “${next.why}”`]),
    ...(was?.reviewBy === next?.reviewBy ? [] : [next?.reviewBy === undefined ? `${of}: the day to look again goes away.` : `${of}. Look again on ${dayWords(next.reviewBy)}.`])];
}

/** What an untouched list gets beside more tools. */
function stricterList(now: ToolsConfig | null, then: ToolsConfig | null, added: readonly string[]): string[] {
  const home = (list: ToolsConfig | null): string | undefined => list?.tools.allowedTools.find(({ name }) => name === "bash")?.nativeSandbox?.homeReading;
  return [...(then?.tools.contentGuard !== undefined && now?.tools.contentGuard === undefined ? ["AMC refuses to write what looks like a key into a file."] : []),
    ...(home(then) !== undefined && home(now) === undefined ? ["On a Mac, commands read this folder and your tools, and nothing else of your home folder."] : []),
    ...(added.includes("job_start") ? ["The AI may ask to start a command that goes on in the background, such as a server."] : [])];
}

const REACH: readonly (readonly [verb: string, kind: ActionClass, tools: readonly string[]])[] = [
  ["read", "READ_ONLY", ["fs.read"]], ["search", "READ_ONLY", ["grep"]], ["change", "WRITE_LOW", ["fs.write", "fs.edit", "apply_patch"]]];
const WHOLE = "";
/** Where these tools work. A line without places means the whole folder, and a text search keeps to the places of fs.read too. */
function placesOf({ firewall, tools }: RulesInForce, names: readonly string[]): readonly string[] {
  const lines = firewall === "open" ? tools?.tools.allowedTools ?? [] : [];
  const places = (line: ToolDefinition | undefined): readonly string[] => { const paths = line?.allow?.paths ?? []; return paths.length === 0 || wholeFolder(paths) ? [WHOLE] : paths; };
  const found = lines.filter(({ name }) => names.includes(name)).flatMap((line) => {
    const own = places(line);
    return line.name === "grep" && own[0] === WHOLE ? places(lines.find(({ name }) => name === "fs.read")) : own;
  });
  return found.includes(WHOLE) ? [WHOLE] : [...new Set(found)];
}

/** Whether no tool for files opens the ones that usually hold secrets. A text search without names of its own keeps to those of fs.read. */
function secretsKept(list: ToolsConfig): boolean {
  const files = fileTools(list), has = (tools: readonly ToolDefinition[], name: string): boolean => tools.some((tool) => tool.name === name);
  return files.every(secretsClosed) && (!has(list.tools.allowedTools, "grep") || has(files, "grep") || has(files, "fs.read"));
}

/** Where the AI reaches further than until now: from where to where, and whether AMC still asks. */
function widerReach(now: RulesInForce, then: RulesInForce, after: readonly KindOutcome[]): string[] {
  const named = (places: readonly string[]): string => places[0] === WHOLE ? "every file of this folder" : places.map((glob) => glob.replace(/\/\*\*$/, "/")).join(", ");
  const lines = new Map<string, readonly string[]>();
  for (const [verb, kind, tools] of REACH) {
    const was = placesOf(now, tools), next = placesOf(then, tools), row = after.find(({ actionClass }) => actionClass === kind)!;
    if (was[0] === WHOLE || next.every((place) => was.includes(place))) continue;
    // Work can be stopped, or a kind only tried out. The list opens the files all the same, so the owner reads it then too.
    const asks = row.afterYes !== "runs" || !tools.some((tool) => row.tools.includes(tool)) ? "" : row.outcome === "runs" ? " without a question" : row.peopleNeeded === 0 ? "" : " after a yes";
    const line = `${asks === "" ? "The list of tools then lets the AI" : "The AI may then"} % ${named(next)}${asks}${was.length > 0 ? `, not only ${named(was)}` : ""}.`;
    lines.set(line, [...lines.get(line) ?? [], verb]);
  }
  const words = [...lines].map(([line, verbs]) => line.replace("%", new Intl.ListFormat("en-GB").format(verbs)));
  return words.length === 0 || !secretsKept(then.tools!) ? words : [...words, "Files that usually hold secrets are closed."];
}

/** Everything that changes, for the owner to read before signing. `opened`: the firewall of an earlier switch stays. */
function describe(set: RulesSet, now: RulesInForce, then: RulesInForce, opened: boolean): Pick<RulesPreview, "kinds" | "added" | "removed" | "words"> {
  const before = kindOutcomes(now), after = kindOutcomes(then), old = offered(now), next = offered(then);
  const added = next.filter((name) => !old.includes(name)), removed = old.filter((name) => !next.includes(name));
  const kinds = after.flatMap(({ actionClass, sentence, tools }, index): KindChange[] => {
    const was = before[index]!;
    return ruleChanges(now, then, actionClass) || (tools.length > 0 && was.sentence !== sentence)
      ? [{ actionClass, now: was.sentence, then: sentence, tools }] : [];
  });
  const words = kinds.map((row) => `${WHAT[row.actionClass]}${row.tools.length > 0 ? ` (${row.tools.join(", ")})` : ""}. Until now: ${row.now} From now on: ${row.then}`);
  const sending = [ruleOf(now, "WRITE_HIGH"), ruleOf(then, "WRITE_HIGH")], two = approvalRuleForAction(now.approvals!, "WRITE_HIGH");
  if (sending[0]?.requireExecTicket !== sending[1]?.requireExecTicket) words.push(`${WHAT.WRITE_HIGH} ${set === "working" ? "no longer needs a ticket from an owner" : "needs a ticket from an owner again"}.`);
  if (set === "working" && sending[1]?.executeOnApproval !== true && (two.requiredApprovals < 2 || !two.requireDistinctUsers)) {
    words.push(`${WHAT.WRITE_HIGH} stays as it is, because the approval rules here do not ask two different people for it.`);
  }
  words.push(...aboutTheirScore(set, now, then, kinds.filter((row) => ruleChanges(now, then, row.actionClass)).map((row) => row.actionClass)));
  if (now.toolsDigest !== then.toolsDigest) {
    words.push(set === "previous" ? `The earlier list of tools comes back.${added.length > 0 ? ` Offered again: ${added.join(", ")}.` : ""}`
      : removed.length === 0 ? `AMC adds to the list of tools: ${added.join(", ")}. Nobody had changed the list.`
        : `AMC replaces the list of tools with its newest one, because nobody had changed the old one. No longer offered: ${removed.join(", ")}.${added.length > 0 ? ` New: ${added.join(", ")}.` : ""}`,
      ...(set === "working" ? widerReach(now, then, after) : []),
      ...(set === "working" && added.includes("skill.load") ? ["An AI may then start a skill by itself, among those that a person accepted."] : []),
      ...(set === "working" ? stricterList(now.tools, then.tools, added) : []),
      ...(set === "working" && added.includes("todo") ? ["New in the list: the to-do list of the AI, its plan and its questions. They change no file."] : []),
      ...(set === "working" && added.includes("amc_look") ? ["New in the list: an AI may look at what AMC knows about its agent, in numbers. It changes nothing there."] : []),
      "A chat that is open now may have to be started again, because the list of tools changes.");
  }
  if (set === "working" && now.toolsDigest === then.toolsDigest) words.push("The list of tools stays as it is. AMC keeps the limits on which files each tool can use.", ...widerReach(now, then, after));
  if (typeof set === "object" && set.forReal && !forReal(ruleOf(now, set.kind))) words.push(...otherServices(now, set.kind));
  words.push(...ACTION_CLASSES.flatMap((kind) => noteWords(kind, now, then)));
  if (set === "previous" && opened) words.push("Tools that only read go on working, and the list of tools stays. AMC cannot go back to a workspace where no tool works.");
  return { kinds, added, removed, words };
}

/** The two rule files as they stand, held so that a change in between is noticed. */
interface OnDisk {
  readonly held: OrgPairsSnapshot;
  readonly bytes: Readonly<Record<RulesFile, Buffer>>;
  /** As AMC applies them now, and as they are once every signature is in place. The two differ only after a switch that stopped between a file and its signature. */
  readonly now: RulesInForce; readonly sound: RulesInForce;
  readonly unsigned: ReadonlySet<RulesFile>;
  readonly last: Versions | null;
  /** The newest switch, while both files are still one of its two versions. */
  readonly known: Versions | null;
}
const PATHS = { [TOOLS]: toolsConfigPath, [POLICY]: actionPolicyPath };
const policyOf = (bytes: Buffer): ActionPolicy => actionPolicySchema.parse(YAML.parse(bytes.toString("utf8")));
const toolsOf = (bytes: Buffer): ToolsConfig => toolsConfigSchema.parse(YAML.parse(bytes.toString("utf8")));
/** The same workspace under these two files. */
const under = (rules: RulesInForce, files: Readonly<Record<RulesFile, Buffer>>): RulesInForce => {
  const policy = policyOf(files[POLICY]);
  return { ...rules, policyState: "signed", governor: () => ({ ...rules.governor(), signatureValid: true, policy }), tools: toolsOf(files[TOOLS]), toolsDigest: sha256Hex(files[TOOLS]) };
};

function onDisk(workspace: string): OnDisk {
  const held = captureOrgPairs(FILES.map((file) => PATHS[file](workspace)));
  // The switch changes the rules of the workspace, so the stricter rules of one agent stay out of its answer.
  const signed = verifiedActionPolicy(workspace), now: RulesInForce = { ...rulesInForce(workspace), own: { state: "none", digest: null } }, last = lastSwitch(workspace);
  const [tools, policy] = FILES.map((file) => orgPairBytes(held, PATHS[file](workspace)));
  if (!tools || !policy || now.approvals === null || now.firewall === "untrusted") throw untrusted();
  const bytes = { [TOOLS]: tools, [POLICY]: policy };
  const known = last !== null && FILES.every((file) => Object.values(last.files[file]).includes(sha256Hex(bytes[file]))) ? last : null;
  // Bytes without a good signature count only when the signed row of the newest switch names exactly them.
  const unsigned = new Set<RulesFile>([...(now.tools === null ? [TOOLS] as const : []), ...(signed === null ? [POLICY] as const : [])]);
  if (unsigned.size > 0 && known === null) throw untrusted();
  if ((now.tools !== null && sha256Hex(tools) !== now.toolsDigest) || (signed !== null && sha256Hex(policy) !== signed.digest)) throw changed();
  return { held, bytes, now, sound: under(now, bytes), unsigned, last, known };
}

interface Switch {
  readonly held: OrgPairsSnapshot;
  readonly bytes: Readonly<Record<RulesFile, Buffer>>; readonly next: Readonly<Record<RulesFile, Buffer>>;
  /** The files to write and sign. */
  readonly writes: ReadonlySet<RulesFile>;
  readonly makeFirewall: boolean;
  readonly versions: Versions;
  readonly digest: string;
  readonly seen: Pick<RulesPreview, "kinds" | "added" | "removed" | "words">;
}

/** The signed rules with the choice for one kind. Every other rule stays as it is, and so do the parts of this one that no choice names. */
function withWish(rules: RulesInForce, { kind, forReal: real, why, reviewBy }: KindWish): ActionPolicy {
  if (real && organisationRefuses(rules, kind)) throw new RulesConflict("NO_SWITCH_HERE", ORGANISATION_REFUSES);
  const { policy } = rules.governor(), was = ruleOf(rules, kind);
  if (was === undefined || was.sensitive) throw new RulesConflict("NO_SWITCH_HERE", "Change this in the signed file. AMC has no button for it.");
  const chosen = real ? withWorkingYes(policy, [kind]) : policy;
  return { ...chosen, actions: chosen.actions.map((rule) => {
    if (rule.actionClass !== kind) return rule;
    const { why: _why, reviewBy: _reviewBy, executeOnApproval, ...rest } = rule;
    // Closed again as AMC starts it. Without the yes, `allowExecute` alone would let a good score run it.
    const base = !real && forReal(was) ? { ...rest, allowExecute: false, requireExecTicket: true } : { ...rest, ...(executeOnApproval === undefined ? {} : { executeOnApproval }) };
    return { ...base, ...(why === undefined ? {} : { why }), ...(reviewBy === undefined ? {} : { reviewBy }) };
  }) };
}

function wishBytes(rules: RulesInForce, wish: KindWish, bytes: Buffer): Buffer {
  const policy = withWish(rules, wish);
  return canonicalize(policy) === canonicalize(rules.governor().policy) ? bytes : Buffer.from(YAML.stringify(policy));
}

/** What the switch would write. */
function plan(workspace: string, set: RulesSet): Switch {
  const { held, bytes, now, sound, unsigned, last, known } = onDisk(workspace);
  // The firewall that a switch made cannot be taken away again.
  const opened = known?.firewallMade === true && now.firewall === "open", missing = set === "working" ? workingRulesMissing(sound) : null;
  if (set === "working" && missing === null && unsigned.size === 0) throw new RulesConflict("NOTHING_TO_CHANGE", "There is nothing to switch on.");
  if (set === "previous" && last === null) throw noEarlierRules();
  if (set === "previous" && known === null) throw new RulesConflict("NO_WAY_BACK", "The rules were changed again after the switch, so AMC does not put the old ones back.");
  const next = typeof set === "object" ? { [TOOLS]: bytes[TOOLS], [POLICY]: wishBytes(sound, set, bytes[POLICY]) } : set === "working"
    ? { [TOOLS]: missing === null || missing.tools === sound.tools ? bytes[TOOLS] : Buffer.from(`${/^(?:#.*\n)*/.exec(bytes[TOOLS].toString("utf8"))![0]}${YAML.stringify(missing.tools)}`),
      [POLICY]: missing === null || missing.kinds.length === 0 ? bytes[POLICY] : Buffer.from(YAML.stringify(missing.policy)) }
    // With that firewall in place, the earlier list of tools would offer more than it ever did.
    : { [TOOLS]: opened ? bytes[TOOLS] : keptCopy(workspace, known!.files[TOOLS].previous), [POLICY]: keptCopy(workspace, known!.files[POLICY].previous) };
  const writes = new Set(FILES.filter((file) => unsigned.has(file) || !next[file].equals(bytes[file])));
  if (set === "previous" && writes.size === 0) throw noEarlierRules();
  if (writes.size === 0) throw new RulesConflict("NOTHING_TO_CHANGE", "This is how it is already.");
  const makeFirewall = missing?.firewall === true;
  const seen = describe(set, unsigned.size > 0 ? now : sound, { ...under(now, next), firewall: makeFirewall ? "open" : now.firewall }, opened);
  // A switch that goes on after one that stopped half-way still remembers the rules from before the first of them. A choice
  // for one kind goes back to the rules just before it, and not to those before an earlier switch.
  const before = typeof set === "object" && unsigned.size === 0 ? null : known;
  const version = (file: RulesFile) => set === "previous" ? known!.files[file] : { previous: before?.files[file].previous ?? sha256Hex(bytes[file]), working: sha256Hex(next[file]) };
  return { held, bytes, next, writes, makeFirewall, seen, versions: { files: { [TOOLS]: version(TOOLS), [POLICY]: version(POLICY) }, firewallMade: makeFirewall || opened },
    digest: sha256Hex(canonicalize({ set, makeFirewall, seen, files: FILES.map((file) => [file, writes.has(file), sha256Hex(bytes[file]), sha256Hex(next[file])]) })) };
}

/** The questions that wait for an answer or for their call. Each is bound to the exact rules it was asked under. */
export function questionsThatEnd(workspace: string, filesWritten: number): number {
  if (filesWritten === 0) return 0;
  return agentsOf(workspace).flatMap((agentId) => listApprovalRequests({ workspace, agentId })).filter((request) => {
    if (request.expiresTs <= Date.now() || (request.status !== "PENDING" && request.status !== "QUORUM_MET")) return false;
    const { status, contextIntegrity } = getApprovalInboxItem({ workspace, agentId: request.agentId, approvalRequestId: request.approvalRequestId });
    return contextIntegrity.valid && (status === "PENDING" || status === "QUORUM_MET");
  }).length;
}

export const endWords = (ends: number): string[] => ends === 0 ? [] : [ends === 1
  ? "One open question ends, because it was asked under the old rules. The agent has to ask again."
  : `${ends} open questions end, because they were asked under the old rules. The agents have to ask again.`];
/** The count is part of what the owner reviews. A different count needs a fresh yes too. */
function reviewed(workspace: string, set: RulesSet): Switch & { readonly ends: number } {
  const planned = plan(workspace, set), ends = questionsThatEnd(workspace, planned.writes.size);
  if (ends === 0) return { ...planned, ends };
  const seen = { ...planned.seen, words: [...planned.seen.words, ...endWords(ends)] };
  return { ...planned, seen, ends, digest: sha256Hex(canonicalize({ digest: planned.digest, ends })) };
}

/** Whether House rules can go back to the rules before its last switch. Any other change of a rule file ends that way. */
export function canGoBack(workspace: string): boolean {
  try { return plan(workspace, "previous").writes.size > 0; } catch { return false; }
}

/** Without `approve` it only says what would change, and writes nothing. `checkOwner` throws once the owner is no longer signed in. */
export async function switchRules(input: { readonly workspace: string; readonly ownerId: string; readonly checkOwner: () => void; readonly set: RulesSet; readonly approve?: string }): Promise<RulesPreview | RulesSigned> {
  const { workspace, ownerId, set, approve } = input;
  const allowed = (): void => { input.checkOwner(); assertOwnerMode(workspace, "policy action init"); };
  allowed();
  if (approve === undefined) {
    const planned = reviewed(workspace, set);
    return { signed: false, set, digest: planned.digest, ...planned.seen, openRequestsThatEnd: planned.ends };
  }
  return withControlFileLockAsync({ root: join(workspace, ".amc"), name: "working-rules", operation: async () => {
    const planned = asSeen(workspace, set, approve);
    const eventId = await publish(workspace, ownerId, set, planned, allowed);
    return { signed: true, set, digest: planned.digest, eventId, words: planned.seen.words };
  } });
}

/** The change that the owner read. It throws when anything is different now, and where AMC signs nothing. */
export function asSeen(workspace: string, set: RulesSet, approve: string): Switch {
  if (process.env.AMC_NO_SIGN === "1") throw new RulesConflict("RULES_NOT_TRUSTED", "AMC runs without signing here, so it changed nothing.");
  let planned: Switch;
  try { planned = reviewed(workspace, set); }
  catch (error) { throw error instanceof RulesConflict && error.code !== "RULES_NOT_TRUSTED" ? changed(error) : error; }
  if (planned.digest !== approve) throw changed();
  return planned;
}

/** Keeps the bytes, writes down what is about to happen, then changes the files. No state in between allows more than the old rules or the new ones. */
async function publish(workspace: string, ownerUserId: string, set: RulesSet, { held, bytes, next, writes, makeFirewall, versions, digest }: Switch, allowed: () => void): Promise<string> {
  const list = writes.has(TOOLS) ? await prepareToolsConfigPair(workspace, next[TOOLS], { beforePublish: allowed }) : null;
  const rules = writes.has(POLICY) ? await prepareActionPolicyPair(workspace, next[POLICY], { beforePublish: allowed }) : null;
  const writeList = (): void => { list?.publish(() => undefined); }, writeRules = (): void => { rules?.publishWithLockHeld(() => undefined); };
  let startedEventId = "";
  try {
    withControlFileLock({ root: join(workspace, ".amc"), name: ACTION_POLICY_WRITER_LOCK, timeoutMs: 500, operation: () => {
      try { assertOrgPairsCurrent(held); } catch (error) { throw changed(error); }
      for (const file of FILES) writeFileAtomic(copyPath(workspace, sha256Hex(bytes[file])), bytes[file], 0o600);
      startedEventId = appendOpsAuditEvent({ workspace, auditType: STARTED, severity: "HIGH", payload: { set, ownerUserId, approvedDigest: digest, ...versions } }).eventId;
      if (set === "working") { writeList(); writeRules(); } else { writeRules(); writeList(); }
    } });
    if (makeFirewall) await writeRuntimeFirewallPolicyForHandler({ workspace, mode: "warn" }, () => { allowed(); return true; });
    return appendOpsAuditEvent({ workspace, auditType: FINISHED, severity: "HIGH", payload: { set, ownerUserId, startedEventId, ...versions } }).eventId;
  } catch (error) {
    if (startedEventId === "") throw error instanceof ControlFileLockError ? changed(error) : error;
    throw new RulesConflict("SWITCH_STOPPED", "The switch stopped half-way. Look at the changes again, then finish it or go back.", error);
  }
}
