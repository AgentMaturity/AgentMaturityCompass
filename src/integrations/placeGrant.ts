import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import YAML from "yaml";
import { managedFloorDenial } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { mcpKindsHere } from "../mcp/mcpLook.js";
import { residencyRouteWords } from "../residency/admissionWords.js";
import { checkScopedEgress, EgressBlocked, isEgressRefusal } from "../residency/checkEgress.js";
import { fileToolRows } from "../setup/startingRules.js";
import { StepRefusal } from "../studio/localOwner.js";
import { hostAllowedForTool, loadVerifiedToolsConfigSnapshot, pathAllowedByPatterns, prepareToolsConfigPair, toolsConfigPath, ToolsConfigPublicationError } from "../toolhub/toolhubValidators.js";
import type { ToolDefinition } from "../toolhub/toolsSchema.js";
import { unifiedDiff } from "../tools/builtin/lineDiff.js";
import { originForEntry } from "../tools/builtin/nativeToolBreadth/originPolicy.js";
import { readFileBounded } from "../utils/boundedRead.js";
import { sha256Hex } from "../utils/hash.js";
import { isVaultLockedError } from "../vault/vaultLockedError.js";

/**
 * One folder or one address, added to the signed list of tools or taken out of it (docs/NATIVE_MCP.md). `planPlace` writes
 * nothing and says what would change; `signPlace` saves exactly that. Only the entries of the tools concerned are written
 * anew. Every other byte of .amc/tools.yaml stays, and the result is read back before it is signed.
 */
export type PlaceStep = { readonly give: "folder"; readonly place: string; readonly save: boolean } | { readonly give: "web"; readonly place: string }
  | { readonly take: "folder" | "web"; readonly place: string };

export interface PlacePlan {
  /** `already`: the list allows it as it is, so there is nothing to sign. */
  readonly state: "change" | "already";
  /** The fingerprint of the signed list that the person sees changed. */
  readonly digest: string;
  readonly before: string;
  readonly after: string;
  readonly diff: string;
  readonly tools: readonly string[];
  /** Tools that leave the list, because this was their last place. Without a place their entry would allow every place. */
  readonly gone: readonly string[];
  /** Another line of the list still covers a place that was taken out. */
  readonly still: boolean;
  /** The rules of this folder only try such a call out: it is checked and written down, and nothing is saved or sent. */
  readonly tried: boolean;
}

const NOTHING = "Nothing was changed.";
const refused = (): StepRefusal => new StepRefusal(400, "MCP_PLACE_REFUSED", "Agents may not have this place. Choose a folder inside this workspace, or one plain host name.");
const moved = (): StepRefusal => new StepRefusal(409, "MCP_RULES_CHANGED", "Somebody changed the rules while you were reading. Look at the change again.");
const byHand = (): StepRefusal => new StepRefusal(409, "MCP_LIST_BY_HAND", `AMC cannot change this list by itself. ${NOTHING} In a terminal, change .amc/tools.yaml and type amc tools sign.`);

const FOLDER_PART = /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u;
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** Names that lead to this computer or to its own network. */
const NEAR = /\.(?:localhost|local|localdomain|internal|intranet|lan|home|corp|private)$/;
const MAX_LIST_BYTES = 4 * 1024 * 1024;

