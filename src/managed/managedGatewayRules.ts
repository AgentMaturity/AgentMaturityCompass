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
    /^\/v1(?:alpha|beta)?\/openai\/chat\/completions$/i], harmlessKeys: {}, headers: ["x-goog-api-client", "x-goog-user-project"] },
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

const rulesKey = (providerId: string): string => providerId === "azure_openai" ? "azure" : providerId;
const rulesFor = (providerId: string): ProviderRules => RULES[rulesKey(providerId)] ?? DEFAULT_RULES;

/** True when `path` is a model-call endpoint shape for any provider (any case): such a path is never exempt by prefix. */
export function modelCallEndpointAnyProvider(path: string): boolean {
  return [DEFAULT_RULES, ...Object.values(RULES)].some(rules => rules.endpoints.some(pattern => pattern.test(path)));
}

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
  "idempotency-key", "x-request-id", "traceparent", "tracestate", "cache-control",
  // Node's built-in fetch sends this fetch-metadata header on every request.
  "sec-fetch-mode",
  // The official SDKs' own telemetry headers, by exact name.
  "x-stainless-lang", "x-stainless-package-version", "x-stainless-os", "x-stainless-arch", "x-stainless-runtime", "x-stainless-runtime-version",
  "x-stainless-retry-count", "x-stainless-timeout", "x-stainless-async", "x-stainless-helper-method", "x-stainless-poll-helper",
  "x-stainless-custom-poll-interval", "x-stainless-helper"];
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
    if (!listed.has(name)) return { name, router: false };
  }
  return null;
}

/** Hosts of model providers the forward proxy refuses while `models.allow` is set (beside the floor's own origins). */
const PROVIDER_HOSTS = new Set(["api.openai.com", "api.anthropic.com", "openrouter.ai", "generativelanguage.googleapis.com", "aiplatform.googleapis.com",
  "api.grok.com", "api.x.ai", "api.mistral.ai", "api.groq.com", "api.deepseek.com", "api.together.xyz", "api.fireworks.ai", "api.cohere.com", "api.cohere.ai",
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

/** The only bytes a forwarded path may hold under the floor: no `%`, `;`, `,`, `=`, sub-delimiters or empty segment. */
const PLAIN_PATH = /^(?:\/[A-Za-z0-9._~@:-]+)+$/;
const MAX_PATH_LENGTH = 1024;
/** A query key an upstream could choose the model by. Azure's `api-version` is kept: it chooses the API, not the model. */
const QUERY_MODEL = /model|deployment|engine|alias/i;
/** Plain form on raw bytes: the allowed characters only, bounded, no `.` or `..` segment and no segment ending in a dot. */
function plainForm(path: string): boolean {
  return path.length <= MAX_PATH_LENGTH && PLAIN_PATH.test(path)
    && !path.split("/").slice(1).some(segment => segment === "." || segment === ".." || segment.endsWith("."));
}
/** Bedrock model ids carry a version after a colon (`...-v1:0`), so its model segment is the one place a colon may sit mid-path. */
const BEDROCK_MODEL_PATH = /^\/model\/[^/]+\/[a-z-]+$/;
/**
 * The AWS SDK escapes that colon as `%3A` (its path-label encoding), so for Bedrock alone the model segment may carry
 * `%3A`, read as the `:` Bedrock reads it as. This is the one escape the floor accepts, and only there.
 */
const BEDROCK_ESCAPED_COLON = /^(.*\/model\/)([^/]+)(\/[a-z-]+)$/;
const bedrockForm = (providerId: string, path: string): string => rulesKey(providerId) !== "bedrock" ? path
  : path.replace(BEDROCK_ESCAPED_COLON, (_all, head: string, model: string, tail: string) => `${head}${model.replace(/%3a/gi, ":")}${tail}`);

/**
 * Review M4 (allow-list, not deny-list): the address the gateway is about to send, accepted only in strict plain form:
 * the parsed path holds only letters, digits and `. _ ~ @ : -` per segment, no segment is `.` or `..` or ends with a dot,
 * a colon sits only in the last segment (Gemini's `:verb`) or in Bedrock's model segment, at most 1024 bytes; and no
 * query key names a model, deployment, engine or alias. Returns the path after the upstream's base path and the full
 * path, or why it is refused. The parser has already resolved dot segments; the gateway sends this same parsed address.
 */
export function gatewayTarget(providerId: string, url: string, basePath: string, rawRequestPath?: string): { readonly path: string; readonly full: string } | "not-plain" | "query" {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return "not-plain"; }
  // The address as written must already be the parsed one: a parser that resolved `..`, `;` tricks or escapes differently
  // from the upstream's own would otherwise decide what is checked. The client's own request path is held to the same.
  const written = url.replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]*/, "").split(/[?#]/)[0]!;
  if (written !== parsed.pathname) return "not-plain";
  const full = bedrockForm(providerId, parsed.pathname);
  if (!plainForm(full) || (rawRequestPath !== undefined && !plainForm(bedrockForm(providerId, rawRequestPath.split(/[?#]/)[0]!)))) return "not-plain";
  const base = basePath.replace(/\/+$/, "");
  const path = base !== "" && full.startsWith(`${base}/`) ? full.slice(base.length) : full;
  const inner = path.split("/").slice(0, -1).join("/");
  if (inner.includes(":") && !(rulesKey(providerId) === "bedrock" && BEDROCK_MODEL_PATH.test(path))) return "not-plain";
  if ([...parsed.searchParams.keys()].some(key => QUERY_MODEL.test(key))) return "query";
  return { path, full };
}

/** True when `path` is `prefix` or below it (on a segment boundary). */
export function underPrefix(path: string, prefixes: readonly string[]): boolean {
  return prefixes.some(prefix => path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`));
}
