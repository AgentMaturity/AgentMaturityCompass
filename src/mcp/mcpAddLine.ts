/**
 * What a person typed or pasted, as the settings of a tool program. The short lines are the ones of other assistants
 * (`add notion https://…`, `add notes -- node server.mjs`), and a pasted text is the usual `{"mcpServers": {…}}` from the web page
 * of a service. Both go through the same check as "Bring your things" (importers/bringMcp.ts), so a key never gets into a file.
 */
import { readFileSync, statSync } from "node:fs";
import { isCredentialRefName } from "../credentials/credentialRef.js";
import { KEY_HERE, planTool, toolId } from "../importers/bringMcp.js";
import type { Planned } from "../importers/bringTypes.js";
import type { NativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import { McpScopeError } from "./mcpScopes.js";
import { READY_SERVERS, readyServer, READY_WORDS } from "./readyServers.js";

export interface McpTyped { transport?: string; url?: string; origin?: string; envRef?: string[]; headerRef?: string[]; header?: string[]; env?: string[];
  timeoutMs?: string; clientId?: string; notAKey?: boolean }
/** One tool program that can be looked at next, with what the person should know about its settings. */
export interface McpWanted { readonly id: string; readonly server: NativeMcpConfiguration["server"]; readonly notes: readonly string[] }
export interface McpPasted { readonly wanted: readonly McpWanted[]; readonly left: readonly { readonly name: string; readonly why: string }[] }

const refuse = (message: string): never => { throw new McpScopeError(message); };
const TEXT_BYTES = 256 * 1024;
const OLD_WAY = "AMC does not speak this older way (legacy SSE is not supported). Many services have a second address that ends in /mcp.";

/** The way a key takes instead. It names no part of what was typed. `whole`: the line after a text, which takes no more options. */
function keyApart(id: string, web: boolean, name?: string, whole = false): string {
  const typed = `${id.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_TOKEN`, ref = isCredentialRefName(typed) ? typed : `MCP_${typed}`;
  const save = `AMC keeps keys apart from the settings. Save it first: amc credentials set ${ref}. `;
  if (whole) return `${save}Then add it without --from: amc mcp add ${id} ${web ? `<its address without the key> --header-ref Authorization=${ref}` : `--env-ref NAME=${ref} -- <its start line without the key>`}`;
  return save + (web ? `Then add --header-ref ${name ?? "Authorization"}=${ref}. What you save is the whole header, so for most services it begins with the word Bearer.`
      : `Then add --env-ref ${name ?? "NAME"}=${ref}${name === undefined ? ", where NAME is what the program calls its key" : ""}.`);
}
/** What AMC would make of settings in the form of other assistants. A key that stands in them never comes out. */
export const planned = (id: string, entry: Readonly<Record<string, unknown>>): Planned =>
  planTool({ item: { id: "", kind: "tool", name: id, size: null }, root: "", rel: "", entry }, id, new Set());
const serverIn = ({ copy }: Planned): NativeMcpConfiguration["server"] | undefined => copy?.kind === "tool" ? copy.config.server : undefined;
const olderWay = (address: unknown): boolean => { try { return /\/sse\/?$/.test(new URL(String(address)).pathname); } catch { return false; } };

function refs(pairs: readonly string[] | undefined): Record<string, string> | undefined {
  return pairs && Object.fromEntries(pairs.map(pair => {
    const at = pair.indexOf("=");
    if (at <= 0) return refuse("--env-ref and --header-ref take NAME=credentialRef: the name that the program or the service wants, and the name of a saved key. Never write the key itself here. Save it first: amc credentials set <credentialRef>");
    return [pair.slice(0, at), pair.slice(at + 1)];
  }));
}

/** `amc mcp add notion`: a service that AMC knows the address of, when nothing else says what to add. */
function readyFromLine(id: string, typed: McpTyped): McpWanted | undefined {
  const ready = readyServer(id);
  if (!ready || typed.url !== undefined || typed.transport === "stdio" || typed.envRef !== undefined || typed.env !== undefined) return undefined;
  if (ready.keys.length > 0 && typed.headerRef === undefined && typed.header === undefined) return refuse(`${ready.wants} ${keyApart(id, true, ready.keys[0])}`);
  const { server, notes } = mcpFromLine(id, [ready.url], typed);
  return { id, server, notes: [`The address of ${ready.name}: ${ready.url}`, READY_WORDS, ...notes] };
}

/** `amc mcp add <id> …`: an address, a program after `--`, or the name of a ready service alone. */
export function mcpFromLine(id: string, command: readonly string[], typed: McpTyped): McpWanted {
  const ready = command.length === 0 ? readyFromLine(id, typed) : undefined;
  if (ready) return ready;
  const timeout = typed.timeoutMs === undefined ? {} : { timeoutMs: Number(typed.timeoutMs) };
  const short = /^https?:/i.test(command[0] ?? "") && typed.transport !== "stdio", http = typed.transport === "http" || typed.transport === "streamable-http";
  if (typed.transport !== undefined && !http && typed.transport !== "stdio") return refuse(`--transport must be stdio or http. ${typed.transport === "sse" ? OLD_WAY : ""}`.trim());
  if (typed.header !== undefined) return refuse(keyApart(id, true, /^[\w-]+(?=:)/.exec(typed.header[0]!)?.[0]));
  if (typed.env !== undefined) return refuse(keyApart(id, false, /^\w+(?==)/.exec(typed.env[0]!)?.[0]));
  if (http || short || (typed.url !== undefined && command.length === 0)) {
    const address = typed.url ?? (short ? command[0] : undefined);
    if (address === undefined) return refuse("streamable-http needs --url and --origin, or just its address: amc mcp add <name> https://…");
    if (command.length > (short && typed.url === undefined ? 1 : 0) || typed.envRef !== undefined) return refuse("streamable-http takes no command or --env-ref.");
    if (olderWay(address)) return refuse(OLD_WAY);
    const plan = planned(id, { type: "http", url: address }), server = serverIn(plan);
    if (server?.transport !== "streamable-http") return refuse(plan.shown.why === KEY_HERE ? keyApart(id, true) : plan.shown.why ?? "AMC cannot read its address.");
    if (typed.clientId !== undefined && typed.headerRef !== undefined) return refuse("A service takes a sign-in (--client-id) or a key (--header-ref), not both.");
    const headerRefs = refs(typed.headerRef);
    return { id, notes: plan.shown.changed, server: { ...server, ...(typed.origin === undefined ? {} : { origin: typed.origin }), ...(headerRefs ? { headerRefs } : {}),
      ...(typed.clientId === undefined ? {} : { auth: { kind: "oauth2" as const, clientId: typed.clientId } }), ...timeout } };
  }
  if (command.length === 0) return refuse("stdio needs the server command after --, for example: amc mcp add notes -- node server.mjs. A service on the web needs its address: amc mcp add wiki https://… "
    + `Without an address AMC knows: ${READY_SERVERS.map(one => one.id).join(", ")}.`);
  if (typed.url !== undefined || typed.origin !== undefined || typed.headerRef !== undefined || typed.clientId !== undefined) return refuse("stdio takes no --url, --origin or --header-ref.");
  const [program, ...args] = command, envRefs = refs(typed.envRef);
  if (typed.notAKey !== true && planned(id, { command: program, args }).shown.why === KEY_HERE) {
    return refuse(`There may be a key in this line. ${keyApart(id, false)} When it holds no key, add --not-a-key.`);
  }
  return { id, notes: [], server: { id, command: program!, ...(args.length > 0 ? { args } : {}), ...(envRefs ? { envRefs } : {}), ...timeout } };
}

type Fields = Readonly<Record<string, unknown>>;
const fieldsOf = (value: unknown): Fields | undefined => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Fields : undefined;

/** Each tool program in a text like `{"mcpServers": {…}}`, by its name there. */
export function mcpEntriesIn(text: string): [string, Fields][] {
  let all: Fields | undefined;
  // The parser's own message can hold a part of the text, and so a key.
  try { all = fieldsOf(JSON.parse(text)); } catch { return refuse("AMC cannot read this text. Copy it whole, from the first { to the last }."); }
  const list = fieldsOf(all?.mcpServers) ?? fieldsOf(all?.servers) ?? all ?? {};
  const entries = Object.entries(list).flatMap(([name, entry]): [string, Fields][] => { const fields = fieldsOf(entry); return fields?.command !== undefined || fields?.url !== undefined ? [[name, fields]] : []; });
  if (entries.length === 0) return refuse("There is no tool program in this text. AMC looks for \"mcpServers\" with a command or a url in it.");
  return entries;
}

/** `--from`: the text itself, or the name of a file that holds it. `id` renames the only one in it. */
export function mcpFromText(given: string, id: string | undefined, taken: ReadonlySet<string>): McpPasted {
  let text = given;
  if (!given.trimStart().startsWith("{")) {
    try {
      if (statSync(given).size > TEXT_BYTES) return refuse("This file is larger than AMC takes here.");
      text = readFileSync(given, "utf8");
    } catch (error) { if (error instanceof McpScopeError) throw error; return refuse("AMC found no text that begins with { and no file with this name."); }
  }
  const entries = mcpEntriesIn(text);
  if (id !== undefined && entries.length > 1) return refuse(`There are ${entries.length} tool programs in this text, so AMC takes their own names. Leave the name out.`);
  const wanted: McpWanted[] = [], left: { name: string; why: string }[] = [], names = new Set(taken);
  for (const [name, entry] of entries) {
    const own = id ?? toolId(name), plan = own === null || !names.has(own) ? planned(own ?? "", entry) : null;
    const server = plan === null ? undefined : serverIn(plan);
    if (own === null || server === undefined) {
      const why = own === null ? "AMC cannot make a name from this one." : plan === null ? "AMC already has a tool program with this name. Nothing is replaced."
        : plan.shown.why === KEY_HERE ? `There may be a key in its start command or address. ${keyApart(own, entry.url !== undefined, undefined, true)}` : plan.shown.why ?? "AMC cannot read it.";
      left.push({ name, why });
      continue;
    }
    names.add(own);
    const { changed, leftOut, warnings, needsKey } = plan!.shown;
    wanted.push({ id: own, server, notes: [...(own === name ? [] : [`Its name in AMC is ${own}.`]), ...changed, ...warnings, ...leftOut.map(({ what, why }) => `${what} stays out. ${why}`),
      ...needsKey.map(key => `It needs ${key.name}, and AMC did not take the value from the text. Save it: amc credentials set ${key.saveAs}`)] });
  }
  return { wanted, left };
}