function givenFolder(workspace: string, place: string): string {
  const parts = place.replace(/^\.\//, "").replace(/\/$/, "").split("/");
  if (parts.some(part => !FOLDER_PART.test(part) || part !== part.trim())) throw refused();
  const folder = parts.join("/"), found = statSync(join(workspace, folder), { throwIfNoEntry: false });
  if (found && !found.isDirectory()) throw refused();
  return folder;
}
function givenHost(workspace: string, place: string): string {
  const host = place.toLowerCase();
  if (!HOST.test(host) || NEAR.test(host)) throw refused();
  try { checkScopedEgress(workspace, "network-tool", `https://${host}/`); } catch (error) {
    if (error instanceof EgressBlocked) throw new StepRefusal(409, "MCP_PLACE_COMPANY", `${residencyRouteWords("network-tool", error.decision.reason, error.decision.detail ?? "", workspace)} ${NOTHING}`);
    if (isEgressRefusal(error)) throw new StepRefusal(409, "MCP_PLACE_STOPPED", `AMC is stopped and sends nothing now. ${NOTHING}`);
    throw error;
  }
  return host;
}

const isMcp = (tool: ToolDefinition): boolean => tool.context?.kind === "mcp";
/** A made-up file deep in the folder, asked through the check that every call of a file tool goes through. */
const covers = (workspace: string, tool: ToolDefinition, folder: string): boolean =>
  pathAllowedByPatterns(workspace, join(workspace, folder, randomUUID(), "file.txt"), tool.allow?.paths, tool.deny?.paths).ok;
const reaches = (tool: ToolDefinition, host: string): boolean => tool.name === "http.fetch" ? hostAllowedForTool(tool, host)
  : tool.allow?.hostAllowlist?.some(entry => originForEntry(entry) === `https://${host}`) === true;

/** What each tool concerned looks like afterwards. `null` takes its entry out. */
type Edits = Map<string, ToolDefinition | null>;

function withPlace(tool: ToolDefinition, key: "paths" | "hostAllowlist", place: string): ToolDefinition {
  return { ...tool, allow: { ...tool.allow, [key]: [...(tool.allow?.[key] ?? []), place] } };
}

function giveEdits(workspace: string, step: Extract<PlaceStep, { give: string }>, listed: readonly ToolDefinition[]): Edits {
  const find = (name: string) => listed.find(tool => tool.name === name), edits: Edits = new Map();
  if (step.give === "web") {
    const host = givenHost(workspace, step.place);
    // A chat opens pages with web_fetch. http.fetch belongs to outside agents, so only a list that has it already gets the address there too.
    const page = find("web_fetch") ?? { name: "web_fetch", actionClass: "NETWORK_EXTERNAL" } as ToolDefinition, other = find("http.fetch");
    for (const tool of other ? [page, other] : [page]) if (!reaches(tool, host)) edits.set(tool.name, withPlace(tool, "hostAllowlist", host));
    return edits;
  }
  const folder = givenFolder(workspace, step.place);
  for (const row of step.save ? fileToolRows() : fileToolRows().filter(({ name }) => name === "fs.read")) {
    const tool = find(row.name), next = tool ? withPlace(tool, "paths", `./${folder}/**`) : { ...row, allow: { ...row.allow, paths: [`./${folder}/**`] } };
    if (tool && covers(workspace, tool, folder)) continue;
    if (!covers(workspace, next, folder)) throw refused(); // a closed folder, or a link that leads out of this one
    edits.set(row.name, next);
  }
  return edits;
}

function takeEdits(step: Extract<PlaceStep, { take: string }>, listed: readonly ToolDefinition[], denied: boolean): Edits {
  const key = step.take === "folder" ? "paths" : "hostAllowlist", edits: Edits = new Map();
  for (const tool of listed) {
    const places = isMcp(tool) ? undefined : tool.allow?.[key];
    if (!places?.includes(step.place)) continue;
    const left = places.filter(place => place !== step.place);
    // Out of a list that does not refuse what it does not name, a tool would be free to use every place.
    if (left.length === 0 && !denied) throw byHand();
    edits.set(tool.name, left.length > 0 ? { ...tool, allow: { ...tool.allow, [key]: left } } : null);
  }
  if (edits.size === 0) throw moved();
  return edits;
}

/** The text with these entries changed. An entry keeps its own words and order, and everything around it keeps its bytes. */
function edited(text: string, edits: Edits, key: "paths" | "hostAllowlist"): string {
  const parsed = YAML.parseDocument(text), at = ["tools", "allowedTools"], rows = parsed.getIn(at);
  if (parsed.errors.length > 0 || !YAML.isSeq(rows) || rows.items.length === 0) throw byHand();
  const old = (parsed.toJS() as { tools: { allowedTools: ToolDefinition[] } }), names = old.tools.allowedTools.map(({ name }) => name);
  const cuts: { from: number; to: number; words: string }[] = [], add: ToolDefinition[] = [];
  let indent = "";
  rows.items.forEach((row, index) => {
    if (!YAML.isMap(row) || !row.range) throw byHand();
    const [from, to] = row.range, line = text.lastIndexOf("\n", from - 1) + 1, dash = text.slice(line, from), next = edits.get(names[index]!);
    if (!/^ *- $/.test(dash) || names.indexOf(names[index]!) !== index) { if (next !== undefined) throw byHand(); return; }
    indent = " ".repeat(dash.length);
    if (next === undefined) return;
    if (next === null) { cuts.push({ from: line, to, words: "" }); return; }
    row.setIn(["allow", key], parsed.createNode(next.allow![key]));
    cuts.push({ from, to, words: `${YAML.stringify(row, { lineWidth: 0 }).trimEnd().replace(/\n(?=[^\n])/g, `\n${indent}`)}\n` });
  });
  for (const [name, next] of edits) if (next !== null && !names.includes(name)) add.push(next);
  if (indent === "") throw byHand();
  if (add.length > 0) {
    const end = (rows.items.at(-1) as YAML.YAMLMap).range![1];
    cuts.push({ from: end, to: end, words: `${text[end - 1] === "\n" ? "" : "\n"}${add.map(tool => `${indent.slice(2)}- ${YAML.stringify(tool, { lineWidth: 0 }).trimEnd().replace(/\n/g, `\n${indent}`)}\n`).join("")}` });
  }
  const after = cuts.sort((a, b) => b.from - a.from || b.to - a.to).reduce((now, { from, to, words }) => now.slice(0, from) + words + now.slice(to), text);
  // What stands there now has to be the old list with these entries changed, and nothing else.
  const wanted = { ...old, tools: { ...old.tools, allowedTools: [...old.tools.allowedTools.flatMap(tool => { const next = edits.get(tool.name);
    return next === undefined ? [tool] : next === null ? [] : [{ ...tool, allow: { ...tool.allow, [key]: next.allow![key] } }]; }), ...add] } };
  let now: unknown;
  try { now = YAML.parse(after); } catch { throw byHand(); }
  if (!isDeepStrictEqual(now, JSON.parse(JSON.stringify(wanted)))) throw byHand();
  return after;
}

/** What this step would change. Writes nothing. */
export function planPlace(workspace: string, step: PlaceStep): PlacePlan {
  const { signatureValid, config, digestSha256: digest } = loadVerifiedToolsConfigSnapshot(workspace, undefined, { contained: true });
  if (!signatureValid || !config || !digest) {
    throw new StepRefusal(409, "MCP_NO_TOOL_LIST", `This folder has no signed list of tools that checks out. ${NOTHING} Set up this folder for agents first, or ask who changed the list.`);
  }
  const before = readFileBounded(toolsConfigPath(workspace), MAX_LIST_BYTES).toString("utf8");
  if (sha256Hex(before) !== digest) throw moved();
  const listed = config.tools.allowedTools, kind = "give" in step ? step.give : step.take, key = kind === "folder" ? "paths" : "hostAllowlist";
  const edits = "give" in step ? giveEdits(workspace, step, listed) : takeEdits(step, listed, config.tools.denyByDefault), managed = loadManagedState();
  if ("give" in step) {
    for (const [name, tool] of edits) {
      if (managedFloorDenial(managed, { name, definition: tool, declaredClass: tool!.actionClass, requestedMode: "EXECUTE" }) !== undefined) {
        throw new StepRefusal(409, "MCP_PLACE_COMPANY", `The rules of your company do not allow this. ${NOTHING}`);
      }
    }
  }
  const after = edits.size === 0 ? before : edited(before, edits, key);
  const left = "take" in step ? listed.filter(tool => !isMcp(tool)).map(tool => edits.has(tool.name) ? edits.get(tool.name)! : tool).filter(tool => tool?.allow?.[key]?.length) : [];
  const folder = step.place.replace(/^\.\//, "").replace(/\/?\*\*$/, "");
  const treated = kind === "web" ? "NETWORK_EXTERNAL" as const : "give" in step && step.give === "folder" && step.save ? "WRITE_LOW" as const : null;
  return { state: edits.size === 0 ? "already" : "change", digest, before, after, diff: unifiedDiff("tools.yaml", before, after, { context: 2 }).text.split("\n").slice(2).join("\n"),
    tools: [...edits.keys()], gone: [...edits].flatMap(([name, next]) => next === null ? [name] : []),
    still: left.some(tool => kind === "web" ? reaches(tool, step.place) : covers(workspace, tool, folder)),
    tried: "give" in step && treated !== null && mcpKindsHere(workspace, [treated])[0]!.then === "tried-out" };
}

/** Signs the change that a person read. `digest` names the list they saw, and `record` writes their name down first. */
export async function signPlace(workspace: string, step: PlaceStep, digest: string, record: (plan: PlacePlan) => Promise<void>, stillAllowed: () => void): Promise<PlacePlan> {
  const plan = planPlace(workspace, step);
  if (plan.digest !== digest) throw moved();
  if (plan.state === "already") return plan;
  const unchanged = () => { if (loadVerifiedToolsConfigSnapshot(workspace, undefined, { contained: true }).digestSha256 !== digest) throw moved(); };
  try {
    const signed = await prepareToolsConfigPair(workspace, Buffer.from(plan.after, "utf8"), { beforePublish: stillAllowed });
    await record(plan);
    unchanged();
    signed.publish();
  } catch (error) {
    if (error instanceof StepRefusal || isVaultLockedError(error)) throw error;
    if (error instanceof ToolsConfigPublicationError && error.publishedPaths.length > 0) {
      throw new StepRefusal(409, "MCP_LIST_HALF", "AMC could not finish, so agents may use no tool now. In a terminal, read .amc/tools.yaml, then type amc tools sign.");
    }
    throw new StepRefusal(409, "MCP_NOT_SIGNED", `AMC could not sign the new list of tools. ${NOTHING} Look at the change again.`);
  }
  return plan;
}
