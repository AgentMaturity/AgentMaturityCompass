import { policyParser } from "../config/policyParser.js";
import { readFileSync, unlinkSync } from "node:fs";
import { isIP } from "node:net";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { captureGatewayConfigPair, captureGatewayConfigPairForAsync, verifyRawConfigSignature, withConfigSignaturePairLock, type ConfigSignaturePairOptions } from "../config/configSignaturePair.js";
import { captureOrgPairs, orgPairBytes } from "../org/preparedOrgPairs.js";
import { assertOwnerMode } from "../mode/mode.js";
import { isCredentialValuePresent } from "../credentials/credentialValue.js";
import { ensureDir, pathExists, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { assertStartingFile } from "../utils/startingFile.js";
import { canonicalize } from "../utils/json.js";

const authSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("bearer_env"), env: z.string().min(1) }),
  z.object({ type: z.literal("header_env"), header: z.string().min(1), env: z.string().min(1) }),
  z.object({ type: z.literal("query_env"), param: z.string().min(1), env: z.string().min(1) }),
  z.object({ type: z.literal("none") })
]);

const upstreamSchema = z.object({
  baseUrl: z.string().min(1),
  auth: authSchema,
  allowLocalhost: z.boolean().optional(),
  /** Non-public IP literals this upstream may resolve to (P1-66), e.g. a private endpoint reached by name; any other non-public address is refused. Honoured only while gateway.yaml is validly signed. */
  allowNonPublicAddresses: z.array(z.string().refine((value) => isIP(value) !== 0, "must be an IP literal")).optional(),
  providerId: z.string().optional()
});

const routeSchema = z.object({
  prefix: z.string().startsWith("/"),
  upstream: z.string().min(1),
  stripPrefix: z.boolean().default(true),
  openaiCompatible: z.boolean().default(false),
  agentId: z.string().optional(),
  /** Top-level JSON request fields refused with 403 (absent means none), e.g. ["dsh_session_log"]. Every route to the same upstream enforces the union. */
  refuseRequestFields: z.array(z.string().min(1)).optional()
});

const proxySchema = z.object({
  enabled: z.boolean().default(false),
  port: z.number().int().min(1).max(65535).default(3211),
  allowlistHosts: z.array(z.string()).default([]),
  denyByDefault: z.boolean().default(true)
});

export const gatewayConfigSchema = z.object({
  listen: z.object({
    host: z.string().min(1).default("127.0.0.1"),
    port: z.number().int().min(0).max(65535).default(3210)
  }),
  redaction: z.object({
    headerKeysDenylist: z.array(z.string()).default(["authorization", "x-api-key", "api-key", "x-openai-key", "x-amc-lease", "x-goog-api-key", "x-anthropic-api-key", "cookie", "set-cookie"]),
    jsonPathsDenylist: z.array(z.string()).default(["$.api_key", "$.key"]),
    textRegexDenylist: z
      .array(z.string())
      .default(["(?i)sk-[A-Za-z0-9_-]{10,}", "(?i)bearer\\s+[A-Za-z0-9._-]{10,}"])
  }),
  upstreams: z.record(z.string(), upstreamSchema),
  routes: z.array(routeSchema).min(1),
  lease: z
    .object({
      allowQueryCarrier: z.boolean().default(false)
    })
    .default({
      allowQueryCarrier: false
    }),
  streamPassthrough: z.boolean().default(false),
  proxy: proxySchema.default({
    enabled: false,
    port: 3211,
    allowlistHosts: [],
    denyByDefault: true
  })
});

export type GatewayConfig = z.infer<typeof gatewayConfigSchema>;

const gatewaySigSchema = z.object({
  configSha256: z.string().length(64),
  signature: z.string().min(1),
  signedTs: z.number(),
  signer: z.literal("auditor")
});

function gatewayPaths(workspace: string): { configPath: string; sigPath: string } {
  const configPath = join(workspace, ".amc", "gateway.yaml");
  return {
    configPath,
    sigPath: `${configPath}.sig`
  };
}

