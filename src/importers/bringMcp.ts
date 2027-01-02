import { readdirSync } from "node:fs";
import { isAbsolute } from "node:path";
import { isCredentialRefName } from "../credentials/credentialRef.js";
import { credentialField } from "../dataflow/detectors.js";
import { scopedMcpText, type McpScopeDirs } from "../mcp/mcpScopes.js";
import { nativeMcpHttpEndpoint, validateNativeMcpHeaderNames } from "../mcp/nativeMcpHttpTransport.js";
import type { NativeMcpConfiguration } from "../setup/nativeMcpConfig.js";
import { realSkillPath } from "../skills/skillTrustStore.js";
import { secretRegions } from "../shield/redaction/redactSecrets.js";
import { readContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { comesAlong, staysBehind, type BringSource, type Planned, type Stays } from "./bringTypes.js";

/**
 * The tool programs (MCP servers) that Claude Code knows, from the file that lists them, and what a copy of one would be.
 * The same file holds its account and can hold keys. So nothing but the lists leaves `claudeToolServers`, and no value of
 * `env` or `headers` leaves `planTool`: only their names do. Nothing here starts a program or calls an address.
 */
const SETTINGS_BYTES = 16 * 1024 * 1024;

interface ToolServers {
  /** The ones for every project, by their name there. */
  readonly servers: ReadonlyMap<string, unknown>;
  /** The ones of the open folder alone. */
  readonly here: ReadonlyMap<string, unknown>;
  /** How many belong to one other project only. */
  readonly ofProjects: number;
}

export type Fields = Readonly<Record<string, unknown>>;
export const fieldsOf = (value: unknown): Fields => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Fields : {};

/** Throws when the file is no readable JSON. What stood in it is never part of the error. */
export function claudeToolServers(root: string, rel: string, open?: string): ToolServers {
  let settings: Fields;
  try { settings = fieldsOf(JSON.parse(readContained(root, rel, SETTINGS_BYTES).toString("utf8"))); }
  catch { throw new Error("The list of tool programs could not be read."); }
  const listed = (holder: unknown): [string, unknown][] => Object.entries(fieldsOf(fieldsOf(holder).mcpServers));
  const projects = Object.entries(fieldsOf(settings.projects)), isOpen = ([folder]: [string, unknown]): boolean => open !== undefined && isAbsolute(folder) && realSkillPath(folder) === open;
  return { servers: new Map(listed(settings)), here: new Map(projects.filter(isOpen).flatMap(([, one]) => listed(one))),
    ofProjects: projects.filter(one => !isOpen(one)).flatMap(([, one]) => listed(one)).length };
}

/** The names that AMC's tool programs have already, in this workspace or for every one, in lower case. */
export function toolNamesTaken(dirs: McpScopeDirs): Set<string> {
  return new Set([dirs.user, dirs.project].flatMap(dir => { try { return readdirSync(dir); } catch { return []; } })
    .filter(name => name.endsWith(".json")).map(name => name.slice(0, -5).toLowerCase()));
}

/** AMC names a tool program with up to 32 small letters, digits, _ and -. Null when nothing is left of a name. */
export const toolId = (name: string): string | null =>
  name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 32).replace(/^[-_]+|[-_]+$/g, "") || null;

export const KEY_HERE = "There may be a key in its start command or address, so AMC leaves it there.";
/** A long run of letters and digits together, as tokens are, or a UUID. The fingerprint of a container image is none. */
const LONG_RUN = /(?<!sha256:|[A-Za-z0-9])(?=[A-Za-z]*\d)(?=\d*[A-Za-z])[A-Za-z0-9]{20,}|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i;
/** In an address ten signs are enough, when letters and digits take turns in them. */
const MIXED_RUN = /(?<![a-z0-9])(?=[a-z0-9]{10})(?:[a-z]+\d+[a-z]|\d+[a-z]+\d)/i;
/** Is there a sign-in in front of the computer in an address: a name with a password, or on the web a name alone, which often is the key itself? */
const signsIn = (word: string): boolean => [...word.matchAll(/(https?)?:\/\/([^\s@]{1,512})@/g)].some(([, web, who]) => who!.includes(":") || (web !== undefined && !who!.includes("/")));
/** What stands before the name of a file. Folders can have names like that too, so they do not count. */
const FOLDERS = /^(?:~|\.{1,2})?\/.*\//s;

