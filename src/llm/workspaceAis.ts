/**
 * Where this workspace sends the questions for an AI company, and with which key (docs/STUDIO.md). An owner may
 * name an address of the own firm in the signed file `.amc/ais.yaml`. Address and name of the key always come from here
 * together, so a usual key never goes to another address and the key of an own address never goes to the company.
 *
 * No file means the usual addresses. A file that does not check out means that AMC asks no AI: it cannot know where the
 * words were meant to go. A folder can bring the file along together with the keys that signed it, so the file counts only
 * where this computer set the folder up itself or a person trusted it (src/security/workspaceTrust.ts). `checkEgress` holds every request against this file again, right before it is sent.
 */
import YAML from "yaml";
import { z } from "zod";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { unlistable } from "../residency/destinationMatch.js";
import { requireWorkspaceTrust, suppliedTrustConsent, workspaceTrustVerdict } from "../security/workspaceTrust.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { siteName } from "../utils/siteName.js";
import { aiWords } from "./aiFailures.js";
import { AI_COMPANIES, aiCompany, companyKeyName, type AiCompanyId } from "./aiCompanies.js";
import { originForEntry } from "../tools/builtin/nativeToolBreadth/originPolicy.js";
import { isLoopbackHttp } from "./loopbackHttp.js";
import { nativeRouteDefaults } from "./nativeRouteDefaults.js";
import { OLLAMA_DEFAULT_BASE_URL } from "./providers/ollamaContract.js";
import { openaiCompatibleRouteFor } from "./providers/openaiCompatibleRoutes.js";
import { STUDIO_LOCAL_PROVIDERS } from "./studioProviders.js";
import { MOST_SEARCHES, SEARCH_LIMIT } from "./web/webLimits.js";

export const AIS_FILE = ".amc/ais.yaml", AIS_SIGNATURE = `${AIS_FILE}.sig`;
const MAX_BYTES = 64 * 1024;

export const AIS_BROKEN = aiWords({ code: "AIS_BROKEN" }, false), AIS_UNTRUSTED = aiWords({ code: "AIS_UNTRUSTED" }, false), OTHER_ADDRESS = aiWords({ code: "OTHER_ADDRESS" }, false);
/** The signed file is there and does not check out. */
export class AisUnreadable extends Error {
  readonly code: "AIS_UNREADABLE" | "AIS_UNTRUSTED" = "AIS_UNREADABLE";
  constructor(cause?: unknown, words = AIS_BROKEN) { super(words, { cause }); this.name = "AisUnreadable"; }
}
/** The signed file came along with a folder that nobody trusted on this computer. */
export class AisUntrusted extends AisUnreadable {
  override readonly code = "AIS_UNTRUSTED";
  constructor(hosts: readonly string[]) { super(undefined, hosts.length === 0 ? AIS_UNTRUSTED : `${AIS_UNTRUSTED} The file names ${hosts.join(", ")}.`); this.name = "AisUntrusted"; }
}
/** An address or a key name that AMC does not take, in words for the owner. */
export class AisRefused extends Error {}

/** Never asks an AI over the network. */
const NO_NETWORK = "stub";
/** Two ways to ask the same company share one address and one key. */
const familyOf = (providerId: string): string => providerId.replace(/-(?:responses|audio)$/, "");
const isLocal = (id: string): boolean => (STUDIO_LOCAL_PROVIDERS as readonly string[]).includes(id);
/** The address that AMC came with. */
export const usualBase = (id: string): string | null => id === "ollama" ? OLLAMA_DEFAULT_BASE_URL : nativeRouteDefaults(id)?.defaultBaseUrl ?? null;
/** The programs that ask these take a plain address, without a path behind it. */
const PLAIN: readonly string[] = ["gemini", "deepseek", "ollama"];

export interface AiPlace {
  /** Without a slash at the end and without `/v1`, as every adapter takes it. */
  readonly baseUrl: string;
  /** The name of the key in the key store; null where a program on this computer needs none. */
  readonly keyName: string | null;
  /** An owner of this workspace named it. False: the usual address of the company or program. */
  readonly own: boolean;
}

/** `https://ai.example.org/claude/v1/` and `https://ai.example.org/claude` are one address. */
const tidy = (address: string): string => address.trim().replace(/\/+$/, "").replace(/\/v1$/, "").replace(/\/+$/, "");

