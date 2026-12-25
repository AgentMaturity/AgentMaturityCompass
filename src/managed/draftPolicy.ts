/**
 * A draft of an organisation's policy, for the page "Rules for an organisation" (src/console/assets/organisation/). It says
 * what the draft means and what it would change on this computer. It reads and answers: nothing here writes a file, signs, or
 * goes near the folder of the administrator, so a draft counts nowhere before somebody signed it and put it there as root.
 */
import { z } from "zod";
import { NATIVE_BUILTIN_CAPABILITIES, NATIVE_DELEGATION_CAPABILITIES } from "../agent/nativeToolCapabilities.js";
import { loadNativeCommandHooks } from "../extensions/nativeCommandHookConfig.js";
import { CHATGPT_API, OPENAI_ISSUER } from "../identity/chatgpt/authorization.js";
import { mayHoldKey } from "../importers/bringMcp.js";
import { connectedAis } from "../leaves/leaves.js";
import { EFFORT_WORDS } from "../llm/highestEffort.js";
import { ACTION_CLASSES } from "../governor/actionCatalog.js";
import { peopleWho, rulesInForce } from "../governor/yesOutcomes.js";
import { ON_DEVICE_ORIGIN } from "../llm/providers/onDevice.js";
import { STUDIO_KEY_PROVIDERS, STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
import { placeOf } from "../llm/workspaceAis.js";
import { nativeMcpToolName } from "../mcp/nativeMcpClient.js";
import { listScopedMcpConfigs, scopedMcpDirs, type ScopedMcpConfig } from "../mcp/mcpScopes.js";
import { approvalRuleForCall, OWN_YES_TOOLS } from "../rules/callRule.js";
import { SETTING_IDS, settingAt } from "../settings/register.js";
import { fits } from "../settings/settingsStore.js";
import { settingsView } from "../settings/settingsView.js";
import { inWords, SETTING_GROUPS, type Setting, type SettingValue } from "../settings/settingTypes.js";
import { NOT_A_SETTING, startValues, startValuesLeftOut, UNUSABLE_VALUE } from "../settings/startValues.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import type { ToolDefinition } from "../toolhub/toolsSchema.js";
import { parseTrustJson } from "../trust/trustList.js";
import { canonicalize } from "../utils/json.js";
import { companyName, mainAi } from "../you/aboutYouCompanies.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { managedApprovalRequirement, managedDirectModelRefusal, managedExtensionRefusal, managedFloorDenial, managedMcpServerRefusal, managedShellEgressHosts, managedToolKey } from "./managedFloor.js";
import { managedApprovalRule } from "./managedFloorMerge.js";
import { loadManagedState, ManagedRefusal, rootOwnedProgramRefusal, signablePolicy, type ManagedFloor, type ManagedPolicy, type ManagedState } from "./managedPolicy.js";
import { settingRows } from "./managedReport.js";
import { and, DOING, HONEST_NOTE, managedSentence, SIGNED, TOOL, toolWords } from "./managedWords.js";

/** Whoever sits at the page, and the folder that AMC works in. */
export interface DraftPlace { readonly workspace: string; readonly principal: string }
/** Why the page cannot use what it was given. The words are for the person. */
export class DraftRefusal extends Error {}

export const draftInput = z.strictObject({ policyId: z.string().max(64), sequence: z.number().int().positive().safe(), expiresAt: z.string().max(40).optional(), floor: z.record(z.string().max(64), z.unknown()) });
export const openInput = z.strictObject({ text: z.string().max(1_000_000) });
type Draft = Pick<ManagedPolicy, "policyId" | "sequence" | "expiresAt" | "floor">;

const savedServers = (workspace: string): readonly ScopedMcpConfig[] => listScopedMcpConfigs(workspace, scopedMcpDirs(workspace)).entries;
/** The tools of the signed list. A tool of a tool server has a made name there, and a rule names it as its server does. */
function signedTools(workspace: string, servers: readonly ScopedMcpConfig[]): readonly ToolDefinition[] {
  const { config, signatureValid } = loadVerifiedToolsConfigSnapshot(workspace);
  if (!signatureValid || !config) return [];
  const names = new Map(servers.flatMap(({ config: { server, grants } }) => (grants ?? []).map(({ name }) => [nativeMcpToolName(server.id, name), name])));
  return config.tools.allowedTools.map(tool => tool.context?.kind === "mcp" ? { ...tool, name: names.get(tool.name) ?? tool.name } : tool);
}

const LOCAL = [...STUDIO_LOCAL_PROVIDERS, "ondevice"];
/** The AIs that a person knows, each with every name under which AMC asks it. OpenAI has two ways, and a rule for one of them would stop the chats that take the other. */
const ASKED = [...STUDIO_KEY_PROVIDERS, "chatgpt", ...LOCAL], AIS = [...new Set(ASKED.map(mainAi))].map(main => ASKED.filter(id => mainAi(id) === main));
const nameOf = (id: string): string => id === "ondevice" ? "AMC's own small AI" : companyName(mainAi(id));

/** Where the questions to this AI go, from this workspace. For ChatGPT also where the sign-in is kept alive. */
function originsOf(workspace: string, id: string): readonly string[] {
  if (id === "chatgpt") return [new URL(CHATGPT_API).origin, OPENAI_ISSUER];
  if (id === "ondevice") return [ON_DEVICE_ORIGIN];
  try { const place = placeOf(workspace, id); return place === null ? [] : [new URL(place.baseUrl).origin]; } catch { return []; }
}

/** The same server as a line of `extensions.onlyMcpServers`. */
function serverEntry({ config: { server } }: ScopedMcpConfig): NonNullable<NonNullable<ManagedFloor["extensions"]>["onlyMcpServers"]>[number] {
  if ("url" in server) return { url: server.url };
  const env = Object.keys(server.envRefs ?? {});
  return { command: server.command, ...(server.args?.length ? { args: [...server.args] } : {}), ...(env.length > 0 ? { env } : {}) };
}

/** Everybody on a computer can read its rules, so the page offers no server that may carry a key, and names one that stands in a draft. */
const keyIn = (entry: ReturnType<typeof serverEntry>): boolean => mayHoldKey("url" in entry ? [entry.url] : [entry.command, ...entry.args ?? []]);

/** What the form begins with: the rules that count here, or none, and the names that a person can choose from. */
export function draftStart({ workspace }: DraftPlace) {
  const now = loadManagedState(), servers = savedServers(workspace), tools = [...[...NATIVE_BUILTIN_CAPABILITIES, ...NATIVE_DELEGATION_CAPABILITIES].map(({ name }) => name), ...signedTools(workspace, servers).map(managedToolKey)];
  const draft: Draft = now.state === "active" ? { ...pick(now.policy), sequence: now.policy.sequence + 1 } : { policyId: "", sequence: 1, floor: {} };
  return { draft, state: now.state,
    tools: [...new Set(tools)].map(name => ({ name, words: name in TOOL ? TOOL[name]! : "" })),
    kinds: Object.entries(DOING).map(([id, words]) => ({ id, words })),
    signs: [...Object.entries(SIGNED), ...Object.entries(DOING).map(([id, words]) => [`approval:class:${id}`, words] as const)].map(([id, words]) => ({ id, words })),
    levels: (["low", "medium", "high", "xhigh"] as const).map(id => ({ id, words: EFFORT_WORDS[id] })),
    ais: AIS.map(ids => ({ name: nameOf(ids[0]!), entries: ids.map(provider => ({ provider, origins: originsOf(workspace, provider) })).filter(({ origins }) => origins.length > 0) })).filter(({ entries }) => entries.length > 0),
    servers: servers.map(one => ({ name: one.id, entry: serverEntry(one) })).filter(({ entry }) => !keyIn(entry)), left: servers.filter(one => keyIn(serverEntry(one))).map(({ id }) => id),
    settings: SETTING_IDS.filter(id => !settingAt(id).once).map(id => { const { title, group, control }: Setting = settingAt(id); return { id, title, group: SETTING_GROUPS[group].title, control }; }) };
}
const pick = ({ policyId, sequence, expiresAt, floor }: ManagedPolicy): Draft => ({ policyId, sequence, ...(expiresAt === undefined ? {} : { expiresAt }), floor });

const NO_FILE = "This is no file with rules of an organisation. Choose policy.json or managed-policy.json.";
/** The words of a refusal without the names of the schema around them. */
function refusal(error: unknown): DraftRefusal {
  if (!(error instanceof ManagedRefusal)) throw error;
  const [, field, rest] = /^organisation policy: (\S+) (.*)$/s.exec(error.message) ?? [];
  if (field === undefined) return new DraftRefusal(error.message.startsWith("this AMC build") ? "The file is for a newer AMC. Update AMC first." : error.message);
  if (field === "(root)") return new DraftRefusal(NO_FILE);
  if (field === "policyId") return new DraftRefusal("Give the rules a name first: small letters, digits, dots, _ and -, at most 64.");
  const name = field.replace(/^floor\./, "").replace(/\.(\d+)/g, (_, index: string) => `, entry ${Number(index) + 1}`);
  const why = rest!.startsWith("Unrecognized") ? "this AMC does not know everything in it" : /^(?:Invalid|Too|Expected)/.test(rest!) ? "it is not written the way AMC needs it" : rest!;
  return new DraftRefusal(`AMC cannot use ${name}: ${why}. The guide shows how to write it.`);
}
function usable(draft: unknown, now: Date): ManagedPolicy {
  try { return signablePolicy({ ...draft as Draft, type: "amc.managed-policy", version: 1, issuedAt: now.toISOString() }); } catch (error) { throw refusal(error); }
}

/** A file that somebody opens on the page: a draft of before, or the signed file. Its signature does not matter here, because a draft counts for nothing. */
export function openedDraft(text: string): Draft {
  let file: { policy?: unknown } | null;
  try { file = parseTrustJson(Buffer.from(text, "utf8"), "file") as typeof file; } catch { throw new DraftRefusal(NO_FILE); }
  const signed = typeof file === "object" && file !== null && "policy" in file;
  let policy: ManagedPolicy;
  try { policy = signablePolicy(signed ? file!.policy : file); } catch (error) { throw refusal(error); }
  return { ...pick(policy), sequence: policy.sequence + (signed ? 1 : 0) };
}

/** What the draft says, and what it would change here. */
export async function checkedDraft(place: DraftPlace, draft: z.infer<typeof draftInput>, now = new Date()) {
  const policy = usable(draft, now);
  if (policy.expiresAt !== undefined && Date.parse(policy.expiresAt) <= now.getTime()) throw new DraftRefusal("The last day is over. Choose a later one, or none.");
  const counts = loadManagedState(), before = new Map(rowsOf(counts.state === "active" ? counts.policy.floor : {})), after = rowsOf(policy.floor);
  const keys = (policy.floor.extensions?.onlyMcpServers ?? []).flatMap((entry, index) => keyIn(entry) ? [index + 1] : []);
  return { policy, state: counts.state,
    warnings: keys.length === 0 ? [] : [`There may be a key in the address or the command of tool server ${and(keys.map(String))} in the draft. Everybody on a computer can read its rules. When it is a key, take the server out.`],
    rules: after.map(([setting, { value, honest }]) => ({ setting, words: sentence(setting, value), note: honest ? HONEST_NOTE : null,
      is: !before.has(setting) ? "new" as const : canonicalize(before.get(setting)!.value) === canonicalize(value) ? "same" as const : "changed" as const })),
    gone: [...before].filter(([setting]) => !after.some(([one]) => one === setting)).map(([setting, { value }]) => ({ setting, words: sentence(setting, value) })),
    changes: await changesHere(place, counts.state === "active" ? counts : { state: "none" }, { state: "active", policy, envelopeSha256: "", signerKeyIds: [], path: "" }) };
}
const rowsOf = (floor: ManagedFloor): [string, { value: unknown; honest: boolean }][] => settingRows(floor).filter(({ floor: value }) => value !== null).map(({ setting, floor: value, limit }) => [setting, { value, honest: limit !== undefined }]);
const sentence = (setting: string, value: unknown): string => setting === "message.text" ? `Everybody at the page reads: ${String(value)}` : managedSentence(setting, value);

type Active = Extract<ManagedState, { state: "active" }>;

/** Only what is different from now, and only what AMC can see on this computer. */
async function changesHere({ workspace, principal }: DraftPlace, now: ManagedState, next: Active): Promise<readonly string[]> {
  const both = <T>(ask: (state: ManagedState) => T | null | undefined): boolean => !ask(now) && Boolean(ask(next));
  const servers = savedServers(workspace), tools = signedTools(workspace, servers), ais = await connectedAis(workspace, principal);
  const off = tools.filter(tool => both(state => managedFloorDenial(state, { name: tool.name, definition: tool, declaredClass: tool.actionClass, requestedMode: "EXECUTE" })));
  const asks = tools.filter(tool => !off.includes(tool) && both(state => managedApprovalRequirement(state, tool.name, tool, tool.actionClass)));
  const sites = tools.find(({ name }) => name === "bash")?.nativeSandbox?.egress?.allowHosts ?? [], left = managedShellEgressHosts(next, sites);
  const closed = managedShellEgressHosts(now, sites).filter(site => !left.includes(site));
  const stopped = servers.filter(({ config: { server } }) => both(state => managedMcpServerRefusal(state, server)));
  const stops = (id: string): boolean => { const [url] = originsOf(workspace, id); return url !== undefined && both(state => managedDirectModelRefusal(state, { providerId: id, model: null, url, listing: true })); };
  const silent = (ais ?? []).filter(stops), own = LOCAL.filter(id => !silent.includes(id) && stops(id));
  // When only one way of an AI stops, its name alone would say too much.
  const names = (ids: readonly string[]): readonly string[] => [...new Set(ids.map(id => AIS.find(one => one.includes(id))?.every(stops) === false ? `${nameOf(id)} (${id})` : nameOf(id)))];
  return [
    now.state === "none" && "AMC no longer starts Codex or Claude Code as helpers, because their own tools stand outside the rules of an organisation.",
    off.length > 0 && `An AI here cannot do this any more: ${toolWords(off.map(managedToolKey))}.`,
    asks.length > 0 && `AMC asks a person before this, each time: ${toolWords(asks.map(managedToolKey))}.`,
    ...yesHere(workspace, now, next),
    closed.length > 0 && `Commands lose the way to ${and(closed)}.`,
    stopped.length > 0 && `${stopped.length === 1 ? "This tool server stops" : "These tool servers stop"}: ${and(stopped.map(({ id }) => id))}.`,
    stopped.length < servers.length && both(state => managedExtensionRefusal(state, "mcpSampling")) && "Tools from other programs (MCP) may no longer ask an AI themselves.",
    both(state => managedExtensionRefusal(state, "workspaceCommandHooks")) && loadNativeCommandHooks(workspace).status !== "absent" && "The hooks of this folder do not run any more.",
    ais === null ? "AMC could not read its keys now, so it cannot say which AIs would stop." : silent.length > 0 && `${names(silent).length === 1 ? "This AI stops" : "These AIs stop"}: ${and(names(silent))}.`,
    own.length > 0 && `${own.length === 1 ? "This AI on this computer stops too, if somebody uses it" : "These AIs on this computer stop too, if somebody uses them"}: ${and(names(own))}.`,
    ...settingsHere(principal, next), ...programsHere(next)
  ].filter((one): one is string => typeof one === "string");
}

/** What the people here have to do more for a yes. That too few of them are here would be found out only when work stands still. */
function yesHere(workspace: string, now: ManagedState, next: Active): readonly string[] {
  const { minApprovals = {}, requireDistinctUsersFor = [] } = next.policy.floor.approvalQuorum ?? {}, rules = rulesInForce(workspace), { approvals } = rules;
  if (approvals === null) return [];
  const rows = ACTION_CLASSES.filter(kind => kind in minApprovals || requireDistinctUsersFor.includes(kind)).flatMap(kind => {
    const tool = [...OWN_YES_TOOLS].find(([, one]) => one === kind)?.[0] ?? "", signed = approvalRuleForCall(approvals, { toolName: tool, actionClass: kind });
    const was = managedApprovalRule(now, signed, tool, kind), will = managedApprovalRule(next, signed, tool, kind), here = peopleWho(rules, will);
    return will.requiredApprovals === was.requiredApprovals && will.requireDistinctUsers === was.requireDistinctUsers ? []
      : [{ words: `${DOING[kind]} (${will.requiredApprovals === 1 ? "one yes" : `${will.requiredApprovals} yeses`}${will.requireDistinctUsers ? " from other people" : ""})`, kind, short: here !== null && here < (will.requireDistinctUsers ? will.requiredApprovals + 1 : 1) }];
  });
  const short = rows.filter(row => row.short).map(({ kind }) => DOING[kind]);
  return [...rows.length > 0 ? [`This needs more for a yes than now: ${and(rows.map(({ words }) => words))}.`] : [],
    ...short.length > 0 ? [`Too few people here may say yes to this when one of them started the agent: ${and(short)}. Invite more people first.`] : []];
}

/** For the person at the page. A value that this AMC would leave out is named, because nobody would notice it later. */
function settingsHere(principal: string, next: Active): readonly string[] {
  const { settings } = settingsView(browserPerson(principal)), fixed = next.policy.floor.person?.settings ?? {}, start = startValues(next);
  const counts = (id: string): boolean => settings.some(one => one.id === id && fits(one.control, fixed[id]));
  const shown = ({ control }: Pick<Setting, "control">, value: SettingValue | null): string => control.kind === "text" ? value ? "other words" : "nothing set" : inWords(control, value);
  const becomes = (values: Readonly<Record<string, SettingValue>>, ending: string, mine: (from: string) => boolean): string[] => settings.flatMap(one => {
    const value = values[one.id];
    return !fits(one.control, value) || !mine(one.from) || canonicalize(one.value) === canonicalize(value) ? [] : [`"${one.title}" goes from ${shown(one, one.value)} to ${shown(one, value)}${ending}.`];
  });
  const lost = Object.entries(fixed).flatMap(([id, value]) => { const one = settings.find(row => row.id === id); return one === undefined ? [`${id} (${NOT_A_SETTING})`] : fits(one.control, value) ? [] : [`${id} (${UNUSABLE_VALUE})`]; });
  return [...becomes(fixed, ", and you cannot change it", () => true), ...becomes(Object.fromEntries(Object.entries(start).filter(([id]) => !counts(id))), ". You can change it back", from => from === "default"),
    ...[...lost, ...startValuesLeftOut(next)].map(words => `This setting would not count: ${words}.`)];
}

/** A required program that AMC may not start refuses all the work it should check, so nobody should find that out later. */
const programsHere = ({ policy }: Active): readonly string[] => [...new Set(Object.values(policy.floor.requiredHooks ?? {}).flatMap(hooks => (hooks ?? []).map(({ command }) => command)))]
  .flatMap(command => { const why = rootOwnedProgramRefusal(command)?.replace("cannot be checked (ENOENT)", "is not there"); return why === undefined ? [] : [`A program that has to run cannot run here yet: ${why}. Until it can, AMC refuses all the work that it has to check.`]; });