/** Names of a key beside the ones on the shared list, as words with a dash between them. */
const KEY_NAME = /(?:^|[^a-z0-9])(?:(?:auth|master)?key|pat|sig(?:nature)?|sas|hmac|auth|bearer|(?:db)?pass(?:code)?|pw|pin|otp|jwt|dsn|creds?|mnemonic|session-?id|conn(?:ection)?-?str(?:ing)?|(?:access|unlock)-?code)$/;
function isKeyName(name: string): boolean {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replaceAll("_", "-").toLowerCase().replace(/\b-(?:value|header)$/, "");
  return !name.startsWith("--no-") && (/^-[kpt]$/.test(name) || credentialField(words) || KEY_NAME.test(words));
}
/** What can stand behind such a name and is no key: a switch, a way to connect, and behind a single letter a port or a package. */
const NO_KEY = /^(?:true|false|none|null|stdio|sse|https?|streamable-http|oauth2?)$/i, PORT_OR_PACKAGE = /^(?:[\d.]+(?:\/(?:tcp|udp))?|@[\w.-]+\/[\w.-]+)$/;
const SCHEME = /^(?:bearer|basic|token|digest)$/i, OPTION = /^(?:-[a-z]|--[a-z][a-z0-9_-]*)$/i, NUMBER = /^\d+$/;
/** The parts of a start command, however it is written: as words, in the text of a shell, as JSON, or in an address. */
const PARTS = /[=:]|[^\s"'`\\{}[\](),;&|<>?#=:]+/g;

/** Stands where something else fills in a value. No word of a start command holds this sign: they are looked through before. */
const GAP = "\u0000";
/** The text as the program gets it: a gap for `${NAME}` and `$NAME`, the value of `${NAME:-value}`, which stands there already, and `%3D` as "=". */
function filledIn(text: string): string {
  let now = text;
  // From the inside out. What lies deeper than this stays as it is written, and counts as a value.
  for (let deep = 0; deep < 8 && now.includes("${"); deep++) now = now.replace(/\$\{([^{}]*)\}/g, (_, inner: string) => /^[\w.]*$/.test(inner) ? GAP : inner.replace(/^[\w.]*:?\W?/, ""));
  return now.replace(/\$(?:[A-Z_][A-Z0-9_]*(?![A-Za-z0-9])|(?=\())/g, GAP).replace(/%([2-7][0-9a-f])/gi, (_, sign: string) => String.fromCharCode(Number.parseInt(sign, 16)));
}

/**
 * May there be a key in the words of a start command, or in an address? By its shape, or by the name before it: `--token x`,
 * `KEY=x`, `Authorization: x`, `"apiKey": "x"`, `-u name:x`. In doubt yes: then the tool program stays where it is.
 */
export function mayHoldKey(words: readonly string[]): boolean {
  // `-ume:x` is `-u me:x`.
  const filled = words.map(filledIn), parts = filled.join(" ").replace(/(?<![\w-])-u(?=\w+:)/g, "-u ").match(PARTS) ?? [];
  const isValue = (part: string | undefined): part is string => part !== undefined && part.replaceAll(GAP, "") !== "" && !NO_KEY.test(part);
  return secretRegions(filled.join("\n")).length > 0
    || filled.some(word => LONG_RUN.test(word.replace(FOLDERS, "")) || signsIn(word) || [...word.matchAll(/:\/\/(\S+)/g)].some(([, address]) => MIXED_RUN.test(address!)))
    || parts.some((part, at) => {
      const given = /^[=:]$/.test(parts[at + 1] ?? ""), from = at + (given ? 2 : 1), value = parts[from];
      const name = given && part === "value" ? parts[at - 1] ?? "" : part; // "name": "API_KEY", "value": "x"
      if (!given && !name.startsWith("-")) return false;
      if (/^-[kpt]\w/.test(name) && MIXED_RUN.test(name)) return true; // `-psecret` in one word
      if (/^(?:-u|--?user)$/.test(name)) return parts[from + 1] === ":" && isValue(parts[from + 2]) && !(NUMBER.test(value!) && NUMBER.test(parts[from + 2]!));
      if (!isKeyName(name)) return false;
      const scheme = value !== undefined && SCHEME.test(value), key = scheme ? parts[from + 1] : value;
      return isValue(key) && ((given && !scheme) || !OPTION.test(key)) && !(/^-[a-z]$/.test(name) && PORT_OR_PACKAGE.test(key));
    });
}

/** Signs that nobody sees in a line of text. */
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cf}]/u;
const FETCHES = /^(?:npx|bunx|uvx|pipx|docker|podman)$|^(?:npm|pnpm|yarn|bun|uv)$/;
const OLDER = "It uses an older kind of connection (SSE), which AMC does not speak.", NO_ADDRESS = "AMC cannot read its address.";
const LEFT: Readonly<Record<string, Stays>> = {
  cwd: { what: "Its start folder (cwd)", why: "AMC has no setting for it." },
  envFile: { what: "Its file of settings (envFile)", why: "A file like this usually holds keys." },
  headersHelper: { what: "Its sign-in program (headersHelper)", why: "AMC starts no program of another program's settings." },
  oauth: { what: "Its sign-in (oauth)", why: "Sign in again in AMC." }
};