function expandEnvTemplate(input: string, env: NodeJS.ProcessEnv = process.env): string {
  return input.replace(/\$\{([A-Z0-9_]+)(:-([^}]*))?\}/gi, (_all, key: string, _fallback: string | undefined, defaultValue: string | undefined) => {
    const value = env[key];
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
    return defaultValue ?? "";
  });
}

function cloneConfig(config: GatewayConfig): GatewayConfig {
  return JSON.parse(JSON.stringify(config)) as GatewayConfig;
}

export function resolveGatewayConfigEnv(config: GatewayConfig, env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const cloned = cloneConfig(config);
  for (const upstream of Object.values(cloned.upstreams)) {
    upstream.baseUrl = expandEnvTemplate(upstream.baseUrl, env);
  }
  return cloned;
}

export function defaultGatewayConfig(): GatewayConfig {
  return gatewayConfigSchema.parse({
    listen: {
      host: "127.0.0.1",
      port: 3210
    },
    redaction: {
      headerKeysDenylist: ["authorization", "x-api-key", "api-key", "x-openai-key", "x-amc-lease", "x-goog-api-key", "x-anthropic-api-key", "cookie", "set-cookie"],
      jsonPathsDenylist: ["$.api_key", "$.key"],
      textRegexDenylist: ["(?i)sk-[A-Za-z0-9_-]{10,}", "(?i)bearer\\s+[A-Za-z0-9._-]{10,}"]
    },
    upstreams: {
      openai: {
        baseUrl: "${OPENAI_BASE_URL:-https://api.openai.com}",
        auth: { type: "bearer_env", env: "OPENAI_API_KEY" },
        providerId: "openai"
      },
      xai_grok: {
        baseUrl: "${XAI_BASE_URL}",
        auth: { type: "bearer_env", env: "XAI_API_KEY" },
        providerId: "xai_grok"
      },
      anthropic: {
        baseUrl: "${ANTHROPIC_BASE_URL:-https://api.anthropic.com}",
        auth: { type: "header_env", header: "x-api-key", env: "ANTHROPIC_API_KEY" },
        providerId: "anthropic"
      },
      gemini: {
        baseUrl: "${GEMINI_BASE_URL}",
        auth: { type: "query_env", param: "key", env: "GEMINI_API_KEY" },
        providerId: "gemini"
      },
      openrouter: {
        baseUrl: "${OPENROUTER_BASE_URL:-https://openrouter.ai}",
        auth: { type: "bearer_env", env: "OPENROUTER_API_KEY" },
        providerId: "openrouter"
      },
      local_openai: {
        baseUrl: "${LOCAL_OPENAI_BASE_URL:-http://127.0.0.1:8000}",
        auth: { type: "none" },
        allowLocalhost: true,
        providerId: "local_openai"
      }
    },
    routes: [
      { prefix: "/openai", upstream: "openai", stripPrefix: true, openaiCompatible: true },
      { prefix: "/grok", upstream: "xai_grok", stripPrefix: true, openaiCompatible: true },
      { prefix: "/anthropic", upstream: "anthropic", stripPrefix: true, openaiCompatible: false },
      { prefix: "/gemini", upstream: "gemini", stripPrefix: true, openaiCompatible: false },
      { prefix: "/openrouter", upstream: "openrouter", stripPrefix: true, openaiCompatible: true },
      { prefix: "/local", upstream: "local_openai", stripPrefix: true, openaiCompatible: true }
    ],
    lease: {
      allowQueryCarrier: false
    },
    streamPassthrough: false,
    proxy: {
      enabled: true,
      port: 3211,
      allowlistHosts: [
        "api.openai.com",
        "api.anthropic.com",
        "openrouter.ai",
        "generativelanguage.googleapis.com"
      ],
      denyByDefault: true
    }
  });
}

