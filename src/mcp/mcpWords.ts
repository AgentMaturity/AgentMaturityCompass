/**
 * "What changed since your yes" (docs/NATIVE_MCP.md). The signed settings hold one fingerprint for each tool and no words, so
 * the words that the person read are kept beside them, as `<name>.words`. That file is not signed: a tool in it only counts
 * when it fits its fingerprint in the settings that this folder signed. All of it is outside text, for reading only.
 */
import { z } from "zod";
import { unifiedDiff } from "../tools/builtin/lineDiff.js";
import { readFileBounded } from "../utils/boundedRead.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import type { LoadedNativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import { mcpToolSays, ownYes, shownServerText } from "./mcpAddReview.js";
import { mcpWordsPath, type ScopedMcpConfig } from "./mcpScopes.js";
import { compareNativeMcpCatalogPins, mcpCanonicalJson } from "./nativeMcpCatalogPin.js";
import type { NativeMcpCatalog, NativeMcpCatalogTool } from "./nativeMcpClient.js";
import { reviewedMcpCatalogPin } from "./nativeMcpReviewPin.js";

const record = z.record(z.string(), z.unknown()), MOST_BYTES = 4 * 1024 * 1024, LINES = 60;
const wordsSchema = z.object({ instructions: z.string().nullable(),
  tools: z.array(z.strictObject({ name: z.string(), description: z.string(), inputSchema: record, outputSchema: record.nullable(), annotations: record.nullable(), execution: record.nullable(),
    resourceOperation: z.enum(["list", "read"]).optional() })).max(258) });

/** Without them the yes stands all the same, so a full disk does not take it away. */
export function keepMcpWords(settings: string, { tools, instructions }: NativeMcpCatalog): void {
  try { writeFileAtomic(mcpWordsPath(settings), JSON.stringify({ instructions: instructions?.text ?? null, tools }), 0o600); } catch { /* the next look says that there are none */ }
}
function keptWords(settings: string): z.infer<typeof wordsSchema> {
  try { return wordsSchema.parse(JSON.parse(readFileBounded(mcpWordsPath(settings), MOST_BYTES).toString("utf8"))); } catch { return { tools: [], instructions: null }; }
}

/** About how many tokens the allowed tools take in a question when an AI has all of them: names, words and arguments, four letters for one. Undefined without the kept words. */
export function mcpToolTokens({ path, config: { server, grants = [], pin } }: Pick<ScopedMcpConfig, "path" | "config">): number | undefined {
  const { tools, instructions } = keptWords(path), prints = new Map(pin?.catalog.tools.map(({ name, sha256 }) => [name, sha256]));
  const sizes = grants.map(({ name }) => tools.find(tool => tool.name === name && sha256Hex(mcpCanonicalJson(tool)) === prints.get(name))).map(tool => tool
    && `mcp_${server.id}_${tool.name}${tool.description}${instructions ?? ""}${JSON.stringify(tool.inputSchema)}`.length);
  return sizes.length === 0 || sizes.includes(undefined) ? undefined : Math.ceil(sizes.reduce<number>((sum, size) => sum + size!, 0) / 4);
}

const line = (value: string) => shownServerText(value, 4_000), json = (value: unknown) => line(JSON.stringify(value));
const SAYS = { reads: "It says that it only reads.", changes: "It says that it changes things.", deletes: "It says that it can delete things." } as const;
const KINDS: Readonly<Record<string, string>> = { string: "text", number: "a number", integer: "a whole number", boolean: "yes or no" };
/** Everything that belongs to the fingerprint of a tool, one thing on each line, so that no change can hide. */
function toolLines(tool: Omit<NativeMcpCatalogTool, "name">): string[] {
  const { type: _type, properties, required, ...rest } = tool.inputSchema, says = mcpToolSays(tool), needed = Array.isArray(required) ? required : [];
  const asks = properties !== null && typeof properties === "object" ? Object.entries(properties as Record<string, unknown>) : [];
  return [...tool.description.split(/\r?\n/).map(line), ...says ? [SAYS[says]] : [],
    ...asks.map(([name, value]) => {
      const { description, type, ...more } = value !== null && typeof value === "object" ? value as Record<string, unknown> : { value }, kind = typeof type === "string" && Object.hasOwn(KINDS, type) ? KINDS[type] : undefined;
      const other = { ...kind ? {} : { type }, ...typeof description === "string" ? {} : { description }, ...more }, rest = JSON.stringify(other);
      return line(`It asks for ${name}${kind ? ` (${kind})` : ""}${needed.includes(name) ? "" : ", but does not need it"}${typeof description === "string" ? `: ${description}` : ""}${rest === "{}" ? "" : ` ${rest}`}`);
    }),
    ...Object.keys(rest).length > 0 ? [json(rest)] : [], ...[tool.annotations, tool.outputSchema, tool.execution].filter(part => part !== null).map(json)];
}

