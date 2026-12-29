/** The browser declares places. Studio takes addresses from the trusted workspace. */
import { z } from "zod";
import { AisUnreadable, placeOf, usualBase } from "../llm/workspaceAis.js";
import { isLoopbackHttp } from "../llm/loopbackHttp.js";
import { STUDIO_KEY_PROVIDERS, STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
import { companyName, mainAi } from "../you/aboutYouCompanies.js";
import { canonicalize } from "../utils/json.js";
import { idsOf, ownerAi, portOf, unlistable } from "./destinationMatch.js";
import { isDeviceDestination } from "./deviceDestination.js";
import { OFFLINE_REHEARSAL, type DestinationRecordV1, type DestinationRegistryV1 } from "./types.js";

const providers = [...STUDIO_KEY_PROVIDERS, ...STUDIO_LOCAL_PROVIDERS] as const;
type Provider = typeof providers[number];
const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\r\n\x00]+$/);
const ai = z.strictObject({
  provider: z.enum([...providers, "codex", "chatgpt"]),
  jurisdiction: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/),
  basis: z.strictObject({ kind: z.enum(["contract", "decision", "other"]), reference: line(200), reviewedBy: line(120) }).optional()
});
export const aisSchema = z.array(ai).max(16).refine(rows => new Set(rows.map(row => row.provider)).size === rows.length);
export type AiDeclaration = z.infer<typeof ai>;
export class AiRuleError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const nameOf = (provider: string) => provider === "openai-responses" ? "OpenAI Responses" : provider === "gemini-audio" ? "Gemini Audio"
  : companyName(provider);
// A signed row names a host without its scheme. Only literal loopback addresses stand for this computer.
const here = (host: string) => isLoopbackHttp(new URL("http://" + host));
type Match = DestinationRecordV1["match"];

/** `match` is what the signed list says about this address. One that an owner gave to a server elsewhere stands there whole. */
export function aiRoute(workspace: string, id: string): {
  provider: Provider; name: string; baseUrl: string; origin: string; host: string; match: Match; onThisComputer: boolean
} | null {
  const provider = providers.find(p => p === id);
  if (!provider) return null;
  try {
    const place = placeOf(workspace, provider);
    if (!place) return null;
    const url = new URL(place.baseUrl), { origin, hostname: host, pathname } = url, onThisComputer = here(host);
    const match = place.own && !onThisComputer ? { hosts: [host], pathPrefixes: [pathname], port: portOf(url) } : { hosts: [host] };
    return { provider, name: nameOf(provider), baseUrl: place.baseUrl, origin, host, match, onThisComputer };
  } catch (error) {
    if (error instanceof AisUnreadable) return null;
    throw error;
  }
}

export function aiDestinations(rows: readonly AiDeclaration[], place: string, vocabulary: readonly string[], workspace: string): DestinationRecordV1[] {
  return destinations(rows, place, vocabulary, provider => aiRoute(workspace, provider)?.match);
}