export function presetGatewayConfigForProvider(provider: string): GatewayConfig {
  const base = defaultGatewayConfig();
  const requireUpstream = (key: string) => {
    const upstream = base.upstreams[key];
    if (!upstream) {
      throw new Error(`Missing default upstream template: ${key}`);
    }
    return upstream;
  };
  const single = (prefix: string, upstreamId: string, openaiCompatible: boolean): GatewayConfig => {
    return gatewayConfigSchema.parse({
      ...base,
      upstreams: {
        [upstreamId]: base.upstreams[upstreamId]
      },
      routes: [{ prefix, upstream: upstreamId, stripPrefix: true, openaiCompatible }]
      ,
      streamPassthrough: false
    });
  };

  if (provider === "OpenAI") {
    return single("/openai", "openai", true);
  } else if (provider === "xAI Grok") {
    return single("/grok", "xai_grok", true);
  } else if (provider === "Anthropic") {
    return single("/anthropic", "anthropic", false);
  } else if (provider === "Gemini") {
    return single("/gemini", "gemini", false);
  } else if (provider === "OpenRouter") {
    return single("/openrouter", "openrouter", true);
  } else if (provider === "Local OpenAI-compatible (vLLM/LM Studio/etc)") {
    return single("/local", "local_openai", true);
  } else if (provider === "Azure OpenAI") {
    return gatewayConfigSchema.parse({
      ...base,
      upstreams: {
        azure_openai: {
          baseUrl: "${AZURE_OPENAI_BASE_URL}",
          auth: { type: "header_env", header: "api-key", env: "AZURE_OPENAI_API_KEY" },
          providerId: "azure_openai"
        }
      },
      routes: [{ prefix: "/azure-openai", upstream: "azure_openai", stripPrefix: true, openaiCompatible: true }]
      ,
      streamPassthrough: false
    });
  } else if (provider === "Groq") {
    return gatewayConfigSchema.parse({
      ...base,
      upstreams: {
        groq: {
          baseUrl: "${GROQ_BASE_URL}",
          auth: { type: "bearer_env", env: "GROQ_API_KEY" },
          providerId: "groq"
        }
      },
      routes: [{ prefix: "/groq", upstream: "groq", stripPrefix: true, openaiCompatible: true }]
      ,
      streamPassthrough: false
    });
  } else if (provider === "Mistral") {
    return gatewayConfigSchema.parse({
      ...base,
      upstreams: {
        mistral: {
          baseUrl: "${MISTRAL_BASE_URL}",
          auth: { type: "bearer_env", env: "MISTRAL_API_KEY" },
          providerId: "mistral"
        }
      },
      routes: [{ prefix: "/mistral", upstream: "mistral", stripPrefix: true, openaiCompatible: true }]
      ,
      streamPassthrough: false
    });
  } else if (provider === "Cohere") {
    return gatewayConfigSchema.parse({
      ...base,
      upstreams: {
        cohere: {
          baseUrl: "${COHERE_BASE_URL}",
          auth: { type: "bearer_env", env: "COHERE_API_KEY" },
          providerId: "cohere"
        }
      },
      routes: [{ prefix: "/cohere", upstream: "cohere", stripPrefix: true, openaiCompatible: false }]
      ,
      streamPassthrough: false
    });
  } else if (provider === "Together AI") {
    return gatewayConfigSchema.parse({
      ...base,
      upstreams: {
        together: {
          baseUrl: "${TOGETHER_BASE_URL}",
          auth: { type: "bearer_env", env: "TOGETHER_API_KEY" },
          providerId: "together"
        }
      },
      routes: [{ prefix: "/together", upstream: "together", stripPrefix: true, openaiCompatible: true }]
      ,
      streamPassthrough: false
    });
  } else if (provider === "Fireworks") {
    return gatewayConfigSchema.parse({
      ...base,
      upstreams: {
        fireworks: {
          baseUrl: "${FIREWORKS_BASE_URL}",
          auth: { type: "bearer_env", env: "FIREWORKS_API_KEY" },
          providerId: "fireworks"
        }
      },
      routes: [{ prefix: "/fireworks", upstream: "fireworks", stripPrefix: true, openaiCompatible: true }]
      ,
      streamPassthrough: false
    });
  } else if (provider === "Perplexity") {
    return gatewayConfigSchema.parse({
      ...base,
      upstreams: {
        perplexity: {
          baseUrl: "${PERPLEXITY_BASE_URL}",
          auth: { type: "bearer_env", env: "PERPLEXITY_API_KEY" },
          providerId: "perplexity"
        }
      },
      routes: [{ prefix: "/perplexity", upstream: "perplexity", stripPrefix: true, openaiCompatible: true }]
      ,
      streamPassthrough: false
    });
  } else if (provider === "DeepSeek") {
    return gatewayConfigSchema.parse({
      ...base,
      upstreams: {
        deepseek: {
          baseUrl: "${DEEPSEEK_BASE_URL}",
          auth: { type: "bearer_env", env: "DEEPSEEK_API_KEY" },
          providerId: "deepseek"
        }
      },
      routes: [{ prefix: "/deepseek", upstream: "deepseek", stripPrefix: true, openaiCompatible: true }]
      ,
      streamPassthrough: false
    });
  } else if (provider === "Qwen") {
    return gatewayConfigSchema.parse({
      ...base,
      upstreams: {
        qwen: {
          baseUrl: "${QWEN_BASE_URL}",
          auth: { type: "bearer_env", env: "QWEN_API_KEY" },
          providerId: "qwen"
        }
      },
      routes: [{ prefix: "/qwen", upstream: "qwen", stripPrefix: true, openaiCompatible: true }]
      ,
      streamPassthrough: false
    });
  }

  return gatewayConfigSchema.parse({
    ...base,
    upstreams: { openai: requireUpstream("openai") },
    routes: [{ prefix: "/openai", upstream: "openai", stripPrefix: true, openaiCompatible: true }]
    ,
    streamPassthrough: false
  });
}

