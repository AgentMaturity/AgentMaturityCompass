import { leaseScopeSchema } from "../leases/leaseSchema.js";
import { inferenceModelPattern, inferenceOperations } from "../gateway/inferenceEndpoint.js";
import type { OpenApiOperation } from "./openapiTypes.js";

// workspaceRouter accepts these legacy paths below /w/{workspaceId}/api.
// Standalone Studio does not strip that prefix. Versioned /api/v1 routes and
// the signing-statement handler already include their own literal /api.
const legacy = [
  "/agents", "/agents/{agentId}/status", "/diagnostic/run", "/assurance/run", "/assurance/runs",
  "/cgx/build", "/leases", "/leases/status", "/leases/issue", "/leases/revoke", "/forecast/latest", "/readyz"
];

type Paths = Record<string, Record<string, unknown>>;

/** Copy the final operations, including their claim annotations. No inferred path counts as documentation. */
export function addWorkspaceAliases(paths: Paths): Paths {
  const result = { ...paths };
  // Host administration and Studio can have the same default port in different launch modes.
  // An explicit server keeps the host-only routes out of standalone Studio clients.
  const host = { url: "https://{workspaceHost}", description: "AMC workspace host",
    variables: { workspaceHost: { default: "amc.example.com" } } };
  for (const [path, methods] of Object.entries(paths)) {
    if (!path.startsWith("/host/")) continue;
    result[path] = Object.fromEntries(Object.entries(methods).map(([method, op]) =>
      [method, { ...(op as OpenApiOperation), servers: [host] }]));
  }
  for (const path of legacy) {
    const hosted: Record<string, unknown> = {};
    for (const [method, value] of Object.entries(paths[path]!)) {
      const operation = value as OpenApiOperation;
      const workspace = { url: "/w/{workspaceId}", description: "Workspace host",
        variables: { workspaceId: { default: "default", description: "Replace with the workspace you signed in to." } } };
      hosted[method] = {
        ...operation,
        summary: "Hosted workspace — " + operation.summary,
        servers: [workspace],
        security: [{ sessionCookie: [] }],
        ...(path === "/readyz" ? {
          description: "Readiness for a signed-in workspace member. No standalone checks or reason details are returned.",
          responses: { ...operation.responses, "401": { description: "Sign in as a workspace member." } }
        } : {})
      };
    }
    result["/api" + path] = hosted;
  }
  return result;
}

// Studio accepts CSV for existing clients. Restricted grants have a closed set
// of combinations. A workflow trigger can only be issued by its own workflow.
const legacyPermissions = leaseScopeSchema.options.filter(value =>
  !["gateway:inference", "gateway:text", "bridge:report", "workflow:trigger"].includes(value));
const other = "(?:" + legacyPermissions.join("|") + ")";
const allowedPermissions = String.raw`^\s*(?:gateway:text|gateway:inference(?:\s*,\s*bridge:report)?|bridge:report(?:\s*,\s*gateway:inference)?|${other}(?:\s*,\s*${other})*)\s*$`;

const uniquePermissions = legacyPermissions.map(name => ({
  not: { pattern: String.raw`(?:^|,)\s*${name}\s*,(?:[^,]*,)*\s*${name}\s*(?:,|$)` }
}));

const modelList = { type: "string", description: "Comma-separated model IDs. Use one exact model ID with gateway:text or gateway:inference." };
const operationRoutes = inferenceOperations.map(item => item.route);
const routeList = { type: "string", description: "Comma-separated paths. With gateway:text or gateway:inference choose one exact inference endpoint. An embeddings, images or speech grant requires gateway:inference alone. For Gemini use the same model ID in the route and the models field. The server checks this match." };
const agent = { name: "agentId", in: "path", required: true, schema: { type: "string" } };
const security: OpenApiOperation["security"] = [{ adminToken: [] }, { sessionCookie: [] }];
const json = (schema: Record<string, unknown>) => ({ "application/json": { schema } });
const badRequest = { description: "Review the supplied fields. No credential was issued." };
const unauthorized = { description: "Authentication required" };
const forbidden = { description: "The current account does not have permission." };

