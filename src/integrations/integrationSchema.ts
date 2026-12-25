import { X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import { z } from "zod";
import { canonicalHost, isNonPublicAddress } from "../enforce/egressAllowlist.js";
import { redactSecrets } from "../shield/redaction/redactSecrets.js";

export const webhookRetryPolicySchema = z.object({
  maxAttempts: z.number().int().min(1).max(20).optional(),
  initialBackoffMs: z.number().int().min(1).max(60_000).optional(),
  maxBackoffMs: z.number().int().min(1).max(300_000).optional(),
  jitterFactor: z.number().min(0).max(1).optional(),
  timeoutMs: z.number().int().min(50).max(120_000).optional()
});

export const integrationDeliveryPolicySchema = z.object({
  ordered: z.boolean().default(true),
  recordDeadLetters: z.boolean().default(true),
  maxRounds: z.number().int().min(1).max(20).default(3),
  retry: webhookRetryPolicySchema.default({})
});

export const webhookIntegrationChannelSchema = z.object({
  id: z.string().min(1),
  type: z.literal("webhook"),
  url: z.string().url(),
  secretRef: z.string().startsWith("vault:"),
  enabled: z.boolean(),
  delivery: integrationDeliveryPolicySchema.optional()
});

export const slackWebhookIntegrationChannelSchema = z.object({
  id: z.string().min(1),
  type: z.literal("slack_webhook"),
  webhookUrlRef: z.string().startsWith("vault:"),
  channel: z.string().min(1).optional(),
  enabled: z.boolean(),
  delivery: integrationDeliveryPolicySchema.optional()
});

const publicHttpsEndpoint = z.string().max(2048).refine(value => {
  if (!value.startsWith("https://") || /[\s\\?#%]/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password && redactSecrets(value, () => "").findings.length === 0;
}, "Use an HTTPS URL without credentials, a query, or a fragment.");
const publicHttpsOrigin = publicHttpsEndpoint.refine(value => URL.canParse(value) && new URL(value).pathname === "/",
  "Use the HTTPS origin without a path.");
export const CONNECTOR_SECRET_REF_GUIDANCE = "Use a vault reference at vault:integrations/<channel-id>/<name>.";
const connectorId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function isConnectorSecretRef(channelId: string, ref: string): boolean {
  const prefix = `vault:integrations/${channelId}/`;
  return connectorId.test(channelId) && ref.length <= 256 && ref.startsWith(prefix)
    && ref.slice(prefix.length).split("/").every(segment => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(segment));
}

export function isConnectorDestination(url: URL, port?: number): boolean {
  if (Number(url.port || 443) !== (port ?? 443)) return false;
  const host = canonicalHost(url.hostname).replace(/\.$/, "");
  if (isIP(host) !== 0) return !isNonPublicAddress(host);
  return host !== "localhost" && host !== "localhost.localdomain" && !host.endsWith(".localhost")
    && !host.endsWith(".local") && host !== "metadata.google.internal" && host !== "instance-data";
}

const organizationCa = z.string().max(16 * 1024).refine(pem => {
  if (!/^-----BEGIN CERTIFICATE-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END CERTIFICATE-----\r?\n?$/.test(pem)) return false;
  try { return new X509Certificate(pem).ca; } catch { return false; }
}, "Use one public PEM certificate for the organization's certificate authority.");
const connectorFields = {
  id: z.string().regex(connectorId),
  url: publicHttpsOrigin,
  linkBaseUrl: publicHttpsEndpoint,
  secretRef: z.string(),
  port: z.number().int().min(1).max(65535).optional(),
  ca: organizationCa.optional(),
  enabled: z.boolean(),
  delivery: integrationDeliveryPolicySchema.optional()
};

export const connectorChannelSchema = z.discriminatedUnion("type", [
  z.object({ ...connectorFields, type: z.literal("jira"), projectKey: z.string().regex(/^[A-Z][A-Z0-9_]{1,9}$/),
    issueTypeId: z.string().regex(/^[0-9]{1,12}$/) }).strict(),
  z.object({ ...connectorFields, type: z.literal("servicenow") }).strict(),
  z.object({ ...connectorFields, type: z.literal("teams"), linkBaseUrl: publicHttpsEndpoint.optional() }).strict(),
  z.object({ ...connectorFields, type: z.literal("slack"), linkBaseUrl: publicHttpsEndpoint.optional() }).strict(),
  z.object({ ...connectorFields, type: z.literal("web"), linkBaseUrl: publicHttpsEndpoint.optional() }).strict(),
  z.object({ ...connectorFields, type: z.literal("splunk_hec") }).strict(),
  z.object({ ...connectorFields, type: z.literal("https_json"), url: publicHttpsEndpoint }).strict()
]).superRefine((channel, ctx) => {
  if (!isConnectorSecretRef(channel.id, channel.secretRef)) {
    ctx.addIssue({ code: "custom", path: ["secretRef"], message: CONNECTOR_SECRET_REF_GUIDANCE });
  }
  if (URL.canParse(channel.url) && !isConnectorDestination(new URL(channel.url), channel.port)) {
    ctx.addIssue({ code: "custom", path: ["url"], message: "Use a public HTTPS destination and sign its port if it differs from 443." });
  }
});

export type ConnectorChannel = z.infer<typeof connectorChannelSchema>;

/** The kinds whose whole address is the credential. Only its origin is signed and shown; the address stands in the key store. */
export const PRIVATE_ADDRESSES = ["teams", "slack", "web"] as const;
export type PrivateAddress = typeof PRIVATE_ADDRESSES[number];
export const hasPrivateAddress = (type: string): type is PrivateAddress => (PRIVATE_ADDRESSES as readonly string[]).includes(type);

export const integrationChannelSchema = z.union([
  webhookIntegrationChannelSchema,
  slackWebhookIntegrationChannelSchema,
  connectorChannelSchema
]);

export const integrationsConfigSchema = z.object({
  integrations: z.object({
    version: z.literal(1),
    retiredChannelIds: z.array(z.string().regex(connectorId)).optional(),
    noticeSince: z.record(z.string(), z.record(z.string(), z.number().int().nonnegative())).optional(),
    connectorGeneration: z.number().int().positive().safe().optional(),
    channels: z.array(integrationChannelSchema).min(1),
    defaults: z
      .object({
        delivery: integrationDeliveryPolicySchema.default({
          ordered: true,
          recordDeadLetters: true,
          maxRounds: 3,
          retry: {
            maxAttempts: 5,
            initialBackoffMs: 250,
            maxBackoffMs: 10_000,
            jitterFactor: 0.2,
            timeoutMs: 10_000
          }
        })
      })
      .default({
        delivery: {
          ordered: true,
          recordDeadLetters: true,
          maxRounds: 3,
          retry: {
            maxAttempts: 5,
            initialBackoffMs: 250,
            maxBackoffMs: 10_000,
            jitterFactor: 0.2,
            timeoutMs: 10_000
          }
        }
      }),
    routing: z.record(z.string().min(1), z.array(z.string().min(1)))
  })
});

export type IntegrationsConfig = z.infer<typeof integrationsConfigSchema>;