export function saveGatewayConfig(workspace: string, config: GatewayConfig, explicitPath?: string): string {
  const targetPath = explicitPath ? resolve(workspace, explicitPath) : gatewayPaths(workspace).configPath;
  const bytes = Buffer.from(YAML.stringify(config)), sigPath = `${targetPath}.sig`;
  return withConfigSignaturePairLock(workspace, () => {
    captureOrgPairs([targetPath]); // Retained unsigned save/invalidate writer joins the same target protocol.
    ensureDir(join(workspace, ".amc")); writeFileAtomic(targetPath, bytes, 0o644);
    if (pathExists(sigPath)) unlinkSync(sigPath);
    return targetPath;
  });
}

const parseGateway = policyParser(gatewayConfigSchema);

function loadGatewayConfigFromPath(configPath: string): GatewayConfig {
  if (!pathExists(configPath)) {
    throw new Error(`Gateway config not found: ${configPath}`);
  }
  return parseGateway(configPath, readFileSync(configPath));
}

export function loadGatewayConfig(workspace: string, explicitPath?: string): GatewayConfig {
  const path = explicitPath ? resolve(workspace, explicitPath) : gatewayPaths(workspace).configPath;
  return loadGatewayConfigFromPath(path);
}

export function signGatewayConfig(workspace: string, explicitPath?: string): string {
  const targetPath = explicitPath ? resolve(workspace, explicitPath) : gatewayPaths(workspace).configPath;
  if (!pathExists(targetPath)) throw new Error(`Cannot sign missing gateway config: ${targetPath}`);
  return captureGatewayConfigPair(workspace, targetPath).publishSync().sigPath;
}
/** Internal actual raw gateway preparation; no kind, key or provider override. */
export function prepareGatewayConfigPair(workspace: string, replacement?: Uint8Array,
  options: ConfigSignaturePairOptions & { explicitPath?: string } = {}) {
  const targetPath = options.explicitPath ? resolve(workspace, options.explicitPath) : gatewayPaths(workspace).configPath;
  return captureGatewayConfigPairForAsync(workspace, targetPath, replacement, options).prepare();
}
export async function signGatewayConfigAsync(workspace: string, explicitPath?: string): Promise<string> {
  const targetPath = explicitPath ? resolve(workspace, explicitPath) : gatewayPaths(workspace).configPath;
  if (!pathExists(targetPath)) throw new Error(`Cannot sign missing gateway config: ${targetPath}`);
  return (await prepareGatewayConfigPair(workspace, undefined, { explicitPath })).publish().sigPath;
}

