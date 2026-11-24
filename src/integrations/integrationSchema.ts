import { z } from "zod";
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
const connectorFields = {
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
  url: publicHttpsOrigin,
  linkBaseUrl: publicHttpsEndpoint,
  secretRef: z.string().regex(/^vault:[A-Za-z0-9][A-Za-z0-9/_.-]{0,249}$/),
  enabled: z.boolean(),
  delivery: integrationDeliveryPolicySchema.optional()
};

export const connectorChannelSchema = z.discriminatedUnion("type", [
  z.object({ ...connectorFields, type: z.literal("jira"), projectKey: z.string().regex(/^[A-Z][A-Z0-9_]{1,9}$/),
    issueTypeId: z.string().regex(/^[0-9]{1,12}$/) }).strict(),
  z.object({ ...connectorFields, type: z.literal("servicenow") }).strict(),
  z.object({ ...connectorFields, type: z.literal("teams") }).strict(),
  z.object({ ...connectorFields, type: z.literal("splunk_hec") }).strict(),
  z.object({ ...connectorFields, type: z.literal("https_json"), url: publicHttpsEndpoint }).strict()
]);

export type ConnectorChannel = z.infer<typeof connectorChannelSchema>;

export const integrationChannelSchema = z.union([
  webhookIntegrationChannelSchema,
  slackWebhookIntegrationChannelSchema,
  connectorChannelSchema
]);

export const integrationsConfigSchema = z.object({
  integrations: z.object({
    version: z.literal(1),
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
