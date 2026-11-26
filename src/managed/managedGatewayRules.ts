/**
 * HP-22 review M4: what the gateway forwards while the organisation floor sets `models.allow`, per provider. The model
 * the floor checks must be the model the upstream uses, so each provider lists its model-call endpoints (the ones whose
 * model is the checked address segment or body `model`), the body keys and request headers its clients may send that
 * choose no model, and the forward proxy refuses model-provider hosts. A provider label this table does not know gets
 * the strict default: the OpenAI and Anthropic style endpoints that read the body `model`, no extra keys, common headers.
 */

interface ProviderRules {
  /** Model-call endpoints, matched (POST only) on the decoded path after the upstream's own base path. */
  readonly endpoints: readonly RegExp[];
  /** Top-level body keys that would otherwise be refused, each with why it chooses no model here. */
  readonly harmlessKeys: Readonly<Record<string, string>>;
  /** Request headers this provider's clients send that choose no model. */
  readonly headers: readonly string[];
}

const OPENAI_STYLE = /^(?:\/v1)?\/(?:chat\/completions|completions|embeddings|responses|moderations|images\/generations|audio\/speech)$/i;
const ANTHROPIC_STYLE = /^(?:\/v1)?\/(?:messages|messages\/count_tokens|complete)$/i;
const OPENAI_HEADERS = ["openai-organization", "openai-project", "openai-beta"];

const DEFAULT_RULES: ProviderRules = { endpoints: [OPENAI_STYLE, ANTHROPIC_STYLE], harmlessKeys: {}, headers: [] };
const OPENAI_RULES: ProviderRules = { endpoints: [OPENAI_STYLE], harmlessKeys: {}, headers: OPENAI_HEADERS };

const RULES: Readonly<Record<string, ProviderRules>> = {
  openai: OPENAI_RULES, xai_grok: OPENAI_RULES, local_openai: OPENAI_RULES,
  anthropic: { endpoints: [ANTHROPIC_STYLE], harmlessKeys: {}, headers: ["anthropic-version", "anthropic-beta", "anthropic-dangerous-direct-browser-access"] },
  openrouter: { endpoints: [/^(?:\/api)?(?:\/v1)?\/(?:chat\/completions|completions|embeddings|responses)$/i], harmlessKeys: {},
    headers: [...OPENAI_HEADERS, "http-referer", "x-title"] },
  gemini: { endpoints: [
    /^\/v1(?:alpha|beta)?\d*\/(?:models|tunedModels)\/[^/:]+:(?:generateContent|streamGenerateContent|countTokens|embedContent)$/i,
    /^\/v1(?:beta1)?\/projects\/[^/]+\/locations\/[^/]+\/(?:publishers\/[^/]+\/models|endpoints)\/[^/:]+:(?:generateContent|streamGenerateContent|countTokens|predict|rawPredict|streamRawPredict)$/i,
    /^\/v1(?:alpha|beta)?\/openai\/chat\/completions$/i], harmlessKeys: {}, headers: ["x-goog-api-client"] },
  bedrock: { endpoints: [/^\/model\/[^/]+\/(?:invoke|invoke-with-response-stream|converse|converse-stream|count-tokens)$/i],
    harmlessKeys: {
      additionalModelRequestFields: "inference settings for the model the address already names",
      additionalModelResponseFieldPaths: "which fields of the named model's reply to return"
    },
    headers: ["x-amz-date", "x-amz-content-sha256", "x-amz-user-agent", "x-amzn-bedrock-trace", "x-amzn-bedrock-guardrailidentifier",
      "x-amzn-bedrock-guardrailversion", "x-amzn-bedrock-performanceconfig-latency"] },
  azure: { endpoints: [/^\/openai\/deployments\/[^/]+\/(?:chat\/completions|completions|embeddings)$/i, /^\/openai\/v1\/(?:chat\/completions|responses|embeddings)$/i],
    harmlessKeys: {}, headers: ["x-ms-client-request-id", "x-ms-useragent"] }
};

const rulesFor = (providerId: string): ProviderRules => RULES[providerId === "azure_openai" ? "azure" : providerId] ?? DEFAULT_RULES;

/** True when `path` (after the upstream's base path) is one of the provider's model-call endpoints, sent as POST. */
export function modelCallEndpoint(providerId: string, method: string, path: string): boolean {
  return method.toUpperCase() === "POST" && rulesFor(providerId).endpoints.some(pattern => pattern.test(path));
}

/** Body keys that can choose a model or a route besides `model`: any other key spelling `model`, and these. */
const ROUTING_KEYS = new Set(["preset", "route", "provider", "extra_body", "engine", "deployment"]);
/** A key that is not plain printable ASCII could fold or normalise into one of these at the upstream, so it is refused too. */
const unplain = (key: string): boolean => /[^\x21-\x7e]/.test(key);
const routing = (key: string): boolean => ROUTING_KEYS.has(key.toLowerCase()) || unplain(key);
const choosesModel = (key: string): boolean => (key !== "model" && /model/i.test(key)) || routing(key);