export function verifyGatewayConfigSignature(
  workspace: string,
  explicitPath?: string,
  onVerified?: (config: GatewayConfig) => void
): { valid: boolean; signatureExists: boolean; reason: string | null; configPath: string; sigPath: string } {
  const defaults = gatewayPaths(workspace);
  const configPath = explicitPath ? resolve(workspace, explicitPath) : defaults.configPath;
  const sigPath = explicitPath ? `${resolve(workspace, explicitPath)}.sig` : defaults.sigPath;

  if (!pathExists(configPath)) {
    return { valid: false, signatureExists: false, reason: "gateway config missing", configPath, sigPath };
  }

  if (!pathExists(sigPath)) {
    return { valid: false, signatureExists: false, reason: "gateway config signature missing", configPath, sigPath };
  }

  try {
    const pair = captureOrgPairs([configPath]), body = orgPairBytes(pair, configPath), sidecar = orgPairBytes(pair, sigPath);
    if (body === null || sidecar === null) throw new Error("gateway pair changed while reading");
    const value: unknown = JSON.parse(sidecar.toString("utf8"));
    if (value !== null && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, "envelope")) throw new Error("raw gateway signature does not carry an envelope");
    const sigPayload = gatewaySigSchema.parse(value), raw = body;
    const digest = sha256Hex(raw);

    if (digest !== sigPayload.configSha256) {
      return { valid: false, signatureExists: true, reason: "config digest mismatch", configPath, sigPath };
    }

    const ok = verifyRawConfigSignature(workspace, digest, sigPayload.signature);
    if (ok && onVerified) onVerified(gatewayConfigSchema.parse(YAML.parse(body.toString("utf8"))));
    return {
      valid: ok,
      signatureExists: true,
      reason: ok ? null : "signature verification failed",
      configPath,
      sigPath
    };
  } catch (error) {
    return {
      valid: false,
      signatureExists: true,
      reason: `invalid signature file: ${String(error)}`,
      configPath,
      sigPath
    };
  }
}

/** A valid status can only describe the config parsed from the verified bytes.
 * For unsigned local setups retain the existing untrusted mode and policy checks. */
export function gatewayConfigSnapshot(workspace: string, explicitPath?: string) {
  let snapshot: GatewayConfig | undefined;
  const signature = verifyGatewayConfigSignature(workspace, explicitPath, config => { snapshot = config; });
  if (signature.valid && !snapshot) throw new Error("Verified gateway settings unavailable.");
  return { signature, config: snapshot ?? loadGatewayConfig(workspace, explicitPath) };
}



/** What `amc gateway init` writes for the chosen provider. A file with settings of the owner is refused. */
export function startingGatewayConfig(workspace: string, config: GatewayConfig = defaultGatewayConfig()): Buffer {
  const bytes = Buffer.from(YAML.stringify(gatewayConfigSchema.parse(config)));
  assertStartingFile(workspace, gatewayPaths(workspace).configPath, bytes, "amc fix-signatures");
  return bytes;
}