/**
 * A name that belongs to this tool program alone. A key that this computer has under the plain name never goes to it by
 * itself. The end is made from its id: without it, `github` with ENTERPRISE_TOKEN and `github-enterprise` with TOKEN would
 * share one name, and so one key.
 */
const saveAs = (id: string, name: string): string => `MCP_${id}_${name}_${sha256Hex(id).slice(0, 8)}`.replace(/[^A-Za-z0-9]/g, "_").toUpperCase();
interface Named { readonly refs: Readonly<Record<string, string>>; readonly needsKey: Planned["shown"]["needsKey"]; readonly leftOut: readonly Stays[] }
/** The names in `env` or `headers`. Their values end here. */
function namesIn(id: string, values: unknown, takes: (name: string) => boolean): Named {
  const names = Object.keys(fieldsOf(values)), known = names.filter(takes).map(name => ({ name, saveAs: saveAs(id, name) }));
  const needsKey = known.filter((one, at) => known.findIndex(other => other.saveAs === one.saveAs) === at), kept = new Set(needsKey.map(one => one.name));
  return { needsKey, refs: Object.fromEntries(needsKey.map(one => [one.name, one.saveAs])),
    leftOut: names.filter(name => !kept.has(name)).map(name => ({ what: cleanLabel(name), why: takes(name) ? "Another of its settings has this name too." : "AMC does not hand over a setting with this name." })) };
}
const isHeader = (name: string): boolean => { try { validateNativeMcpHeaderNames([name]); return true; } catch { return false; } };

interface Way { readonly server: NativeMcpConfiguration["server"]; readonly text: string; readonly used: readonly string[]; readonly named: Named; readonly changed: readonly string[]; readonly warnings: readonly string[] }

