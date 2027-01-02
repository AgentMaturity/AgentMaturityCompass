import { resolveApiRolePolicy } from "../api/accessPolicy.js";
import { NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE, NATIVE_CSRF_HEADER } from "./nativeAdmission.js";
import type { OpenApiOperation } from "./openapiTypes.js";

export type Paths = Record<string, Record<string, OpenApiOperation>>;
export const text = { type: "string" };
export const flag = { type: "boolean" };
export const number = { type: "number" };
export const integer = { type: "integer" };
export const stringList = { type: "array", items: text };
export const object = (properties: Record<string, object>, required: string[] = []) => ({
  type: "object", properties, ...(required.length ? { required } : {})
});
/** An object that always has every one of these fields. */
export const full = (properties: Record<string, object>) => object(properties, Object.keys(properties));
/** A request that is refused with another field, or without one of these. */
export const only = (properties: Record<string, object>) => ({ ...full(properties), additionalProperties: false });
export const list = (items: object) => ({ type: "array", items });
export const jsonContent = (schema: object) => ({ "application/json": { schema } });

export interface Endpoint {
  path: string;
  method: "GET" | "POST" | "PATCH" | "DELETE" | "PUT";
  summary: string;
  description?: string;
  sessionOnly?: boolean;
  nativeIntent?: boolean;
  requireOrigin?: boolean;
  query?: Record<string, object>;
  requiredQuery?: string[];
  parameters?: Record<string, object>;
  body?: object;
  bodyOptional?: boolean;
  data?: object;
  download?: Record<string, object>;
  successContent?: Record<string, object>;
  status?: number;
  responses?: Record<string, { description: string }>;
}

export function parametersFor({ path, parameters, query, requiredQuery, nativeIntent, sessionOnly, requireOrigin }: Endpoint): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = [];
  for (const match of path.matchAll(/\{([^}]+)\}/g)) {
    const name = match[1]!;
    result.push({ in: "path", name, required: true, schema: parameters?.[name] ?? text });
  }
  for (const [name, schema] of Object.entries(query ?? {})) {
    result.push({ in: "query", name, required: requiredQuery?.includes(name) ?? false, schema });
  }
  if (nativeIntent) {
    result.push({ name: NATIVE_INTENT_HEADER, in: "header", required: true, schema: { type: "string", enum: [NATIVE_INTENT_VALUE] } },
      { name: NATIVE_CSRF_HEADER, in: "header", description: "Required for a browser session.", required: !!sessionOnly, schema: text });
  }
  if (requireOrigin || (nativeIntent && sessionOnly)) result.push({ name: "Origin", in: "header", required: true, schema: text });
  return result;
}

/** Descriptions of protected JSON operations only. Permission is enforced by
 * Studio's dispatcher and each handler. The reference reads the same role policy. */
export function protectedEndpoints(tag: string, definitions: Endpoint[]): Paths {
  const paths: Paths = {};
  for (const endpoint of definitions) {
    const path = "/api/v1" + endpoint.path;
    const verb = endpoint.method.toLowerCase();
    const { roles } = resolveApiRolePolicy(path.replace(/\{[^}]+\}/g, "example"), endpoint.method);
    const parameters = parametersFor(endpoint);
    const success = { type: "object", required: ["ok", "data"],
      properties: { ok: { const: true }, data: endpoint.data ?? {} } };
    const content = endpoint.download ?? { ...jsonContent(success), ...endpoint.successContent };
    const entry = paths[path] ??= {};
    if (entry[verb]) throw new Error("Duplicate operation " + endpoint.method + " " + path);
    entry[verb] = {
      summary: endpoint.summary, tags: [tag], "x-amc-roles": roles,
      security: endpoint.sessionOnly ? [{ sessionCookie: [] }] : [{ sessionCookie: [] }, { adminToken: [] }],
      ...(endpoint.description ? { description: endpoint.description } : {}),
      ...(parameters.length ? { parameters } : {}),
      ...(endpoint.body ? { requestBody: { required: !endpoint.bodyOptional, content: jsonContent(endpoint.body) } } : {}),
      responses: {
        [endpoint.status ?? 200]: { description: endpoint.summary, content },
        "401": { description: "Sign in to this workspace." },
        "403": { description: "The current identity does not have permission." },
        ...endpoint.responses
      }
    };
  }
  return paths;
}
