/** Remote model IDs are advisory input to an explicit review, never route or capability authorization. */
import { z } from "zod";
import { credentialRef, type CredentialRef } from "../credentials/credentialRef.js";
import type { CredentialsService } from "../credentials/credentialsService.js";
import { normalizeCredentialValue } from "../credentials/credentialValue.js";
import { isSha256HexDigest, sha256Hex } from "../utils/hash.js";
import { canonicalize, isExactIsoTime } from "../utils/json.js";
import { companyListFor } from "./companyModels.js";
import { listPages, modelId, requestAt, urlAt, within } from "./companyRequest.js";
import { createReviewedModelMetadataSnapshot, type ModelMetadataSnapshot } from "./modelCatalog.js";
import { isLoopbackHttp } from "./loopbackHttp.js";
import { nativeRouteDefaults } from "./nativeRouteDefaults.js";
import { containsCredential } from "./adapter/credentialGuard.js";
import { keyAtOwnAddress, placeOf } from "./workspaceAis.js";

const discoveredModel = z.strictObject({
  model: modelId, contextWindowTokens: z.null(), maxOutputTokens: z.null(), modalities: z.null(), reasoning: z.null(), pricing: z.null()
}).readonly();
const discoverySchema = z.strictObject({
  schemaVersion: z.literal(1), providerId: z.string().min(1), protocol: z.string().min(1),
  source: z.string().url(), retrievedAt: z.string().refine(isExactIsoTime), trust: z.literal("advisory"),
  coverage: z.enum(["single-response", "all-pages"]), modelSupport: z.literal("not-probed"),
  models: z.array(discoveredModel).max(5000).refine(models => new Set(models.map(model => model.model)).size === models.length).readonly(),
  digest: z.string().refine(isSha256HexDigest)
}).readonly();

export type ModelDiscoveryResult = z.infer<typeof discoverySchema>;

export interface ModelEnumerationInput {
  readonly workspace: string;
  readonly providerId: string;
  readonly protocol: string;
  readonly baseUrl?: string;
  readonly credentialRef?: CredentialRef | null;
  readonly credentials: Pick<CredentialsService, "resolve">;
  readonly signal?: AbortSignal;
}

/** Validates and detaches an advisory result. Its digest proves integrity, not remote truth or operator review. */
export function parseModelDiscoveryResult(value: unknown): ModelDiscoveryResult | null {
  try {
    const parsed = discoverySchema.safeParse(value);
    if (!parsed.success) return null;
    const { digest, ...payload } = parsed.data;
    return digest === sha256Hex(canonicalize(payload)) ? parsed.data : null;
  } catch { return null; }
}

function endpoint(baseUrl: string): string {
  try {
    const url = new URL(baseUrl);
    if (baseUrl.length > 4096 || !/^https?:\/\/[^/?#\\]+\/?$/i.test(baseUrl) || url.username || url.password
      || !["http:", "https:"].includes(url.protocol) || (url.protocol === "http:" && !isLoopbackHttp(url))) throw new Error();
    return url.origin;
  } catch { throw new Error("Model enumeration requires a credential-free HTTP(S) origin"); }
}

/** Operator-invoked GET only. No startup hook, registry mutation, catalog insertion or implicit capability grant. */
export async function enumerateRemoteModels(input: ModelEnumerationInput): Promise<ModelDiscoveryResult> {
  const { providerId, protocol } = input;
  const list = companyListFor(providerId), defaults = nativeRouteDefaults(providerId);
  if (list?.protocols.includes(protocol) !== true || defaults === null || defaults.defaultBaseUrl === null) throw new Error("Remote model enumeration is unsupported for this provider/protocol");
  const place = input.baseUrl === undefined ? placeOf(input.workspace, providerId) : null;
  const own = new URL(defaults.defaultBaseUrl).origin, at = place?.own ? requestAt(providerId, place)! : { origin: endpoint(input.baseUrl ?? own) }, { origin } = at;
  // Address and key of the workspace belong together, so another name of a key does not go there.
  if (place?.own && input.credentialRef !== undefined && input.credentialRef !== place.keyName) throw new Error(keyAtOwnAddress(place));
  const usual = place?.own ? place.keyName : origin === own ? defaults.defaultCredentialRef : null;
  const ref = input.credentialRef === undefined && usual !== null ? credentialRef(usual) : input.credentialRef;
  const secret = ref == null ? null : normalizeCredentialValue(input.credentials.resolve(ref));
  if (secret === null) throw new Error("Model enumeration credential is unavailable");
  const names: string[] = [];
  let pages = 0, complete = false;
  for await (const page of listPages({ workspace: input.workspace, providerId, ...at, list, key: secret, signal: within(input.signal) })) {
    for (const { id } of page.rows) {
      const name = modelId.safeParse(id);
      if (!name.success) throw new Error("invalid model enumeration response");
      if (containsCredential(name.data, secret)) throw new Error("Model enumeration response contains credential material");
      names.push(name.data);
    }
    pages += 1; complete = page.next === null;
  }
  if (!complete) throw new Error("the provider's list has more pages than AMC reads");
  const payload = {
    schemaVersion: 1, providerId, protocol, source: urlAt(at, list.path), retrievedAt: new Date().toISOString(),
    trust: "advisory", coverage: pages === 1 ? "single-response" : "all-pages", modelSupport: "not-probed",
    models: names.map((id) => ({ model: id, contextWindowTokens: null, maxOutputTokens: null, modalities: null, reasoning: null, pricing: null }))
  };
  const result = parseModelDiscoveryResult({ ...payload, digest: sha256Hex(canonicalize(payload)) });
  if (result === null) throw new Error("invalid model enumeration response");
  return result;
}

export interface DiscoveredModelReview {
  readonly expectedDiscoveryDigest: string;
  readonly model: string;
  readonly source: string;
  readonly asOf: string;
  readonly contextWindowTokens?: ModelMetadataSnapshot["contextWindowTokens"];
  readonly maxOutputTokens?: ModelMetadataSnapshot["maxOutputTokens"];
  readonly modalities?: ModelMetadataSnapshot["modalities"];
  readonly reasoning?: ModelMetadataSnapshot["reasoning"];
}

/**
 * Produce one operator-reviewed pin for explicit route configuration. Nothing is installed or trusted automatically;
 * remote claims of limits, modalities, reasoning or prices are never promoted. Existing request signing binds the pin.
 */
export function pinDiscoveredModel(result: unknown, review: DiscoveredModelReview): ModelMetadataSnapshot {
  const discovered = parseModelDiscoveryResult(result);
  if (discovered === null || discovered.digest !== review.expectedDiscoveryDigest) throw new Error("Model discovery digest mismatch");
  if (!discovered.models.some(model => model.model === review.model)) throw new Error("Model is not present in the reviewed discovery result");
  return createReviewedModelMetadataSnapshot({ providerId: discovered.providerId, protocol: discovered.protocol, model: review.model,
    source: review.source, asOf: review.asOf, discoveryDigest: discovered.digest, contextWindowTokens: review.contextWindowTokens ?? null, maxOutputTokens: review.maxOutputTokens ?? null,
    modalities: review.modalities ?? null, reasoning: review.reasoning ?? null });
}

// Public model metadata and discovery share the package entry point.
export { isLoopbackHttp } from "./loopbackHttp.js";
export {
  createModelMetadataSnapshot, createReviewedModelMetadataSnapshot, listModelMetadata,
  parseModelMetadataSnapshot, type ModelMetadataSnapshot
} from "./modelCatalog.js";
