/**
 * A look at a tool program from the page, in the same steps as in the terminal (mcpReviewSteps.ts): what the person filled in
 * becomes settings, AMC reads the tools once, the person says yes. What belongs to a step stays here, in memory, under a
 * random word that is good for ten minutes, for one person, one folder and one use. So a page can never start or save
 * something else than what stood on the screen, and a second press does nothing.
 */
import { randomBytes } from "node:crypto";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { approvalRuleForAction } from "../approvals/approvalPolicyEngine.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { peopleWho, rulesInForce } from "../governor/yesOutcomes.js";
import { KEY_HERE, toolId, toolNamesTaken } from "../importers/bringMcp.js";
import { loadNativeMcpConfiguration, type LoadedNativeMcpConfiguration, type NativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import { StepRefusal } from "../studio/localOwner.js";
import { ordinaryWorkspace } from "../studio/regulatedWorkspace.js";
import { actionPolicyMode } from "../tools/guards/actionPolicyGuard.js";
import type { ActionClass } from "../types.js";
import { mcpEntriesIn, planned } from "./mcpAddLine.js";
import { changesSinceYes } from "./mcpWords.js";
import { earlierYes, hasHiddenCharacters, KIND_WORDS, lighterThanSaid, MCP_ADD_DEFAULT_CLASS, mcpToolSays, mcpToolWarnings, pagesBefore, pagesOf, pagesWarning, savedStart, shownServerText, withPages, type McpAddSelection, type McpKindHere, type McpToolSays } from "./mcpAddReview.js";
import { indirectLauncher, mcpFullPlaces } from "./mcpExecutablePin.js";
import { mcpConfigForEveryFolder, prepareMcpYes, sameMcpReview, standingMcpYes, type McpReviewTarget, type McpToolsRead, type McpYes } from "./mcpReviewSteps.js";
import { findScopedMcp, McpScopeError, scopedMcpDirs, type McpScope, type ScopedMcpConfig } from "./mcpScopes.js";
import { nativeMcpToolName, type NativeMcpCatalogTool } from "./nativeMcpClient.js";

const MINUTES = 10, MOST = 20;
export interface McpLook {
  readonly target: McpReviewTarget;
  /** The names of its keys, with where each is kept. */
  readonly keys: readonly { readonly name: string; readonly ref: string }[];
  /** A program that is saved already, with the file as it was. */
  readonly again?: { readonly name: string; readonly file: LoadedNativeMcpConfiguration; readonly allowed: boolean } & Pick<ScopedMcpConfig, "here" | "signatureValid">;
  readonly read?: McpToolsRead;
  /** The sign-in service that wants to know AMC's name. Only a tick for exactly this one counts. */
  readonly nameTo?: string;
  /** The owner gave the password for this look, and the service wants a sign-in first. */
  readonly confirmed?: boolean;
}
interface Kept extends McpLook { readonly userId: string; readonly until: number }
const looks = new Map<string, Kept>();

const GONE = () => new StepRefusal(409, "MCP_LOOK_ENDED", "This look has ended, because it was used already or ten minutes passed. Nothing was saved. Start again.");
export function keepLook(userId: string, look: McpLook, now = Date.now()): string {
  for (const [word, { until }] of looks) if (until <= now) looks.delete(word);
  if (looks.size >= MOST) looks.delete(looks.keys().next().value!);
  const word = randomBytes(24).toString("base64url");
  looks.set(word, { ...look, userId, until: now + MINUTES * 60_000 });
  return word;
}
/** The look behind a word, for the person and the folder that it was made for. It can still be used after this. */
export function seeLook(word: string, userId: string, workspace: string, now = Date.now()): McpLook {
  const look = looks.get(word);
  if (!look || look.until <= now || look.userId !== userId || look.target.workspace !== workspace) throw GONE();
  return look;
}
/** The same, and the word is used up. */
export function takeLook(word: string, userId: string, workspace: string): McpLook {
  const look = seeLook(word, userId, workspace);
  looks.delete(word);
  return look;
}

/* ---- from the form to settings ---- */

export type McpFilledIn = { readonly name: string; readonly scope: McpScope; readonly keys: readonly string[] }
  & ({ readonly url: string } | { readonly command: string; readonly args: readonly string[]; readonly notAKey?: boolean | undefined });
const NOT_SAVED = "Nothing was saved.";
const KEY_INSIDE = "Something in it looks like a key. Take it out here and add the key by its name, so AMC can keep it apart.";
export const NAME_TAKEN = "There is a tool program with this name already. Choose another name, or open that one.";

/** The whole start as a person reads it: a sign that hides something or turns the direction stands there as its number. */
const seen = (text: string): string => shownServerText(text, 4_096);
const place = ({ server }: NativeMcpConfiguration) => server.transport === "streamable-http" ? { address: seen(server.url) } : { program: seen(server.command), args: (server.args ?? []).map(seen) };
const refsOf = ({ server }: NativeMcpConfiguration) => Object.entries((server.transport === "streamable-http" ? server.headerRefs : server.envRefs) ?? {}).map(([name, ref]) => ({ name, ref: String(ref) }));

/** What a person filled in for a new program. Refused before anything starts, with what to do. */
export function planNewMcp(workspace: string, filled: McpFilledIn): { readonly look: McpLook; readonly notes: readonly string[] } {
  const id = toolId(filled.name), dirs = scopedMcpDirs(workspace), names = Object.fromEntries(filled.keys.map(name => [name, ""]));
  if (id === null) throw new StepRefusal(409, "MCP_NAME", "AMC cannot make a name from this one. Use a few letters or digits.");
  if (toolNamesTaken(dirs).has(id)) throw new StepRefusal(409, "MCP_NAME_TAKEN", NAME_TAKEN);
  let plan = planned(id, "url" in filled ? { type: "http", url: filled.url, headers: names } : { command: filled.command, args: filled.args, env: names });
  // Only the check for keys can be answered by the person. The checks before it stay.
  const free = "command" in filled && filled.notAKey === true && plan.shown.why === KEY_HERE;
  if (free) plan = planned(id, { command: "node", env: names });
  const { copy, shown } = plan;
  if (copy?.kind !== "tool") {
    if (shown.why === KEY_HERE) throw new StepRefusal(409, "MCP_KEY_HERE", KEY_INSIDE);
    throw new StepRefusal(409, "MCP_NOT_USABLE", `${shown.why ?? "AMC cannot read it."} ${NOT_SAVED}`);
  }
  if (shown.leftOut[0]) throw new StepRefusal(409, "MCP_KEY_NAME", `${shown.leftOut[0].what}: ${shown.leftOut[0].why}`);
  const { server } = copy.config, typed: NativeMcpConfiguration = free && server.transport !== "streamable-http"
    ? { schemaVersion: 1, server: { ...server, command: filled.command, args: filled.args } } : copy.config;
  if ("command" in filled && !mcpFullPlaces({ command: filled.command, args: filled.args, cwd: workspace, env: getDefaultEnvironment() }).found) {
    throw new StepRefusal(409, "MCP_NO_PROGRAM", `AMC found no program with the name ${shownServerText(filled.command, 80)} on this computer. Install it, or write its full place.`);
  }
  const config = filled.scope === "user" ? mcpConfigForEveryFolder(typed, workspace) : typed;
  return { look: { target: { workspace, dirs, scope: filled.scope, config }, keys: refsOf(config) }, notes: [...id === filled.name ? [] : [`Its name in AMC is ${id}.`], ...shown.changed, ...shown.warnings] };
}

/** A program that is saved already: after a change, in a folder that has not allowed it yet, or to look at it once more. */
export function planSavedMcp(workspace: string, name: string): McpLook & { readonly sha256: string } {
  const dirs = scopedMcpDirs(workspace), entry = findScopedMcp(workspace, name, dirs), file = loadNativeMcpConfiguration(entry.path, entry.sha256, { noFollow: true });
  const again = { name, file, allowed: entry.here === "allowed", here: entry.here, signatureValid: entry.signatureValid }, { pin } = earlierYes(entry.scope, again), saved = savedStart(entry.scope, again);
  const config = entry.scope === "user" ? mcpConfigForEveryFolder(saved, workspace, pin?.launch) : saved;
  return { sha256: entry.sha256, target: { workspace, dirs, scope: entry.scope, config, allowUnpinned: pin?.launch?.kind === "acknowledged-unpinned" },
    keys: refsOf(config), again };
}

/** The programs in a pasted text, as the form takes them. A value that stands there for a key is left behind here. */
export function mcpFormsFrom(text: string): { readonly name: string; readonly url?: string; readonly command?: string; readonly args?: readonly string[]; readonly keys: readonly string[]; readonly why: string | null }[] {
  let entries: ReturnType<typeof mcpEntriesIn>;
  try { entries = mcpEntriesIn(text); } catch (error) { throw error instanceof McpScopeError ? new StepRefusal(409, "MCP_TEXT", error.message) : error; }
  return entries.slice(0, 50).map(([given, entry]) => {
    const name = shownServerText(given, 80), id = toolId(given), { copy, shown } = planned(id ?? "tool", entry), keys = shown.needsKey.map(key => key.name);
    if (copy?.kind !== "tool") return { name, keys, why: shown.why === KEY_HERE ? KEY_INSIDE : shown.why ?? "AMC cannot read it." };
    const { server } = copy.config, why = shown.leftOut.length === 0 ? null : shown.leftOut.map(({ what, why: reason }) => `${what} stays out. ${reason}`).join(" ");
    return { name: id ?? "", keys, why, ...(server.transport === "streamable-http" ? { url: server.url } : { command: server.command, args: server.args ?? [] }) };
  });
}

/** The store that `amc credentials set` writes and every start of a tool program reads. */
export const mcpKeyStore = (workspace: string): LocalCredentialsService => new LocalCredentialsService({ watch: false, projectDir: workspace, includeDotenv: false });
/** What stands on the page before the password: the whole start, and which keys are still missing. `ref`: which key of AMC's store a saved program gets. */
export async function planShown({ target, keys, again }: McpLook) {
  const { config } = target, store = keys.length === 0 ? undefined : mcpKeyStore(target.workspace);
  try {
    return { name: `${target.scope}:${config.server.id}`, id: config.server.id, scope: target.scope, saved: again !== undefined, runs: place(mcpConfigForEveryFolder(config, target.workspace)),
      // Known by its name alone. A program that shows it only at its start says so then.
      ...(config.server.transport !== "streamable-http" && !target.allowUnpinned && indirectLauncher(config.server.command, config.server.args ?? []) !== undefined ? { fetches: true } : {}),
      keys: keys.map(({ name, ref }) => ({ name: seen(name), saved: store!.describe(credentialRef(ref)).configured === true, ...(again ? { ref } : {}) })) };
  } finally { await store?.close(); }
}

/* ---- what the person reads, and the yes ---- */

const PAGE_KINDS = ["READ_ONLY", "WRITE_LOW", "WRITE_HIGH"] as const;
/** What a call of each kind meets in this folder, from the function that every call goes through, and how many people have to say yes. A folder where nothing was asked yet counts by the rules that the first question writes. */
export function mcpKindsHere(workspace: string, kinds: readonly ActionClass[]): McpKindHere[] {
  const modeOf = actionPolicyMode(workspace);
  let policy: ReturnType<typeof rulesInForce>["approvals"] = null;
  try { policy = rulesInForce(workspace).approvals; } catch { /* A number that is not signed is not shown. */ }
  return kinds.map(kind => {
    const runs = (approved: boolean) => modeOf({ name: "mcp", agentId: "default", actionClass: kind, requestedMode: "EXECUTE", approved }) === "EXECUTE";
    return { kind, then: runs(false) ? "runs" : runs(true) ? "asks" : "tried-out", people: policy ? approvalRuleForAction(policy, kind).requiredApprovals : 1 };
  });
}

/** Whether fewer people work here than the careful kind asks, under rules of their own. In regulated work and under an organisation's rules nothing begins lighter. */
export function tooFewHere(workspace: string): boolean {
  const rules = rulesInForce(workspace), rule = rules.approvals === null ? null : approvalRuleForAction(rules.approvals, MCP_ADD_DEFAULT_CLASS);
  const here = rule === null ? null : peopleWho(rules, rule);
  return here !== null && here < rule!.requiredApprovals && rules.organisation.state === "none" && ordinaryWorkspace(workspace);
}
/**
 * How AMC treats a tool until the person chooses something else: the careful kind, which wants two people in most folders. Where
 * fewer people may say yes, nobody could ever use such a tool, so it begins with the kind that asks one person before each call.
 * What the program says about itself never makes a kind lighter: a tool that can delete things begins with the careful one.
 */
export function startingKind(workspace: string): (tool: Pick<NativeMcpCatalogTool, "annotations">) => ActionClass {
  const [careful, small] = mcpKindsHere(workspace, [MCP_ADD_DEFAULT_CLASS, "WRITE_LOW"]);
  const begins = small!.people < careful!.people && small!.then === "asks" && tooFewHere(workspace) ? "WRITE_LOW" : MCP_ADD_DEFAULT_CLASS;
  return (tool) => lighterThanSaid(mcpToolSays(tool), begins) ? MCP_ADD_DEFAULT_CLASS : begins;
}

/** Saved for one person, and nothing changed: other tools would take away the yes of the other folders. */
const standingOf = ({ target, again, read }: McpLook) => target.scope === "user" && again && read && sameMcpReview(again.file, target.config, read) ? again.file : undefined;

export function toolsShown(look: McpLook) {
  const { catalog } = look.read!, { pin, grants = [] } = earlierYes(look.target.scope, look.again), before = new Set(pin?.catalog.tools.map(tool => tool.name));
  const changes = changesSinceYes(look.target.scope, look.again, catalog), changed = new Map(changes?.changed.map(({ name, words }) => [name, words ?? true]));
  // The names of the patterns help somebody who writes such checks, and nobody else.
  const plain = (found: string | null) => found?.replace(/ \[[^\]]*\]/g, "") ?? null, begins = startingKind(look.target.workspace);
  const tools = catalog.tools.filter(tool => tool.resourceOperation === undefined).map(tool => {
    const { words, args } = mcpToolWarnings(tool), grant = grants.find(one => one.name === tool.name);
    return { name: shownServerText(tool.name, 128), says: mcpToolSays(tool), words: shownServerText(tool.description, 600), warning: plain(words), argsWarning: plain(args),
      canAllow: !hasHiddenCharacters(tool.name), allowed: pin !== undefined && grant !== undefined, isNew: pin !== undefined && !before.has(tool.name), kind: grant?.actionClass ?? begins(tool), ...(changed.has(tool.name) ? { changed: changed.get(tool.name) } : {}) };
  });
  const chosen = new Set(tools.map(({ kind }) => kind)), all = mcpKindsHere(look.target.workspace, [...new Set<ActionClass>([...PAGE_KINDS, ...chosen])]), says = catalog.instructions?.text;
  // A kind that never calls the program helps nobody while another one asks. Where no kind calls it, a person can still try it out.
  const kinds = all.some(({ then }) => then !== "tried-out") ? all.filter(({ kind, then }) => then !== "tried-out" || chosen.has(kind)) : all;
  return { seen: catalog.digest, tools, kinds, ...(tooFewHere(look.target.workspace) ? { alone: true } : {}), fixed: standingOf(look) !== undefined, already: look.again?.allowed === true && standingOf(look) !== undefined,
    ...(pin !== undefined && !changes ? { sameTools: true } : {}), ...(changes ? { changes: { gone: changes.removed.map(name => shownServerText(name, 128)), notes: changes.notes } } : {}),
    ...(look.target.config.server.sampling === true ? { asksAi: true } : {}), ...(pagesOf(catalog) > 0 ? { pages: { count: pagesOf(catalog), names: catalog.resources.slice(0, 5).map(({ name }) => shownServerText(name, 80)), allowed: pagesBefore(look.target.scope, look.again), warning: plain(pagesWarning(catalog)) } } : {}), ...(says ? { instructions: { words: shownServerText(says, 600), warning: plain(mcpToolWarnings({ name: "", description: says, inputSchema: {} }).words), ...(changes?.instructions ? { changed: changes.instructions } : {}) } } : {}) };
}

