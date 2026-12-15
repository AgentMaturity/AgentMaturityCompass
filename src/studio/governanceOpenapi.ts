import { z } from "zod";
import { transitionSchema } from "../contracts/v1/lifecycleTransition.js";
import { marketplaceSearchParamsSchema, packRatingSchema } from "../marketplace/marketplaceTypes.js";
import { protectedEndpoints, type Paths, text } from "./protectedOpenapi.js";

export function governanceOperations(): Paths {
  const { $schema: _schema, ...transition } = z.toJSONSchema(transitionSchema, { io: "input" });
  const parameters = { agentId: { ...text, pattern: "^[A-Za-z0-9._-]{1,128}$" } };
  return {
    ...protectedEndpoints("Lifecycle", [
      { method: "GET", path: "/lifecycle/agents/{agentId}", summary: "Read an agent’s governance state and history", parameters,
        data: { type: "object", required: ["state", "transitions", "reassessments"], properties: {
          state: {}, transitions: { type: "array", items: {} }, reassessments: { type: "array", items: {} }
        } } },
      { method: "POST", path: "/lifecycle/agents/{agentId}/transition", summary: "Request approval or change an agent’s state", parameters,
        description: "Sign in as an active owner. A bootstrap token cannot take this action. Set requestApproval to true to request a decision. Otherwise AMC checks the current state, approval and active plan before applying the change.",
        sessionOnly: true, body: transition, responses: {
          "201": { description: "Approval requested. The state change still needs a separate decision." },
          "400": { description: "Invalid transition request." }, "409": { description: "The current state or approval prevents this transition." }
        } }
    ]),
    ...protectedEndpoints("Vault", [
      { method: "GET", path: "/vault/secret/{key}", summary: "Read a private value from the unlocked vault",
        description: "Owner access only. Use a private connection. Keep the response out of logs and reports.",
        data: { type: "object", required: ["key", "value"], properties: { key: text, value: { ...text, format: "password" } } },
        responses: { "404": { description: "No such key." } } }
    ])
  };
}

export function marketplaceOperations(): Paths {
  const input = marketplaceSearchParamsSchema.shape;
  const filter = (schema: z.ZodType) => {
    const { $schema: _schema, ...result } = z.toJSONSchema(schema, { io: "input" });
    return result;
  };
  const query = {
    q: text, category: filter(input.category), source: filter(input.source), risk: filter(input.riskCategory),
    installed: filter(input.installed), featured: filter(input.featured), minRating: filter(input.minRating),
    tags: { ...text, description: "Comma-separated tags." }, sort: filter(input.sortBy),
    order: { ...filter(input.sortOrder), default: "asc" }, limit: filter(input.limit), offset: filter(input.offset)
  };
  const listing = { type: "object", required: ["total", "entries"], properties: {
    total: { type: "integer" }, entries: { type: "array", items: { type: "object" } }
  } };
  const pack = { summary: "Read one catalog pack and its ratings", description: "URL-encode the name as one path segment.",
    responses: { "404": { description: "No catalog entry matches this name." } } };
  return protectedEndpoints("Marketplace", [
    { method: "GET", path: "/marketplace/catalog", summary: "List packs in this workspace’s catalog", data: listing },
    { method: "GET", path: "/marketplace/search", summary: "Search the catalog by name, source, tags or rating", query, data: listing },
    { method: "GET", path: "/marketplace/packs/{name}", ...pack },
    { method: "GET", path: "/marketplace/packs/{name}/", ...pack },
    { method: "GET", path: "/marketplace/packs/{name}/ratings", summary: "Read submitted ratings and their counts" },
    { method: "POST", path: "/marketplace/packs/{name}/ratings", summary: "Submit a pack rating from one to five",
      description: "The caller supplies the reviewer ID. A rating does not verify the reviewer or certify a pack.",
      body: filter(packRatingSchema.pick({ userId: true, score: true, review: true })) }
  ]);
}