export interface McpBeforeAndNow { readonly before: readonly string[]; readonly now: readonly string[] }
export interface McpChanges {
  readonly removed: readonly string[];
  /** `words` is null when the kept words are gone or do not fit. */
  readonly changed: readonly { readonly name: string; readonly words: McpBeforeAndNow | null }[];
  /** What the program tells the AI about itself. Undefined when that is the same. */
  readonly instructions?: McpBeforeAndNow | null;
  readonly notes: readonly string[];
}
function beforeAndNow(before: readonly string[], now: readonly string[]): McpBeforeAndNow {
  const { text, truncated } = unifiedDiff("words", `${before.join("\n")}\n`, `${now.join("\n")}\n`, { context: 0, maxOutputLines: LINES }), rows = text.split("\n").slice(2);
  const those = (sign: string) => rows.flatMap(row => row.startsWith(sign) ? [row.slice(1)] : []), more = truncated ? ["There is more than AMC shows here."] : [];
  return rows.length === 0 ? { before: [], now: ["The change is at the end of a line that is too long to show."] } : { before: those("-"), now: [...those("+"), ...more] };
}

export const NO_KEPT_WORDS = "AMC did not keep the words of your first yes. It can only name the tools that changed.";
const OTHER_SETTINGS = "Something other than AMC changed the settings of this program after your yes. Read each tool as if it were new.";

/** What the program offers now, beside the yes. Null when nothing is different. */
export function mcpChanges(file: LoadedNativeMcpConfiguration, entry: Pick<ScopedMcpConfig, "here" | "signatureValid">, catalog: NativeMcpCatalog): McpChanges | null {
  const { pin } = file.config, signed = entry.signatureValid === true;
  if (pin === undefined) return null;
  // Settings that this folder did not sign can name any fingerprint, so they are nothing to compare words with.
  if (entry.here === "changed" && !signed) return { removed: [], changed: [], notes: [OTHER_SETTINGS] };
  const difference = compareNativeMcpCatalogPins(pin.catalog, reviewedMcpCatalogPin(catalog));
  if (difference === null) return null;
  const kept = signed ? keptWords(file.path) : { tools: [], instructions: null }, prints = new Map(pin.catalog.tools.map(({ name, sha256 }) => [name, sha256]));
  const old = new Map(kept.tools.filter(tool => sha256Hex(mcpCanonicalJson(tool)) === prints.get(tool.name)).map(tool => [tool.name, tool]));
  const changed = difference.changed.map(name => {
    const before = old.get(name), now = catalog.tools.find(tool => tool.name === name)!;
    return { name, words: before ? beforeAndNow(toolLines(before as NativeMcpCatalogTool), toolLines(now)) : null };
  });
  const said = pin.catalog.instructionsSha256 === null ? "" : kept.instructions !== null && sha256Hex(kept.instructions) === pin.catalog.instructionsSha256 ? kept.instructions : null;
  const lines = (text: string) => text === "" ? [] : text.split(/\r?\n/).map(line);
  const instructions = difference.instructionsChanged && catalog.instructions ? { instructions: said === null ? null : beforeAndNow(lines(said), lines(catalog.instructions.text)) } : {};
  const missing = changed.some(({ words }) => words === null) || instructions.instructions === null;
  return { removed: difference.removed, changed, ...instructions, notes: [...missing ? [NO_KEPT_WORDS] : [],
    ...difference.instructionsChanged && !catalog.instructions ? ["It tells your AI nothing about itself any more."] : [], ...difference.identityChanged ? ["It has another name or version than at your yes."] : [], ...difference.resourcesChanged ? ["It offers other texts to read than at your yes."] : []] };
}

/** The same for a new look at a saved program. Without an earlier yes of this person there is nothing to compare with. */
export const changesSinceYes = (scope: ScopedMcpConfig["scope"], again: { readonly file: LoadedNativeMcpConfiguration } & Pick<ScopedMcpConfig, "here" | "signatureValid"> | undefined, catalog: NativeMcpCatalog): McpChanges | null =>
  again && (again.here === "changed" || ownYes(scope, again)) ? mcpChanges(again.file, again, catalog) : null;

/** The same for a terminal. The new tools are named there already, with the choice of the tools. */
export function mcpChangeLines({ removed, changed, instructions, notes }: McpChanges): string[] {
  const pair = ({ before, now }: McpBeforeAndNow) => [...before.map(text => `    before: ${text}`), ...now.map(text => `    now:    ${text}`)];
  const rows = [...changed.flatMap(({ name, words }) => [`  ${shownServerText(name, 80)}`, ...words ? pair(words) : []]),
    ...instructions === undefined ? [] : ["  What it tells your AI", ...instructions ? pair(instructions) : []],
    ...removed.length > 0 ? [`  Gone: ${removed.map(name => shownServerText(name, 80)).join(", ")}`] : [], ...notes.map(note => `  ${note}`)];
  return rows.length === 0 ? [] : ["Changed since your yes:", ...rows];
}