export interface McpTick { readonly name: string; readonly kind: ActionClass; readonly sure?: boolean | undefined }
const lighterWords = (says: McpToolSays, kind: ActionClass): string => `This tool says that it ${says === "deletes" ? "can delete" : "changes"} things. I treat it as ${KIND_WORDS[kind]} all the same.`;

/** The yes to exactly these tools. Everything that is wrong with it is said before anything is written. */
/** `pages`: the tick for reading its pages. Left out, it stays as it was. */
export function yesFor(look: McpLook, seen: string, ticks: readonly McpTick[], pages?: boolean): McpYes {
  const { target, read, again } = look, standing = standingOf(look);
  if (!read) throw GONE();
  if (seen !== read.catalog.digest) throw new StepRefusal(409, "MCP_TOOLS_CHANGED", "The tools changed while you were reading. Look at them again.");
  if (standing) return standingMcpYes(standing);
  const reads = pagesOf(read.catalog) > 0 && (pages ?? pagesBefore(target.scope, again));
  if (ticks.length === 0 && !reads) throw new StepRefusal(409, "MCP_NO_TOOL", "Tick at least one tool, or leave without saving. Nothing was saved.");
  const granted: McpAddSelection["granted"][number][] = [];
  for (const { name, kind, sure } of ticks) {
    const tool = read.catalog.tools.find(one => one.resourceOperation === undefined && one.name === name), says = tool && mcpToolSays(tool);
    if (!tool || says === undefined || hasHiddenCharacters(name) || granted.some(one => one.name === name)) throw new StepRefusal(409, "MCP_TOOLS_CHANGED", "The tools changed while you were reading. Look at them again.");
    if (lighterThanSaid(says, kind) && sure !== true) throw new StepRefusal(409, "MCP_LIGHTER", `${lighterWords(says, kind)} Tick that beside ${shownServerText(name, 80)}, or choose Bigger changes. ${NOT_SAVED}`);
    granted.push({ name, amcName: nativeMcpToolName(target.config.server.id, name), actionClass: kind });
  }
  const selection = { granted, skipped: [] };
  return prepareMcpYes(target, read, reads ? withPages(selection, read.catalog) : selection, MCP_ADD_DEFAULT_CLASS, earlierYes(target.scope, again).pin?.allowUnchangedSubset === true);
}
