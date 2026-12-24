/** The browser declares places. Only Studio's fixed chat routes supply origins. */
import { z } from "zod";
import { AI_COMPANIES } from "../llm/aiCompanies.js";
import { nativeRouteDefaults } from "../llm/nativeRouteDefaults.js";
import { OLLAMA_DEFAULT_BASE_URL } from "../llm/providers/ollamaContract.js";
import { isLoopbackHttp } from "../llm/loopbackHttp.js";
import { STUDIO_KEY_PROVIDERS, STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
import { aiName } from "../you/aboutYouCompanies.js";
import { canonicalize } from "../utils/json.js";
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

export function aiRoute(id: string): { provider: Provider; name: string; origin: string; host: string; onThisComputer: boolean } | null {
  const provider = providers.find(p => p === id);
  if (!provider) return null;
  const base = provider === "ollama" ? OLLAMA_DEFAULT_BASE_URL : nativeRouteDefaults(provider)?.defaultBaseUrl;
  if (!base) return null;
  const url = new URL(base);
  const name = provider === "openai-responses" ? "OpenAI Responses" : provider === "gemini-audio" ? "Gemini Audio"
    : AI_COMPANIES.find(row => row.id === provider)?.name ?? aiName(provider);
  return { provider, name, origin: url.origin, host: url.hostname, onThisComputer: STUDIO_LOCAL_PROVIDERS.some(p => p === id) && isLoopbackHttp(url) };
}

export function aiDestinations(rows: readonly AiDeclaration[], place: string, vocabulary: readonly string[]): DestinationRecordV1[] {
  const groups = new Map<string, DestinationRecordV1>();
  for (const { provider, jurisdiction, basis } of rows) {
    const route = aiRoute(provider);
    if (!route) throw new AiRuleError("A4_AI_ROUTE", "AMC cannot bind this AI to a signed place. Choose another AI.");
    if (jurisdiction !== place && !/^[A-Z]{2}$/.test(jurisdiction) && !vocabulary.includes(jurisdiction))
      throw new AiRuleError("A4_AI_LOCATION", "Use a two-letter country code or a place AMC knows.");
    if (jurisdiction !== place && route.onThisComputer)
      throw new AiRuleError("A4_AI_LOCATION", "This AI runs on this computer. Choose the same place for both.");
    if (jurisdiction !== place && !basis)
      throw new AiRuleError("A4_AI_BASIS_REQUIRED", "This AI answers somewhere else. Say what allows that and who checked it.");
    const prior = groups.get(route.host);
    if (prior && (prior.region?.jurisdiction !== jurisdiction || canonicalize(prior.transferBasis) !== canonicalize(basis ?? null)))
      throw new AiRuleError("A4_AI_CONFLICT", "These AIs share an address. Give them the same place and reason or choose only one.");
    const ids = [...(prior ? idsOf(prior) : []), provider].sort();
    groups.set(route.host, { destinationId: "a4-ai-" + ids.join("."), match: { hosts: [route.host] }, channels: ["provider"],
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
export function declaredAiMatches(row: DestinationRecordV1, id: string | undefined, url: URL): boolean {
  return !!id && idsOf(row).includes(id) && aiRoute(id)?.origin === url.origin;
}

export function aiDeclarationsOf(registry: DestinationRegistryV1): AiDeclaration[] {
  return aisSchema.parse(registry.destinations.filter(ownerAi).flatMap(row => idsOf(row).map(provider => ({
    provider, jurisdiction: row.region!.jurisdiction, ...(row.transferBasis ? { basis: row.transferBasis } : {})
  }))));
}

export function aiChanges(before: readonly AiDeclaration[], wanted: readonly AiDeclaration[]): {
  added: string[]; changed: string[]; removed: string[];
} {
  const added: string[] = [], changed: string[] = [];
  for (const ai of wanted) {
    const prior = before.find(row => row.provider === ai.provider);
    if (!prior) added.push(ai.provider);
    else if (prior.jurisdiction !== ai.jurisdiction || canonicalize(prior.basis ?? null) !== canonicalize(ai.basis ?? null))
      changed.push(ai.provider);
  }
  return { added, changed, removed: before.filter(ai => !wanted.some(row => row.provider === ai.provider)).map(ai => ai.provider) };
}

export function declaredAis(registry: DestinationRegistryV1, details = false): Array<{
  id: string; name: string; provider: string; place: string; basisKind: string | null; onThisComputer: boolean; reference?: string; reviewedBy?: string
}> {
  return registry.destinations.filter(ownerAi).flatMap(row => idsOf(row).map(provider => {
    const route = aiRoute(provider);
    return { id: row.destinationId, provider, name: route?.name ?? provider, place: row.region!.jurisdiction,
      ...(details && row.transferBasis && { reference: row.transferBasis.reference, reviewedBy: row.transferBasis.reviewedBy }),
      basisKind: row.transferBasis?.kind ?? null, onThisComputer: route?.onThisComputer === true };
  }));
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
    return canonicalize(rows) === canonicalize(aiDestinations(ais, place, ais.map(a => a.jurisdiction)));
  } catch { return false; }
}