const PLUGIN_ROOT = "${CLAUDE_PLUGIN_ROOT}";
function byCommand(id: string, entry: Fields, literal: boolean, plugin?: string): Way | string {
  const { command: first, args: rest = [] } = entry;
  if (typeof first !== "string" || first.trim() === "" || !Array.isArray(rest) || !rest.every((one): one is string => typeof one === "string")) return "AMC cannot read its start command.";
  // The name of a plugin's folder can look like a key, so the words are looked through as the plugin wrote them.
  const written = [first, ...rest], inPlugin = plugin !== undefined && written.some(word => word.includes(PLUGIN_ROOT));
  const words = inPlugin ? written.map(word => word.replaceAll(PLUGIN_ROOT, () => plugin)) : written, [command, ...args] = words as [string, ...string[]], named = namesIn(id, entry.env, isCredentialRefName);
  if (words.length > 256 || named.needsKey.length > 64) return "Its start command is longer than AMC takes.";
  if (words.some(word => UNSEEN.test(word))) return "Its start command holds signs that nobody can see.";
  if (mayHoldKey(written)) return KEY_HERE;
  // The names alone: what stands there when nothing is filled in can be anything.
  const gaps = literal ? [] : [...new Set(words.flatMap(word => [...word.matchAll(/\$\{([\w.]+)/g)].map(([, name]) => `\${${name}}`)))];
  return { server: { id, command, ...(args.length === 0 ? {} : { args }), ...(named.needsKey.length === 0 ? {} : { envRefs: named.refs }) }, named, used: ["command", "args", "env"],
    changed: inPlugin ? ["Its files stay in the folder of the plugin. After Claude Code updates the plugin, remove this copy and bring it again."] : [],
    text: words.map(word => /^[\w@%+=:,./~-]+$/.test(word) ? word : JSON.stringify(word)).join(" "), warnings: [
      ...(FETCHES.test(command.split(/[\\/]/).at(-1)!) ? ["It can fetch its program from the internet when it starts."] : []),
      ...(gaps.length === 0 ? [] : [`Claude Code fills in ${gaps.join(", ")}. AMC does not.`])] };
}

function byAddress(id: string, entry: Fields, literal: boolean): Way | string {
  if (typeof entry.url !== "string") return NO_ADDRESS;
  if (!literal && entry.url.includes("${")) return "Claude Code fills in a part of its address. AMC does not.";
  let url: URL;
  try { url = new URL(entry.url); } catch { return NO_ADDRESS; }
  if (mayHoldKey([entry.url]) || url.username !== "" || url.password !== "") return KEY_HERE;
  if (url.search !== "" || url.hash !== "") return "Its address goes on after a ? or a #. AMC takes only plain addresses.";
  const here = url.protocol === "http:" && url.hostname === "localhost";
  if (here) url.hostname = "127.0.0.1";
  if (url.protocol === "http:" && !["127.0.0.1", "[::1]"].includes(url.hostname)) return "Its address begins with http, so everybody on the way can read along. AMC takes https.";
  try { nativeMcpHttpEndpoint(url.href, url.origin); } catch { return NO_ADDRESS; }
  const named = namesIn(id, entry.headers, isHeader);
  if (named.needsKey.length > 32) return "It sends more names than AMC takes.";
  return { server: { transport: "streamable-http", id, url: url.href, origin: url.origin, ...(named.needsKey.length === 0 ? {} : { headerRefs: named.refs }) }, named, used: ["url", "headers"],
    text: url.href, changed: here ? ["AMC reaches this computer as 127.0.0.1, so its address says that and not localhost."] : [], warnings: [] };
}

/** Which way a tool program is reached, by the name that Claude Code has for it. */
function wayOf(id: string, entry: Fields, literal: boolean, plugin?: string): Way | string {
  switch (entry.type ?? (entry.command === undefined && entry.url !== undefined ? "http" : "stdio")) {
    case "stdio": return byCommand(id, entry, literal, plugin);
    case "http": case "streamable-http": return byAddress(id, entry, literal);
    case "sse": return OLDER;
    default: return "AMC does not know how it is reached.";
  }
}

/** What a copy of one tool program would be. It is saved as not reviewed: no chat uses it, and AMC does not start it, before a person looked at it. */
export function planTool({ item: { name }, entry, here, notes = [], literal, plugin }: BringSource, id: string | null, taken: ReadonlySet<string>): Planned {
  if (id === null) return staysBehind("AMC cannot make a name from this one.");
  if (taken.has(id)) return staysBehind("AMC already has a tool program with this name. Nothing is replaced.");
  const fields = fieldsOf(entry), way = wayOf(id, fields, literal === true, plugin);
  if (typeof way === "string") return staysBehind(way);
  const config: NativeMcpConfiguration = { schemaVersion: 1, server: way.server };
  const more = Object.keys(fields).filter(key => key !== "type" && !way.used.includes(key));
  return comesAlong({ kind: "tool", scope: here ? "project" : "user", config, digest: sha256Hex(scopedMcpText(config)) }, { text: way.text, needsKey: way.named.needsKey, warnings: way.warnings,
    changed: [...(id === name ? [] : [`Its name in AMC is ${id}.`]), ...(here ? ["AMC saves it for this folder only."] : []), ...way.changed, ...notes],
    leftOut: [...way.named.leftOut, ...more.map(key => Object.hasOwn(LEFT, key) ? LEFT[key]! : { what: `Its setting ${cleanLabel(key)}`, why: "AMC has no such setting." })] });
}
