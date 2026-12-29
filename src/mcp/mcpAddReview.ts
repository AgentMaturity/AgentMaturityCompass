/**
 * `amc mcp add` in one confirmed step: discover the server's tools, show them to the person, and on a yes write the
 * reviewed config (catalog digest and grants), add the generated names to the signed tool allowlist (with tool_search,
 * which deferred MCP tools need), and sign a project file. Before this, adding a server took about seven steps, two of
 * them hand edits of signed files.
 *
 * Everything the server says (tool names, descriptions, instructions) is outside text: it is shown with every hidden or
 * control character written visibly, never treated as an instruction from the person, and never used to choose an
 * action class. The person's class applies to every tool; it is WRITE_HIGH unless they say otherwise, so each call is
 * put to the same approval and Action Policy as the native agent's own writes.
 */
import { describeUntrustedFindings, scanUntrustedText } from "../shield/injection/untrustedTextScan.js";
import YAML from "yaml";
import { isActionClass } from "../governor/actionCatalog.js";
import type { ActionClass } from "../types.js";
import type { NativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import { toolsConfigSchema, type ToolDefinition, type ToolsConfig } from "../toolhub/toolsSchema.js";
import { mcpSchemaText, nativeMcpToolName, type NativeMcpCatalog, type NativeMcpCatalogTool } from "./nativeMcpClient.js";

export const MCP_ADD_DEFAULT_CLASS: ActionClass = "WRITE_HIGH";

/**
 * Terminal controls (C0, DEL, C1), Unicode format characters (bidi overrides, zero-width), line and paragraph separators,
 * spaces other than U+0020 and characters drawn as nothing: the set nativeApprovalPreview.ts escapes.
 */
const HIDDEN = /[\x00-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}\p{Zs}\u034f\u115f\u1160\u17b4\u17b5\u3164\uffa0\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu;

/** Server text as one safe line: each hidden character as a visible `\uXXXX`, cut at `max` characters. */
export function shownServerText(value: string, max = 200): string {
  const escaped = value.replace(HIDDEN, (c) => (c === " " ? c : `\\u${c.codePointAt(0)!.toString(16).padStart(4, "0")}`));
  return escaped.length > max ? `${escaped.slice(0, max)}… (cut)` : escaped;
}

/** JSON for a terminal: valid JSON in which every hidden character inside a string is written as `\uXXXX` too. */
export function jsonForTerminal(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(HIDDEN, (c) => (c === " " || c === "\n" ? c
    : Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`).join("")));
}

/** A tool name with a hidden character cannot be read reliably by a person, so it is never granted. */
export const hasHiddenCharacters = (value: string): boolean => new RegExp(HIDDEN.source, "u").test(value.replace(/ /g, ""));

export interface McpAddSelection {
  /** `actionClass` only where a person gave this tool a kind of its own. */
  readonly granted: readonly { readonly name: string; readonly amcName: string; readonly actionClass?: ActionClass }[];
  readonly skipped: readonly { readonly name: string; readonly reason: string }[];
}

export type McpToolSays = "reads" | "changes" | "deletes" | null;
/** What a program says about one of its tools. It is shown to the person, and it never chooses a kind. */
export function mcpToolSays({ annotations }: Pick<NativeMcpCatalogTool, "annotations">): McpToolSays {
  if (annotations?.destructiveHint === true) return "deletes";
  return annotations?.readOnlyHint === true ? "reads" : annotations?.readOnlyHint === false ? "changes" : null;
}
const SAYS = { reads: "only reads", changes: "changes things", deletes: "can delete things" } as const;
/** Is this kind lighter than what the program says itself? */
export const lighterThanSaid = (says: McpToolSays, kind: ActionClass): boolean =>
  kind === "READ_ONLY" ? says === "deletes" || says === "changes" : kind === "WRITE_LOW" && says === "deletes";

/** How AMC names a kind to a person. The page has the same words. */
export const KIND_WORDS: Readonly<Record<ActionClass, string>> = { READ_ONLY: "reading", WRITE_LOW: "a small change", WRITE_HIGH: "a bigger change", DEPLOY: "a release", SECURITY: "a change to security",
  FINANCIAL: "moving money", NETWORK_EXTERNAL: "reaching the network", DATA_EXPORT: "taking data out", IDENTITY: "a change of who has access" };
export interface McpKindHere { readonly kind: ActionClass; readonly then: "runs" | "asks" | "tried-out"; readonly people: number }
/** What a call of this kind meets in this folder, for one line in a terminal. */
const meets = ({ then, people }: McpKindHere): string => then === "runs" ? "each call runs without a question"
  : then === "tried-out" ? "AMC checks each call and writes it down, and never calls the program"
    : people > 1 ? `before each call ${people === 2 ? "two" : people} people have to say yes` : "AMC asks you before each call";

/** `list_notes` or `list_notes:READ_ONLY`, as --tool takes it. A tool whose own name ends like that is meant as it stands. */
function namedTool(typed: string, catalog: NativeMcpCatalog): { readonly name: string; readonly actionClass?: ActionClass } {
  const at = typed.lastIndexOf(":"), kind = typed.slice(at + 1);
  return at <= 0 || !isActionClass(kind) || catalog.tools.some((tool) => tool.name === typed) ? { name: typed } : { name: typed.slice(0, at), actionClass: kind };
}

/** What AMC's scan found in the words of a tool and in the descriptions of its arguments. */
export function mcpToolWarnings(tool: Pick<NativeMcpCatalogTool, "name" | "description" | "inputSchema">): { readonly words: string | null; readonly args: string | null } {
  const found = (text: string) => { const list = text === "" ? [] : scanUntrustedText(text, "mcp-description"); return list.length === 0 ? null : describeUntrustedFindings(list); };
  return { words: found(`${tool.name}\n${tool.description}`), args: found(mcpSchemaText(tool.inputSchema)) };
}

/** Which tools get a grant: all, or the ones the person named with --tool; hidden-character names never. */
export function selectMcpTools(catalog: NativeMcpCatalog, only: readonly string[] | undefined, leftOut = "not chosen with --tool"): McpAddSelection {
  const granted: { name: string; amcName: string; actionClass?: ActionClass }[] = [], skipped: { name: string; reason: string }[] = [];
  const wanted = only && new Map(only.map((typed) => { const one = namedTool(typed, catalog); return [one.name, one] as const; }));
  const unknown = [...wanted?.keys() ?? []].filter((name) => !catalog.tools.some((tool) => tool.name === name));
  if (unknown.length > 0) throw new Error(`The server has no tool named ${unknown.map((name) => JSON.stringify(shownServerText(name, 64))).join(", ")}.`);
  for (const tool of catalog.tools) {
    if (tool.resourceOperation !== undefined) continue;
    if (wanted !== undefined && !wanted.has(tool.name)) { skipped.push({ name: tool.name, reason: leftOut }); continue; }
    if (hasHiddenCharacters(tool.name)) { skipped.push({ name: tool.name, reason: "its name has hidden or control characters" }); continue; }
    granted.push({ amcName: nativeMcpToolName(catalog.serverId, tool.name), ...(wanted?.get(tool.name) ?? { name: tool.name }) });
  }
  return { granted, skipped };
}

/** How many pages a program offers for reading (MCP resources). A place with a gap in its address counts as one. */
export const pagesOf = ({ resources, resourceTemplates }: NativeMcpCatalog): number => resources.length + resourceTemplates.length;
/** The same yes with the reading of its pages. AMC does the reading, so its kind is always the lightest one. */
export const withPages = (selection: McpAddSelection, { serverId }: NativeMcpCatalog): McpAddSelection => ({ ...selection, granted: [...selection.granted,
  ...["resources/list", "resources/read"].map((name) => ({ name, amcName: nativeMcpToolName(serverId, name), actionClass: "READ_ONLY" as const }))] });
/** Is the yes in this file the person's own? A file of the folder needs the folder's signature for that: anybody can write one. */
export const ownYes = (scope: "user" | "project", { signatureValid }: { readonly signatureValid: boolean | null }): boolean => scope === "user" || signatureValid === true;
interface SavedMcp { readonly file: { readonly config: NativeMcpConfiguration }; readonly signatureValid: boolean | null }
/** The person's own earlier yes in this file. A file that only stands in the folder answers nothing for them, so each question comes. */
export const earlierYes = (scope: "user" | "project", again: SavedMcp | undefined): Pick<NativeMcpConfiguration, "pin" | "grants"> =>
  again !== undefined && ownYes(scope, again) ? again.file.config : {};
/** The saved way to the program, for a new look. That AMC may tell a service its name stays only with an own yes. */
export function savedStart(scope: "user" | "project", again: SavedMcp): NativeMcpConfiguration {
  const { schemaVersion, server } = again.file.config;
  if (server.transport !== "streamable-http" || server.auth === undefined || ownYes(scope, again)) return { schemaVersion, server };
  const { allowDynamicRegistration: _asked, ...auth } = server.auth;
  return { schemaVersion, server: { ...server, auth } };
}
/** Did that yes let the AI read the pages? */
export const pagesBefore = (scope: "user" | "project", again: SavedMcp | undefined): boolean => earlierYes(scope, again).grants?.some(({ name }) => name === "resources/read") === true;
/** Is it one of the two tools with which an AI reads pages? */
const forPages = ({ name }: { readonly name: string }): boolean => name.startsWith("resources/");
export const toolsIn = ({ granted }: Pick<McpAddSelection, "granted">): number => granted.filter(tool => !forPages(tool)).length;

/** One kind for all tools is said once. With several, each tool keeps its own and shows it. */
export function kindsOf(selection: McpAddSelection, usual: ActionClass): { readonly selection: McpAddSelection; readonly actionClass: ActionClass } {
  const [one, ...others] = new Set(selection.granted.filter(tool => !forPages(tool)).map(tool => tool.actionClass ?? usual));
  if (one === undefined || others.length > 0) return { selection, actionClass: usual };
  return { actionClass: one, selection: { ...selection, granted: selection.granted.map(tool => forPages(tool) ? tool : { name: tool.name, amcName: tool.amcName }) } };
}
/** What AMC's scan found in the names and descriptions of these pages. An AI that lists them reads both. */
export function pagesWarning({ resources, resourceTemplates }: NativeMcpCatalog): string | null {
  const found = [...resources, ...resourceTemplates].flatMap(({ name, description = "" }) => scanUntrustedText(`${name}\n${description}`, "mcp-description"));
  return found.length === 0 ? null : describeUntrustedFindings(found);
}
export const readsPages = ({ granted }: Pick<McpAddSelection, "granted">): boolean => granted.some(({ name }) => name === "resources/read");

/** What the person reads before saying yes, with AMC's scan of each description (HP-20): this yes is the acceptance. `here` says what a call of a kind meets in this folder. */
export function mcpAddReviewLines(catalog: NativeMcpCatalog, selection: McpAddSelection, actionClass: ActionClass, here: readonly McpKindHere[] = []): string[] {
  const offered = catalog.tools.filter((tool) => tool.resourceOperation === undefined).length;
  const treated = (kind: ActionClass): string => { const found = here.find((one) => one.kind === kind); return `${KIND_WORDS[kind]}${found ? `: ${meets(found)}` : ""}`; };
  const lines = [`${catalog.serverId} offers ${offered} tool${offered === 1 ? "" : "s"}.`,
    "The names and descriptions below are the words of the program, not of AMC. AMC looks for known tricks only, so read them yourself too."];
  for (const tool of catalog.tools) {
    if (tool.resourceOperation !== undefined) continue;
    const grant = selection.granted.find((row) => row.name === tool.name);
    const skip = selection.skipped.find((row) => row.name === tool.name);
    lines.push(`  ${grant ? "+" : "-"} ${shownServerText(tool.name, 80)}${grant ? "" : `  not allowed: ${skip?.reason ?? "skipped"}`}`);
    if (tool.description) lines.push(`      "${shownServerText(tool.description)}"`);
    const says = mcpToolSays(tool), { words, args } = mcpToolWarnings(tool);
    if (says) lines.push(`      The program says: ${SAYS[says]}.`);
    if (grant?.actionClass) lines.push(`      AMC treats it as ${treated(grant.actionClass)}.`);
    if (args) lines.push(`      Warning: AMC's scan found ${args} in its argument descriptions. Saying yes allows it anyway.`);
    if (words) lines.push(`      Warning: AMC's scan found ${words}. Saying yes allows it anyway.`);
  }
  if (catalog.instructions?.text) {
    lines.push(`It also tells your AI: "${shownServerText(catalog.instructions.text)}"`,
      "  Your AI reads that as the words of the program, never as yours.");
    const found = scanUntrustedText(catalog.instructions.text, "mcp-description");
    if (found.length) lines.push(`  Warning: AMC's scan found ${describeUntrustedFindings(found)} in them.`);
  }
  if (pagesOf(catalog) > 0) {
    lines.push(`It also offers pages to read: ${pagesOf(catalog)}.`);
    for (const page of catalog.resources.slice(0, 20)) lines.push(`      ${shownServerText(page.uri, 200)}  "${shownServerText(page.name, 120)}"`);
    if (catalog.resources.length > 20) lines.push(`      and ${catalog.resources.length - 20} more`);
    for (const page of catalog.resourceTemplates.slice(0, 20)) lines.push(`      ${shownServerText(page.uriTemplate, 200)}  "${shownServerText(page.name, 120)}"`);
    const found = pagesWarning(catalog);
    if (found) lines.push(`      Warning: AMC's scan found ${found} in their names or descriptions.`);
  }
  const all = toolsIn(selection), own = selection.granted.filter(tool => !forPages(tool) && tool.actionClass).length;
  if (all > own) lines.push(`AMC treats ${own > 0 ? "each other tool" : all === 1 ? "this tool" : "each of these tools"} as ${treated(actionClass)}.`);
  return lines;
}

/** The scoped config with the reviewed digest and one grant per allowed tool. */
export function reviewedMcpConfig(config: NativeMcpConfiguration, catalog: NativeMcpCatalog, selection: McpAddSelection, actionClass: ActionClass): NativeMcpConfiguration {
  return { ...config, expectedCatalogDigest: catalog.digest, grants: selection.granted.map((tool) => ({ name: tool.name, actionClass: tool.actionClass ?? actionClass })) };
}

/**
 * The tool allowlist with this server's earlier entries replaced by the new grants, and tool_search (READ_ONLY) added when
 * missing: MCP tools are deferred, and the model loads them through tool_search. Returns the YAML to sign.
 */
export function allowlistWithMcpGrants(tools: ToolsConfig, config: NativeMcpConfiguration, selection: McpAddSelection, actionClass: ActionClass, configSha256?: string): string {
  const id = config.server.id;
  const names = new Set(selection.granted.map((tool) => tool.amcName));
  // The signed context names this server and transport (`mcp add` takes only a lowercase id, which the schema needs).
  const context = { kind: "mcp" as const, server: { id, name: id, transport: config.server.transport ?? "stdio",
    ...(configSha256 === undefined ? {} : { configSha256 }) } };
  const kept = tools.tools.allowedTools.filter((tool) => !names.has(tool.name)
    && !(tool.context?.kind === "mcp" && tool.context.server.id === id));
  // A review that was written by hand can hold tools of several kinds; each keeps its own.
  const added: ToolDefinition[] = selection.granted.map((tool) => ({ name: tool.amcName, actionClass: config.grants?.find((grant) => grant.name === tool.name)?.actionClass ?? actionClass, context }));
  const search: ToolDefinition[] = kept.some((tool) => tool.name === "tool_search") ? [] : [{ name: "tool_search", actionClass: "READ_ONLY" }];
  return YAML.stringify(toolsConfigSchema.parse({ tools: { ...tools.tools, allowedTools: [...kept, ...search, ...added] } }));
}