/**
 * The first body key (as `key` or `wrapper.key`) that could choose the model, or null. A key the provider names harmless
 * passes, and when its value is an object its own keys are read one level down, where even `model` is refused.
 */
export function modelChoosingKey(providerId: string, body: Record<string, unknown>): string | null {
  const harmless = rulesFor(providerId).harmlessKeys;
  for (const [key, value] of Object.entries(body)) {
    if (!Object.hasOwn(harmless, key)) { if (choosesModel(key)) return key; continue; }
    if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
    const inner = Object.keys(value).find(name => /model/i.test(name) || routing(name));
    if (inner !== undefined) return `${key}.${inner}`;
  }
  return null;
}

/** A model value that is a router or an alias (it picks the model itself), or a fallback list a `*` pattern would match. */
export function routerModel(model: string): boolean {
  return /^(?:[^/]*\/)?auto$/i.test(model) || /@preset/i.test(model) || /[,|\s]/.test(model);
}

/** Headers the gateway itself removes or replaces before forwarding (credentials, AMC's own), which pass the list. */
const AMC_HEADERS = ["x-amc-lease", "x-amc-agent-id", "x-amc-workorder-id", "x-amc-client-process", "amc-agent-id",
  "authorization", "x-api-key", "x-goog-api-key", "api-key", "x-openai-key", "x-anthropic-api-key"];
const COMMON_HEADERS = ["host", "content-type", "content-length", "accept", "accept-encoding", "accept-language", "user-agent",
  "idempotency-key", "x-request-id", "traceparent", "tracestate", "cache-control"];
/** Standard hop-by-hop headers: never forwarded under the floor, and dropped silently rather than refused. */
export const HOP_BY_HOP_HEADERS = ["connection", "keep-alive", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade", "expect"];
/** Headers a routing gateway reads to choose the model (Portkey, LiteLLM, Helicone, Martian, Not Diamond). */
const ROUTER_HEADER = /^(?:x-portkey-|x-litellm-|helicone-|x-martian-|x-notdiamond-)/;

/** The first header that is not forwarded to this provider under the floor, and whether it is a known router config. */
export function unlistedHeader(providerId: string, headerNames: readonly string[]): { readonly name: string; readonly router: boolean } | null {
  const listed = new Set([...AMC_HEADERS, ...COMMON_HEADERS, ...HOP_BY_HOP_HEADERS, ...rulesFor(providerId).headers]);
  for (const raw of headerNames) {
    const name = raw.toLowerCase();
    if (ROUTER_HEADER.test(name)) return { name, router: true };
    if (!listed.has(name) && !name.startsWith("x-stainless-")) return { name, router: false };
  }
  return null;
}

/** Hosts of model providers the forward proxy refuses while `models.allow` is set (beside the floor's own origins). */
const PROVIDER_HOSTS = new Set(["api.openai.com", "api.anthropic.com", "openrouter.ai", "generativelanguage.googleapis.com", "aiplatform.googleapis.com",
  "api.x.ai", "api.mistral.ai", "api.groq.com", "api.deepseek.com", "api.together.xyz", "api.fireworks.ai", "api.cohere.com", "api.cohere.ai",
  "api.perplexity.ai"]);
const PROVIDER_HOST_PATTERNS = [/\.openai\.azure\.com$/, /\.services\.ai\.azure\.com$/, /\.cognitiveservices\.azure\.com$/, /-aiplatform\.googleapis\.com$/,
  /^bedrock(?:-[a-z-]+)?\.[a-z0-9-]+\.amazonaws\.com$/];

/** The host as compared: lower case, without a trailing dot or IPv6 brackets. */
export const normalHost = (host: string): string => host.toLowerCase().replace(/\.$/, "").replace(/^\[(.*)\]$/, "$1");

/** True for a known model-provider host or the host of one of `origins`. */
export function providerHost(host: string, origins: readonly string[]): boolean {
  const name = normalHost(host);
  return PROVIDER_HOSTS.has(name) || PROVIDER_HOST_PATTERNS.some(pattern => pattern.test(name))
    || origins.some(origin => { try { return normalHost(new URL(origin).hostname) === name; } catch { return false; } });
}

/**
 * True when the request path is in plain form: no escaped `/`, backslash or `.`, no empty segment, no `.` or `..` segment, and
 * it reads the same after decoding and encoding again. The upstream receives these bytes, so a path that a server could
 * read differently from the decoded form the floor checks is refused, not reinterpreted.
 */
export function plainPath(raw: string): boolean {
  if (/%(?:2f|5c|2e)|\/\/|\/\.\.?(?:\/|$)/i.test(raw)) return false;
  try { return encodeURI(decodeURIComponent(raw)) === raw; } catch { return false; }
}

/** True when `path` is `prefix` or below it (on a segment boundary). */
export function underPrefix(path: string, prefixes: readonly string[]): boolean {
  return prefixes.some(prefix => path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`));
}