function destinations(rows: readonly AiDeclaration[], place: string, vocabulary: readonly string[],
  matchOf: (provider: string) => Match | undefined): DestinationRecordV1[] {
  const groups = new Map<string, DestinationRecordV1>();
  for (const { provider, jurisdiction, basis } of rows) {
    const { hosts: [host] = [], pathPrefixes: [path = "/"] = [], port } = matchOf(provider) ?? {};
    if (!host || !providers.some(p => p === provider) || (STUDIO_LOCAL_PROVIDERS.some(p => p === provider) && !here(host)))
      throw new AiRuleError("A4_AI_ROUTE", "AMC cannot check this AI’s address. Check the address in Connections or choose another AI.");
    const match = port === undefined || here(host) ? { hosts: [host] } : { hosts: [host], pathPrefixes: [path], port }, address = canonicalize(match);
    const problem = unlistable(new URL("https://" + host + path));
    if (problem !== null)
      throw new AiRuleError("A4_AI_ROUTE", `The list cannot hold the address of ${nameOf(provider)}. ${problem} Change the address in Connections or choose another AI.`);
    if (jurisdiction !== place && !/^[A-Z]{2}$/.test(jurisdiction) && !vocabulary.includes(jurisdiction))
      throw new AiRuleError("A4_AI_LOCATION", "Use a two-letter country code or a place AMC knows.");
    if (jurisdiction !== place && here(host))
      throw new AiRuleError("A4_AI_LOCATION", "This AI runs on this computer. Choose the same place for both.");
    if (jurisdiction !== place && !basis)
      throw new AiRuleError("A4_AI_BASIS_REQUIRED", "This AI answers somewhere else. Say what allows that and who checked it.");
    const prior = groups.get(address);
    if (prior && (prior.region?.jurisdiction !== jurisdiction || canonicalize(prior.transferBasis) !== canonicalize(basis ?? null)))
      throw new AiRuleError("A4_AI_CONFLICT", "These AIs share an address. Give them the same place and reason or choose only one.");
    const ids = [...(prior ? idsOf(prior) : []), provider].sort();
    groups.set(address, { destinationId: "a4-ai-" + ids.join("."), match, channels: ["provider"],
      region: { jurisdiction, code: "declared-by-owner" }, transferBasis: basis ?? null });
  }
  return [...groups.values()];
}

export function practiceDestination(jurisdiction: string): DestinationRecordV1 {
  return { destinationId: OFFLINE_REHEARSAL, match: { hosts: ["stub.invalid"], pathPrefixes: ["/v1/messages"] },
    channels: ["provider"], region: { jurisdiction, code: "in-process" }, transferBasis: null };
}

const same = (one: unknown, other: unknown): boolean => canonicalize(one ?? null) === canonicalize(other ?? null);

/** A host alone cannot distinguish two local ports, or two adapters at the same company. An owner's address elsewhere has to stand on the list whole. */
export function declaredAiMatches(workspace: string, row: DestinationRecordV1, id: string | undefined, url: URL): boolean {
  const route = id !== undefined && idsOf(row).includes(id) ? aiRoute(workspace, id) : null;
  return route?.origin === url.origin && (route.match.port === undefined ? row.match.hosts.includes(url.hostname) : same(row.match, route.match));
}

const signedMatch = (registry: DestinationRegistryV1, id: string) =>
  registry.destinations.find(row => ownerAi(row) && idsOf(row).includes(id))?.match;

/** Preserve the order of the owner's answers in the approval. Compare addresses from the two registries, never from the browser. */
type LocatedAi = AiDeclaration & { match?: Match };
export function aiDeclarationsOf(registry: DestinationRegistryV1, answers?: readonly AiDeclaration[]): LocatedAi[] {
  const ais = answers ?? aisSchema.parse(registry.destinations.filter(ownerAi).flatMap(row => idsOf(row).map(provider => ({
    provider, jurisdiction: row.region!.jurisdiction, ...(row.transferBasis ? { basis: row.transferBasis } : {})
  }))));
  return ais.map(ai => ({ ...ai, match: signedMatch(registry, ai.provider) }));
}

export function aiChanges(before: readonly LocatedAi[], wanted: readonly LocatedAi[]): {
  added: string[]; changed: string[]; removed: string[];
} {
  const added: string[] = [], changed: string[] = [];
  for (const ai of wanted) {
    const prior = before.find(row => row.provider === ai.provider);
    if (!prior) added.push(ai.provider);
    else if (!same(prior.match, ai.match) || prior.jurisdiction !== ai.jurisdiction || !same(prior.basis, ai.basis)) changed.push(ai.provider);
  }
  return { added, changed, removed: before.filter(ai => !wanted.some(row => row.provider === ai.provider)).map(ai => ai.provider) };
}