export function initGatewayConfig(workspace: string, config?: GatewayConfig): { configPath: string; sigPath: string } {
  assertOwnerMode(workspace, "gateway init");
  const bytes = config === undefined ? startingGatewayConfig(workspace) : Buffer.from(YAML.stringify(gatewayConfigSchema.parse(config)));
  const pair = captureGatewayConfigPair(workspace, gatewayPaths(workspace).configPath, bytes,
    { beforePublish() { assertOwnerMode(workspace, "gateway init"); } }).publishSync();
  return { configPath: pair.path, sigPath: pair.sigPath };
}
/** `starting` says that `config` is what the owner chose for a first file, not a change to the file that is there. */
export async function initGatewayConfigAsync(workspace: string, config?: GatewayConfig, starting = config === undefined): Promise<{ configPath: string; sigPath: string }> {
  assertOwnerMode(workspace, "gateway init");
  const bytes = starting ? startingGatewayConfig(workspace, config) : Buffer.from(YAML.stringify(gatewayConfigSchema.parse(config)));
  const pair = (await prepareGatewayConfigPair(workspace, bytes,
    { beforePublish() { assertOwnerMode(workspace, "gateway init"); } })).publish();
  return { configPath: pair.path, sigPath: pair.sigPath };
}
/** Maintained bind-agent RMW uses exactly the captured source body through Sign and destination CAS. */
export async function bindGatewayAgentAsync(workspace: string, routePrefix: string, agentId: string, explicitPath?: string): Promise<{ configPath: string; sigPath: string }> {
  assertOwnerMode(workspace, "gateway bind-agent");
  const file = explicitPath ? resolve(workspace, explicitPath) : gatewayPaths(workspace).configPath, previous = captureOrgPairs([file]);
  const body = orgPairBytes(previous, file);
  if (body === null) throw new Error(`Gateway config not found: ${file}`);
  const next = bindAgentRoute(gatewayConfigSchema.parse(YAML.parse(body.toString("utf8")) as unknown), routePrefix, agentId);
  const result = (await prepareGatewayConfigPair(workspace, Buffer.from(YAML.stringify(next)), { explicitPath, previous,
    beforePublish() { assertOwnerMode(workspace, "gateway bind-agent"); } })).publish();
  return { configPath: result.path, sigPath: result.sigPath };
}

/**
 * The auth references the *inherited environment* does not supply.
 *
 * Deliberately environment-only, and deliberately narrower than it looks. Since
 * P3.0 the gateway resolves these references through the credentials seam —
 * environment, then the AMC-owned store, then the project and user `.env` files
 * — so a reference this function reports as missing may well be configured and
 * about to be used. Callers that have a store must ask it instead
 * (`missingUpstreamAuthRefs` in ./upstreamAuth.ts); this one exists for callers
 * that do not, such as workspace status output, which must not construct and
 * permission-check a credentials store as a side effect of printing a report.
 *
 * The empty-is-absent rule is shared with the seam rather than restated, so a
 * blank `OPENAI_API_KEY=` is missing here exactly as it is everywhere else.
 */
export function extractMissingAuthEnvVars(config: GatewayConfig, env: NodeJS.ProcessEnv = process.env): string[] {
  const missing = new Set<string>();
  for (const upstream of Object.values(config.upstreams)) {
    const auth = upstream.auth;
    if (auth.type === "none") {
      continue;
    }

    if (!isCredentialValuePresent(env[auth.env])) {
      missing.add(auth.env);
    }
  }
  return [...missing].sort();
}

export function routeBaseUrls(config: GatewayConfig): Array<{
  prefix: string;
  upstream: string;
  baseUrl: string;
  openaiCompatible: boolean;
  agentId?: string;
}> {
  return config.routes.map((route) => ({
    prefix: route.prefix,
    upstream: route.upstream,
    baseUrl: config.upstreams[route.upstream]?.baseUrl ?? "",
    openaiCompatible: route.openaiCompatible,
    agentId: route.agentId
  }));
}

export function bindAgentRoute(config: GatewayConfig, routePrefix: string, agentId: string): GatewayConfig {
  const next = cloneConfig(config);
  const route = next.routes.find((item) => item.prefix === routePrefix);
  if (!route) {
    throw new Error(`Gateway route not found: ${routePrefix}`);
  }
  route.agentId = agentId;
  return gatewayConfigSchema.parse(next);
}
