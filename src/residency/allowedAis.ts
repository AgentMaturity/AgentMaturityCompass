/** The browser declares places. Studio takes addresses from the trusted workspace. */
import { z } from "zod";
import { AisUnreadable, placeOf } from "../llm/workspaceAis.js";
import { isLoopbackHttp } from "../llm/loopbackHttp.js";
import { STUDIO_KEY_PROVIDERS, STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
import { companyName, mainAi } from "../you/aboutYouCompanies.js";
import { canonicalize } from "../utils/json.js";
import { unlistable } from "./destinationMatch.js";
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
// A signed row names a host, without its scheme or port. Only literal loopback addresses stand for this computer.
const here = (host: string) => isLoopbackHttp(new URL("http://" + host));

export function aiRoute(workspace: string, id: string): {
  provider: Provider; name: string; baseUrl: string; origin: string; host: string; onThisComputer: boolean
} | null {
  const provider = providers.find(p => p === id);
  if (!provider) return null;
  try {
    const baseUrl = placeOf(workspace, provider)?.baseUrl;
    if (!baseUrl) return null;
    const { origin, hostname: host } = new URL(baseUrl);
    return { provider, name: nameOf(provider), baseUrl, origin, host, onThisComputer: here(host) };
  } catch (error) {
    if (error instanceof AisUnreadable) return null;
    throw error;
  }
}

export function aiDestinations(rows: readonly AiDeclaration[], place: string, vocabulary: readonly string[], workspace: string): DestinationRecordV1[] {
  return destinations(rows, place, vocabulary, provider => aiRoute(workspace, provider)?.host);
}

function destinations(rows: readonly AiDeclaration[], place: string, vocabulary: readonly string[],
  hostOf: (provider: string) => string | undefined): DestinationRecordV1[] {
  const groups = new Map<string, DestinationRecordV1>();
  for (const { provider, jurisdiction, basis } of rows) {
    const host = hostOf(provider);
    if (!host || !providers.some(p => p === provider) || (STUDIO_LOCAL_PROVIDERS.some(p => p === provider) && !here(host)))
      throw new AiRuleError("A4_AI_ROUTE", "AMC cannot check this AI’s address. Check the address in Connections or choose another AI.");
    const problem = unlistable(new URL("https://" + host));
    if (problem !== null)
      throw new AiRuleError("A4_AI_ROUTE", `The list cannot hold the address of ${nameOf(provider)}. ${problem} Change the address in Connections or choose another AI.`);
    if (jurisdiction !== place && !/^[A-Z]{2}$/.test(jurisdiction) && !vocabulary.includes(jurisdiction))
      throw new AiRuleError("A4_AI_LOCATION", "Use a two-letter country code or a place AMC knows.");
    if (jurisdiction !== place && here(host))
      throw new AiRuleError("A4_AI_LOCATION", "This AI runs on this computer. Choose the same place for both.");
    if (jurisdiction !== place && !basis)
      throw new AiRuleError("A4_AI_BASIS_REQUIRED", "This AI answers somewhere else. Say what allows that and who checked it.");
    const prior = groups.get(host);
    if (prior && (prior.region?.jurisdiction !== jurisdiction || canonicalize(prior.transferBasis) !== canonicalize(basis ?? null)))
      throw new AiRuleError("A4_AI_CONFLICT", "These AIs share an address. Give them the same place and reason or choose only one.");
    const ids = [...(prior ? idsOf(prior) : []), provider].sort();
    groups.set(host, { destinationId: "a4-ai-" + ids.join("."), match: { hosts: [host] }, channels: ["provider"],
      region: { jurisdiction, code: "declared-by-owner" }, transferBasis: basis ?? null });
  }
  return [...groups.values()];
}

export function practiceDestination(jurisdiction: string): DestinationRecordV1 {
  return { destinationId: OFFLINE_REHEARSAL, match: { hosts: ["stub.invalid"], pathPrefixes: ["/v1/messages"] },
    channels: ["provider"], region: { jurisdiction, code: "in-process" }, transferBasis: null };
}

const idsOf = (row: DestinationRecordV1) => row.destinationId.slice("a4-ai-".length).split(".");
export const ownerAi = (row: DestinationRecordV1): boolean =>
  row.destinationId.startsWith("a4-ai-") && row.region?.code === "declared-by-owner";

/** A host alone cannot distinguish two local ports, or two adapters at the same company. */
export function declaredAiMatches(workspace: string, row: DestinationRecordV1, id: string | undefined, url: URL): boolean {
  return !!id && idsOf(row).includes(id) && row.match.hosts.includes(url.hostname) && aiRoute(workspace, id)?.origin === url.origin;
}

const signedHost = (registry: DestinationRegistryV1, id: string) =>
  registry.destinations.find(row => ownerAi(row) && idsOf(row).includes(id))?.match.hosts[0];

/** Preserve the order of the owner's answers in the approval. Compare hosts from the two registries, never from the browser. */
type LocatedAi = AiDeclaration & { host?: string };
export function aiDeclarationsOf(registry: DestinationRegistryV1, answers?: readonly AiDeclaration[]): LocatedAi[] {
  const ais = answers ?? aisSchema.parse(registry.destinations.filter(ownerAi).flatMap(row => idsOf(row).map(provider => ({
    provider, jurisdiction: row.region!.jurisdiction, ...(row.transferBasis ? { basis: row.transferBasis } : {})
  }))));
  return ais.map(ai => ({ ...ai, host: signedHost(registry, ai.provider) }));
}

export function aiChanges(before: readonly LocatedAi[], wanted: readonly LocatedAi[]): {
  added: string[]; changed: string[]; removed: string[];
} {
  const added: string[] = [], changed: string[] = [];
  for (const ai of wanted) {
    const prior = before.find(row => row.provider === ai.provider);
    if (!prior) added.push(ai.provider);
    else if (prior.host !== ai.host || prior.jurisdiction !== ai.jurisdiction || canonicalize(prior.basis ?? null) !== canonicalize(ai.basis ?? null))
      changed.push(ai.provider);
  }
  return { added, changed, removed: before.filter(ai => !wanted.some(row => row.provider === ai.provider)).map(ai => ai.provider) };
}

export function declaredAis(registry: DestinationRegistryV1, details = false): Array<{
  id: string; name: string; provider: string; place: string; basisKind: string | null; onThisComputer: boolean; reference?: string; reviewedBy?: string
}> {
  return registry.destinations.filter(ownerAi).flatMap(row => idsOf(row).map(provider => {
    return { id: row.destinationId, provider, name: nameOf(provider), place: row.region!.jurisdiction,
      ...(details && row.transferBasis && { reference: row.transferBasis.reference, reviewedBy: row.transferBasis.reviewedBy }),
      basisKind: row.transferBasis?.kind ?? null, onThisComputer: here(row.match.hosts[0]!) };
  }));
}

/** Live notices belong to the page, never to a signed proposal. */
export function addressChanges(workspace: string, registry: DestinationRegistryV1): ReadonlyMap<string, string> | null {
  const changed = new Map<string, string>();
  if (pageList(registry)) for (const { provider, host } of aiDeclarationsOf(registry)) {
    const route = aiRoute(workspace, provider);
    if (!route) return null;
    if (route.host !== host)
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
    if (ais.some(ai => ais.some(other => mainAi(ai.provider) === mainAi(other.provider) && ai.host !== other.host))) return false;
    // An earlier list can name a host the workspace no longer uses. Check its exact shape against its own hosts.
    return canonicalize(rows) === canonicalize(destinations(ais, place, ais.map(a => a.jurisdiction), id => signedHost(registry, id)));
  } catch { return false; }
}