function issueLease(byAgent: boolean): OpenApiOperation {
  return {
    summary: "Issue temporary access for one agent",
    "x-amc-roles": ["OWNER"],
    description: "Owner access required. The lease is a private bearer token. Keep it out of logs. Save the lease ID to revoke it.",
    tags: ["Studio", "Leases"], security,
    ...(byAgent ? { parameters: [agent] } : {}),
    requestBody: { required: true, content: json({
      type: "object", additionalProperties: false,
      properties: {
        ...(byAgent ? {} : { agentId: { type: "string", minLength: 1 } }),
        ttl: { type: "string", description: "At least one minute. Use 5m for five minutes. The active plan can limit it." },
        scopes: { type: "string", maxLength: 4096, pattern: allowedPermissions, allOf: uniquePermissions, description: "List each permission once. Use gateway:text alone for plain text. Use gateway:inference alone or with bridge:report for additional provider options. Use bridge:report alone for reports." },
        routes: routeList, models: modelList,
        destinationSha256: { type: "string", pattern: "^[a-f0-9]{64}$", description: "For gateway:text use the digest of the reviewed destination from GET /leases/status." },
        rpm: { type: "integer", minimum: 1 }, tpm: { type: "integer", minimum: 1 },
        maxCostUsdPerDay: { type: ["number", "null"], exclusiveMinimum: 0 }, workOrderId: { type: "string", minLength: 1 }
      },
      required: [...(byAgent ? [] : ["agentId"]), "ttl", "scopes"],
      if: { properties: { scopes: { pattern: "(?:^|,)\\s*gateway:(?:text|inference)\\s*(?:$|,)" } } },
      then: { required: ["routes", "models"], properties: {
        models: { pattern: inferenceModelPattern.source },
        routes: { oneOf: [
          { enum: ["/local/v1/chat/completions", "/openai/v1/chat/completions", "/anthropic/v1/messages", ...operationRoutes] },
          { pattern: "^/gemini/v1beta/models/[A-Za-z0-9][A-Za-z0-9._-]{0,127}:generateContent$" }
        ] }
      } },
      allOf: [{ if: { properties: { scopes: { pattern: "(?:^|,)\\s*gateway:text\\s*(?:$|,)" } } },
        then: { required: ["destinationSha256"], properties: { scopes: { pattern: "^\\s*gateway:text\\s*$" } } },
        else: { not: { required: ["destinationSha256"] } } },
        { if: { required: ["routes"], properties: {
          routes: { enum: operationRoutes }, scopes: { pattern: "(?:^|,)\\s*gateway:(?:inference|text)\\s*(?:$|,)" }
        } }, then: { properties: { scopes: { pattern: "^\\s*gateway:inference\\s*$" } } } }],
      example: { ...(byAgent ? {} : { agentId: "default" }), ttl: "5m", scopes: "gateway:text",
        routes: "/local/v1/chat/completions", models: "example-local-model", rpm: 2, tpm: 4096, destinationSha256: "a".repeat(64) }
    }) },
    responses: {
      "200": { description: "Issued lease and revocation ID", content: json({ $ref: "#/components/schemas/LeaseToken" }) },
      "400": badRequest, "401": unauthorized, "403": forbidden, "423": { description: "Unlock the signing vault." },
      "409": { description: "The workspace could not authorize the requested access." }
    }
  };
}

export function studioLeaseEndpoints(): Record<string, Record<string, OpenApiOperation>> {
  return {
    "/leases/issue": { post: issueLease(false) },
    "/agents/{agentId}/lease": { post: issueLease(true) },
    "/leases/revoke": { post: {
      summary: "Revoke one lease by its ID",
      "x-amc-roles": ["OWNER"], description: "Owner access required. Send the ID, never the token.",
      tags: ["Studio","Leases"], security,
      requestBody: { required: true, content: json({ type: "object", additionalProperties: false, required: ["leaseId"],
        properties: { leaseId: { type: "string", pattern: "^lease_[0-9a-f]{32}$" }, reason: { type: "string", minLength: 1, maxLength: 512 } } }) },
      responses: {
        "200": { description: "Revoked lease ID", content: json({ $ref: "#/components/schemas/LeaseRevocationResponse" }) },
        "400": { description: "Invalid revocation request" }, "401": unauthorized, "403": forbidden, "423": { description: "Unlock the signing vault." }
      }
    } },
    "/leases": { get: {
      summary: "List unexpired issued passes and whether each ID was revoked",
      "x-amc-roles": ["VIEWER", "OPERATOR", "AUDITOR", "OWNER"], tags: ["Studio","Leases"], security,
      description: "Earlier issuance records can be incomplete. Listing a pass does not establish current access.",
      responses: {
        "200": { description: "Signed issuance records", content: json({ type: "object", required: ["leases","asOf","complete"],
          properties: { asOf: {type:"integer"}, complete:{type:"boolean"}, message:{type:"string"}, warning:{type:"string"},
            leases:{type:"array",items:{type:"object",required:["leaseId","agentId","scopes","expiresTs","revoked"],properties:{
              leaseId:{type:"string"},agentId:{type:"string"},scopes:{type:"array",items:{type:"string",enum:leaseScopeSchema.options}},
              expiresTs:{type:"integer"},revoked:{type:"boolean"} }}} } }) },
        "401": unauthorized, "403": forbidden, "409": {description:"AMC could not verify the revocation list."}
      }
    } },
    "/leases/status": { get: {
      summary: "Check the lease revocation list",
      "x-amc-roles": ["VIEWER", "OPERATOR", "AUDITOR", "OWNER"], tags: ["Studio","Leases"], security,
      description: "Available to viewers, operators, auditors and owners. An unverified list has no trusted count or update time.",
      responses: {
        "200": { description: "Revocation list status", content: json({ type: "object",
          properties: {
            textDestinations: { type: "array", description: "Owners only. Confirm the origin before using a digest.",
              items: { type: "object", required: ["prefix", "origin", "digest"], properties: {
                prefix: { type: "string" }, origin: { type: "string" }, agentId: { type: "string" },
                digest: { type: "string", pattern: "^[a-f0-9]{64}$" }
              } } },
            revocationSignatureValid: { type: "boolean" }, revocationSignatureReason: { type: ["string","null"] },
            revokedLeaseCount: { type: ["integer","null"] }, updatedTs: { type: ["integer","null"] } },
          required: ["revocationSignatureValid","revocationSignatureReason","revokedLeaseCount","updatedTs"]
        }) }, "401": unauthorized, "403": forbidden
      }
    } }
  };
}