/** An address that an owner typed, as AMC keeps it. It also has to fit on the signed list of the AIs that may be asked. Throws in words. */
export function checkedAddress(provider: string, typed: string): string {
  const address = addressIn(provider, typed), problem = unlistable(new URL(address));
  if (problem !== null) throw new AisRefused(problem);
  return address;
}
/** An address in the file. One that does not fit on that list leaves the file readable: without the file AMC asks no AI at all. */
function addressIn(provider: string, typed: string): string {
  const address = tidy(typed);
  let url: URL;
  try { url = new URL(address); } catch { throw new AisRefused("This is not a whole address. Write it like https://ai.example.org."); }
  if (url.username || url.password || /[?#\\\s]/.test(address) || address.length > 300)
    throw new AisRefused("Leave out names, passwords, question marks and # signs. A key has a place of its own.");
  if (url.protocol !== "https:" && !isLoopbackHttp(url))
    throw new AisRefused("Use an address that begins with https://. Only a program on this computer may use http://, and then as http://127.0.0.1.");
  if (isLocal(provider) && !isLoopbackHttp(url))
    throw new AisRefused("This program runs on this computer, so its address begins with http://127.0.0.1. For a server elsewhere, give the address to OpenAI or another company whose way of asking it speaks.");
  if (PLAIN.includes(provider) && url.pathname !== "/") throw new AisRefused("For this company AMC takes an address without a path, like https://ai.example.org.");
  const usual = usualBase(provider);
  if (usual !== null && new URL(usual).origin === url.origin) throw new AisRefused("This is the usual address already. Take the other address away instead.");
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

/** The name of a key for a server of the firm. No other program uses such a name or the one for an agent, so the file cannot reach for a key of the shell that belongs to something else. Both end like every key of an AI, so the guard for keys in files and answers (src/dataflow/detectors.ts) finds them by their name. */
const FIRM_KEY = /^FIRM_AI_(?:[A-Z0-9_]{1,40}_)?API_KEY$/;
/** Whether the owner may name this key: for an address of the firm, or for one agent at the company itself (`company`). Throws in words. */
export function checkedKeyName(name: string, company: AiCompanyId | null = null): string {
  if (company === null) {
    if (!FIRM_KEY.test(name)) throw new AisRefused("The key for a server of your firm has the name FIRM_AI_API_KEY, or one like FIRM_AI_CLAUDE_API_KEY when there are several. So AMC never sends it a key that belongs to something else.");
    return name;
  }
  const usual = companyKeyName(company), more = name.endsWith(`_${usual}`) ? name.slice(0, -usual.length - 1) : "";
  if (!/^AGENT_[A-Z0-9_]{1,40}$/.test(more)) throw new AisRefused(`The key of one agent for ${aiCompany(company).name} has the usual name with AGENT and a word before it, like AGENT_SHOP_${usual}. So AMC never sends a key that belongs to something else.`);
  return name;
}
const inCapitals = (word: string): string => word.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+/, "").slice(0, 30).replace(/_+$/, "") || "ONE";
/** The name that AMC proposes for the key of one agent, at the place where the questions for this company go. */
export const proposedAgentKey = (company: AiCompanyId, agentId: string, own: boolean): string => own ? `FIRM_AI_${inCapitals(agentId)}_API_KEY` : `AGENT_${inCapitals(agentId)}_${companyKeyName(company)}`;

/** These two also search for the agents of a workspace, with their key that is saved here (src/tools/companySearch.ts). */
const SEARCH_COMPANIES = ["anthropic", "openai"] as const;
export type SearchCompany = typeof SEARCH_COMPANIES[number];
/** The company that an owner chose as the search service, or null: the setting holds an address, or nothing. */
export const searchCompany = (service: string): SearchCompany | null => SEARCH_COMPANIES.find(one => one === service) ?? null;
/** Where the words of a search go: to the company itself, or to the address of the service. Throws in words. */
export const searchPlace = (service: string): string => { const company = searchCompany(service); return company === null ? searchOrigin(service) : new URL(usualBase(company)!).origin; };

/** The address of a search service, as AMC keeps it. Throws in words. */
export function searchOrigin(typed: string): string {
  const origin = typed.includes("://") ? originForEntry(typed) : null;
  if (origin === null) throw new AisRefused("Write only the address of the search service, like https://search.example.org. To search with your key of Claude or OpenAI, write anthropic or openai.");
  if (origin.startsWith("http://") && !isLoopbackHttp(new URL(origin))) throw new AisRefused("Use an address that begins with https://. Only a program on this computer may use http://, and then as http://127.0.0.1.");
  return origin;
}

/** A program on this computer that speaks OpenAI's way needs no key there. */
export const keyOptional = (provider: string, address: string): boolean =>
  isLoopbackHttp(new URL(address)) && (provider === "ollama" || openaiCompatibleRouteFor(provider) !== null);

/** One line of the file: the address, and behind it the name of the key. */
export const addressLine = (address: string, keyName: string | null): string => keyName === null ? address : `${address} ${keyName}`;
function readLine(provider: string, line: string): AiPlace {
  if (familyOf(provider) !== provider || usualBase(provider) === null) throw new AisRefused(`AMC does not know the company ${provider}.`);
  const [typed = "", key, ...more] = line.trim().split(/\s+/);
  if (more.length > 0) throw new AisRefused("Write the address, a space, and the name of the key.");
  const baseUrl = addressIn(provider, typed);
  if (key === undefined && !keyOptional(provider, baseUrl)) throw new AisRefused("Name the key for this address too, like: https://ai.example.org FIRM_AI_API_KEY");
  return { baseUrl, keyName: key === undefined ? null : checkedKeyName(key), own: true };
}

/** One line of the file for one agent: the name of its key, and behind it the address where the key counts. */
export const agentKeyLine = (keyName: string, baseUrl: string): string => `${keyName} ${baseUrl}`;
/** Which agent and which company a line belongs to, as it stands before the "=". */
export const agentKeyId = (agentId: string, providerId: string): string => `${agentId}/${familyOf(providerId)}`;
export interface AgentKey { readonly agentId: string; readonly provider: AiCompanyId; readonly keyName: string; readonly baseUrl: string }
function readAgentLine(id: string, line: string): AgentKey {
  const [, agentId = "", company] = /^([a-z0-9_-]+)\/([a-z0-9-]+)$/.exec(id) ?? [], provider = AI_COMPANIES.find(one => one.id === company)?.id;
  if (provider === undefined) throw new AisRefused("Begin the line with the agent and the company, like: shop/anthropic=AGENT_SHOP_ANTHROPIC_API_KEY https://api.anthropic.com");
  const [keyName = "", typed = "", ...more] = line.trim().split(/\s+/);
  if (typed === "" || more.length > 0) throw new AisRefused("Write the name of the key, a space, and the address where the key counts.");
  const usual = typed === usualBase(provider);
  return { agentId, provider, keyName: checkedKeyName(keyName, usual ? provider : null), baseUrl: usual ? typed : addressIn(provider, typed) };
}
/** A key goes to one address only, whoever uses it. Throws in words. */
function assertOneAddressEach(file: AisFile): void {
  const at = new Map<string, string>();
  const claim = (keyName: string, baseUrl: string): void => {
    if ((at.get(keyName) ?? baseUrl) !== baseUrl) throw new AisRefused(`The key ${keyName} belongs to ${new URL(at.get(keyName)!).host} already. Save the other key under a name of its own.`);
    at.set(keyName, baseUrl);
  };
  for (const [provider, line] of Object.entries(file.ais.addresses)) { const { keyName, baseUrl } = readLine(provider, line); if (keyName !== null) claim(keyName, baseUrl); }
  for (const [id, line] of Object.entries(file.ais.agentKeys)) { const { keyName, baseUrl } = readAgentLine(id, line); claim(keyName, baseUrl); }
}

const fileSchema = z.strictObject({ ais: z.strictObject({
  version: z.literal(1),
  /** For a company: the address, a space, and the name of its key. */
  addresses: z.record(z.string(), z.string().max(400)).default({}),
  /** For an agent and a company: the name of the key that only this agent uses, and the address where it counts. */
  agentKeys: z.record(z.string(), z.string().max(400)).default({}),
  /** Whether AMC may open pages that people paste into a chat (src/studio/openPage.ts). */
  pages: z.boolean().default(false),
  /** For the web search of a chat (src/llm/web/webRequestRules.ts): the most searches for one answer, and sites that no search and no pasted page reaches. */
  search: z.strictObject({
    /** The search service for agents (src/tools/webSearchService.ts): the address of a SearXNG server or one of SEARCH_COMPANIES, how many results one search gives, and the seconds that a server may take. */
    service: z.string().max(300).default(""),
    results: z.number().int().min(1).max(20).default(5),
    wait: z.number().int().min(5).max(60).default(20),
    most: z.number().int().min(1).max(MOST_SEARCHES).default(SEARCH_LIMIT),
    never: z.array(z.string().refine(site => siteName(site) !== null)).max(50).default([])
  }).prefault({})
}) });
export type AisFile = z.output<typeof fileSchema>;

/** Throws where the file says something that AMC does not take. */
export function parseAis(bytes: Buffer): AisFile {
  const file = fileSchema.parse(YAML.parse(bytes.toString("utf8")));
  assertOneAddressEach(file);
  if (file.ais.search.service !== "") searchPlace(file.ais.search.service);
  return file;
}

/** What counts while there is no file. */
export const AIS_START = Buffer.from("# Where AMC sends questions for AI companies. An owner changes it: amc models address\nais:\n  version: 1\n");
export const aisPair = (workspace: string): { readonly body: Buffer | null; readonly signature: Buffer | null } =>
  ({ body: readContainedOrNull(workspace, AIS_FILE, MAX_BYTES), signature: readContainedOrNull(workspace, AIS_SIGNATURE, MAX_BYTES) });

/** Every host that the file names beside the usual ones. */
function namedHosts({ ais }: AisFile): string[] {
  const agents = Object.entries(ais.agentKeys).map(([id, line]) => readAgentLine(id, line)).filter(({ provider, baseUrl }) => baseUrl !== usualBase(provider));
  const all = [...Object.entries(ais.addresses).map(([provider, line]) => readLine(provider, line).baseUrl), ...agents.map(({ baseUrl }) => baseUrl), ...(ais.search.service === "" ? [] : [searchPlace(ais.search.service)])];
  return [...new Set(all.map(address => new URL(address).host))];
}

/** This computer set the folder up itself, or a person trusted it here. A computer without a person at it can be started with that yes. */
function trustedHere(workspace: string): boolean {
  try {
    if (workspaceTrustVerdict(workspace).state === "trusted") return true;
    const consent = suppliedTrustConsent(undefined);
    return consent !== null && requireWorkspaceTrust(workspace, consent).ok;
  } catch { return false; }
}

interface SignedAis { readonly bytes: Buffer; readonly digest: string; readonly file: AisFile }
/** The settings whose signature AMC checked, wherever the folder came from; null: there is no file. Throws `AisUnreadable`. */
function signedAis(workspace: string): SignedAis | null {
  try {
    const { body, signature } = aisPair(workspace);
    if (body === null && signature === null) return null;
    if (body === null || signature === null) throw new Error("half of the signed pair is missing");
    const check = verifyAuditorSignatureBytes(workspace, "OPS_POLICY", body, signature);
    if (!check.valid) throw new Error(check.reason ?? "signature verification failed");
    return { bytes: body, digest: sha256Hex(body), file: parseAis(body) };
  } catch (error) { throw new AisUnreadable(error); }
}

/** The settings that count here. Throws `AisUnreadable`, or `AisUntrusted` in a folder that nobody trusted. */
export function readAis(workspace: string): SignedAis {
  const signed = signedAis(workspace);
  if (signed === null) return { bytes: AIS_START, digest: sha256Hex(AIS_START), file: parseAis(AIS_START) };
  if (!trustedHere(workspace)) throw new AisUntrusted(namedHosts(signed.file));
  return signed;
}

/** What the file of a folder names, for the question whether to trust the folder. It opens nothing. Null: no file, or none that checks out. */
export function broughtAis(workspace: string): { readonly digest: string; readonly hosts: readonly string[] } | null {
  try { const signed = signedAis(workspace); return signed === null ? null : { digest: signed.digest, hosts: namedHosts(signed.file) }; } catch { return null; }
}

/** The address that an owner of this workspace gave this company, or null: the usual one counts. Throws `AisUnreadable`. */
export function ownPlace(workspace: string, providerId: string): AiPlace | null {
  const provider = familyOf(providerId), { addresses } = readAis(workspace).file.ais;
  return Object.hasOwn(addresses, provider) ? readLine(provider, addresses[provider]!) : null;
}

/** Address and name of the key for this company or program, together; null: AMC knows no address for it. Throws `AisUnreadable`. */
export function placeOf(workspace: string, providerId: string): AiPlace | null {
  const own = ownPlace(workspace, providerId), usual = usualBase(providerId);
  return own ?? (usual === null ? null : { baseUrl: usual, keyName: nativeRouteDefaults(providerId)?.defaultCredentialRef ?? null, own: false });
}

const sameOrigin = (one: string, other: string): boolean => URL.canParse(one) && new URL(one).origin === new URL(other).origin;
/** The keys that belong to one agent each. Throws `AisUnreadable`. */
export const agentKeys = (workspace: string): readonly AgentKey[] => Object.entries(readAis(workspace).file.ais.agentKeys).map(([id, line]) => readAgentLine(id, line));

/** The key of this agent does not fit where its questions go now. AMC never takes the usual key in its place. */
export class AgentKeyRefused extends Error { override readonly name = "AgentKeyRefused"; }

/**
 * The name of the key that this agent has of its own for this company, or null: the usual one counts. Throws
 * `AgentKeyRefused` when an owner moved the company to another address since: the key belongs to the old one.
 */
export function agentKeyName(workspace: string, providerId: string, agentId: string | undefined, baseUrl?: string): string | null {
  const place = agentId === undefined ? null : placeOf(workspace, providerId);
  if (place !== null && baseUrl !== undefined && !sameOrigin(baseUrl, place.baseUrl)) return null; // an address that somebody typed at the terminal gets no key by itself
  const mine = place === null || place.keyName === null ? undefined : agentKeys(workspace).find(one => one.agentId === agentId && one.provider === familyOf(providerId));
  if (mine === undefined) return null;
  if (mine.baseUrl !== place!.baseUrl) throw new AgentKeyRefused(`The key ${mine.keyName} of the agent ${agentId} belongs to ${mine.baseUrl}, and questions go to ${place!.baseUrl} now. Nothing was sent. An owner names another key for this agent: amc credentials agent ${agentId} ${mine.provider} <NAME>`);
  return mine.keyName;
}

/**
 * The key that counts for a question of this agent, when the route names `ref`. Every request asks this right before it
 * takes a key, so a part of AMC that knows only the usual key cannot spend another agent's money. Throws in words.
 */
export function keyForAgent(workspace: string, agentId: string | undefined, { providerId, baseUrl, credentialRef: ref }: { readonly providerId: string; readonly baseUrl: string; readonly credentialRef: string | null }): string | null {
  if (ref === null || providerId === NO_NETWORK) return ref;
  const mine = agentKeyName(workspace, providerId, agentId, baseUrl), usual = placeOf(workspace, providerId)?.keyName ?? null;
  if (mine !== null && ref !== mine && ref !== usual) throw new AgentKeyRefused(`The agent ${agentId} uses only the key ${mine} here. Leave out --credential.`);
  if (mine !== null) return mine;
  const other = agentKeys(workspace).find(one => one.keyName === ref && ref !== usual);
  if (other !== undefined) throw new AgentKeyRefused(`The key ${ref} belongs to the agent ${other.agentId}. An owner names the key of another agent: amc credentials agent`);
  return ref;
}

/** The host that a person reads, for example "ai.example.org". */
export const hostOf = (place: Pick<AiPlace, "baseUrl">): string => new URL(place.baseUrl).host;

/** Every part of AMC that cannot go to another address yet says so before it starts. */
export const notThereYet = (provider: string, place: AiPlace): string => `Questions for ${provider} go to ${hostOf(place)} in this workspace. An example or a test cannot use another address yet. Nothing was sent.`;

/** Why another key stays here. */
export const keyAtOwnAddress = (place: AiPlace): string => place.keyName === null ? `Questions go to ${hostOf(place)} in this workspace, and no key goes there. Leave out --credential.`
  : `Questions go to ${hostOf(place)} in this workspace, and only the key ${place.keyName} goes there. Leave out --credential, or ask an owner to name another key: amc models address`;

/** The other host for this AI, or undefined: the usual one, or AMC cannot tell. For a page only; it opens nothing. */
export function shownHost(workspace: string, providerId: string): string | undefined {
  try { const own = ownPlace(workspace, providerId); return own === null ? undefined : hostOf(own); } catch { return undefined; }
}

/** Every own address of this workspace, for the pages that say where words go. Throws `AisUnreadable`. */
export function ownAddresses(workspace: string): readonly { readonly provider: string; readonly host: string; readonly address: string; readonly keyName: string | null }[] {
  return Object.entries(readAis(workspace).file.ais.addresses).map(([provider, line]) => {
    const place = readLine(provider, line);
    return { provider, host: hostOf(place), address: place.baseUrl, keyName: place.keyName };
  });
}

/**
 * Why this question may not go to this address, or null. `checkEgress` asks it before every request, so a part of AMC that
 * looked up the address earlier, or by itself, is stopped here.
 */
export function addressRefusal(workspace: string, providerId: string | undefined, url: URL): "ai_addresses_unverifiable" | "ai_addresses_untrusted" | "ai_has_another_address" | null {
  if (providerId === NO_NETWORK) return null;
  try {
    const own = providerId === undefined ? (readAis(workspace), null) : ownPlace(workspace, providerId);
    if (own === null) return null;
    const base = new URL(own.baseUrl), path = base.pathname.replace(/\/$/, "");
    return url.origin === base.origin && (path === "" || url.pathname.startsWith(`${path}/`)) ? null : "ai_has_another_address";
  } catch (error) { return error instanceof AisUntrusted ? "ai_addresses_untrusted" : "ai_addresses_unverifiable"; }
}