/** How a person reads an address on the list, like `ai.example.org:8443/bonn`. The list never holds a name or a password of an address. */
const inWords = ({ hosts, pathPrefixes: [path = "/"] = [], port = 443 }: Match): string => hosts[0]! + (port === 443 ? "" : ":" + port) + (path === "/" ? "" : path);
/** The address of an AI, but only where it is not the usual one or where it changed. After a change the earlier one stands beside it. */
export function addressFields(provider: string, now: Match, before?: Match): { address?: string; addressBefore?: string } {
  const address = inWords(now), usual = usualBase(provider), earlier = before && inWords(before);
  if (earlier !== undefined && earlier !== address) return { address, addressBefore: earlier };
  return usual !== null && address === new URL(usual).hostname ? {} : { address };
}
/** "OpenAI", or "OpenAI at new.example.org instead of old.example.org". */
export const nameAndAddress = ({ name, address, addressBefore }: { name: string; address?: string; addressBefore?: string }): string =>
  name + (address ? " at " + address : "") + (addressBefore ? " instead of " + addressBefore : "");

/** `before`: the list that this one replaces. */
export function declaredAis(registry: DestinationRegistryV1, details = false, before?: DestinationRegistryV1): Array<{
  id: string; name: string; provider: string; place: string; basisKind: string | null; onThisComputer: boolean; reference?: string; reviewedBy?: string
  address?: string; addressBefore?: string
}> {
  return registry.destinations.filter(ownerAi).flatMap(row => idsOf(row).map(provider => {
    return { id: row.destinationId, provider, name: nameOf(provider), place: row.region!.jurisdiction,
      ...(details && row.transferBasis && { reference: row.transferBasis.reference, reviewedBy: row.transferBasis.reviewedBy }),
      basisKind: row.transferBasis?.kind ?? null, onThisComputer: here(row.match.hosts[0]!),
      ...addressFields(provider, row.match, before && signedMatch(before, provider)) };
  }));
}

/** Live notices belong to the page, never to a signed proposal. */
export function addressChanges(workspace: string, registry: DestinationRegistryV1): ReadonlyMap<string, string> | null {
  const changed = new Map<string, string>();
  if (pageList(registry)) for (const { provider, match } of aiDeclarationsOf(registry)) {
    const route = aiRoute(workspace, provider);
    if (!route) return null;
    if (!same(route.match, match))
      changed.set(provider, `${route.name} has a different address from the one on the list. An owner can renew the list.`);
  }
  return changed;
}

/** Recognise only settings the page can reproduce. Never enable transfer bases on an operator's other destinations. */
export function pageList(registry: DestinationRegistryV1): boolean {
  const storage = registry.destinations.find(row => row.destinationId === "a4-local");
  const rule = registry.rules[0], place = storage?.region?.jurisdiction;
  if (!place || !/^local-(sqlite|jsonl)$/.test(storage?.region?.code ?? "") || !storage || registry.profile?.storageUrl !== "https://workspace.invalid/evidence"
    || !/^\.amc\/residency\/a4-[a-f0-9]{64}\.json$/.test(registry.profile.path)
    || canonicalize(storage) !== canonicalize({ destinationId: "a4-local", match: { hosts: ["workspace.invalid"], pathPrefixes: ["/evidence"] },
      channels: ["storage"], region: storage.region, transferBasis: null })
    || registry.rules.length !== 1 || rule?.ruleId !== "a4-local-only" || rule.controlId !== "L0-DAT-04"
    || rule.allowedJurisdictions.length !== 1 || rule.allowedJurisdictions[0] !== place || !rule.appliesTo.jurisdictions.includes(place)) return false;
  const rows = registry.destinations.filter(ownerAi);
  if (rule.acceptsTransferBasis !== rows.some(row => !!row.transferBasis)) return false;
  if (registry.destinations.some(row => row !== storage && !ownerAi(row) && canonicalize(row) !== canonicalize(practiceDestination(place))
    && !(isDeviceDestination(row) && row.region?.jurisdiction === place))) return false;
  try {
    const ais = aiDeclarationsOf(registry);
    // Both ways of asking one company share a single workspace address.
    if (ais.some(ai => ais.some(other => mainAi(ai.provider) === mainAi(other.provider) && !same(ai.match, other.match)))) return false;
    // An earlier list can name an address the workspace no longer uses. Check its exact shape against its own addresses.
    return same(rows, destinations(ais, place, ais.map(a => a.jurisdiction), id => signedMatch(registry, id)));
  } catch { return false; }
}
