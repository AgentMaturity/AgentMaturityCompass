import type { UserRole } from "../auth/roles.js";
import { jsonContent, parametersFor, type Endpoint, type Paths } from "./protectedOpenapi.js";

export const readers = ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"] as const;
export const operators = ["OPERATOR", "OWNER"] as const;
export const owners = ["OWNER"] as const;
export const auditors = ["AUDITOR", "OWNER"] as const;

// Host administration and Studio owner access are separate decisions. Host
// sessions use the configured identity cookie, or the legacy host cookie.
type Scheme = "eventIngest" | "public" | "oidcState" | "pending" | "host" | "hostAdmin" | "signedIn" | "session" | "lease" | "agent" | "anyPrincipal" | "agentOrAdmin";
const schemes: Record<Scheme, Record<string, unknown[]>[]> = {
  public: [],
  eventIngest: [{ sessionCookie: [] }, { adminToken: [] }, { eventSignature: [] }, { eventSignatureAlt: [] }],
  oidcState: [{ oidcState: [] }],
  pending: [{ ownerChallenge: [] }],
  host: [{ identityCookie: [] }, { legacyHostCookie: [] }],
  hostAdmin: [{ identityCookie: [] }, { legacyHostCookie: [] }],
  signedIn: [{ sessionCookie: [] }, { adminToken: [] }],
  session: [{ sessionCookie: [] }],
  lease: [{ leaseToken: [] }],
  agentOrAdmin: [{ adminToken: [] }, { agentToken: [] }, { leaseToken: [] }],
  anyPrincipal: [{ sessionCookie: [] }, { adminToken: [] }, { agentToken: [] }, { leaseToken: [] }],
  agent: [{ agentToken: [] }, { leaseToken: [] }]
};
type Access = Scheme | readonly [UserRole, ...UserRole[]];
export interface Control extends Omit<Endpoint, "nativeIntent" | "responses" | "successContent"> {
  access: Access;
  headers?: Record<string, unknown>[];
  form?: object;
  responses?: Record<string, { description: string; content?: object }>;
}

/** These controls return their own JSON or a file, without the /api/v1 envelope. */
export function controlPaths(tag: string, entries: Control[]): Paths {
  const paths: Paths = {};
  for (const entry of entries) {
    const { path, method, status = 200, summary, description, access } = entry;
    const group = paths[path] ??= {};
    const verb = method.toLowerCase();
    if (group[verb]) throw new Error("Duplicate operation " + method + " " + path);
    const parameters = [...parametersFor(entry), ...(entry.headers ?? [])];
    const content = entry.download ?? jsonContent(entry.data ?? {});
    const security = typeof access === "string" ? schemes[access] : entry.sessionOnly ? schemes.session : schemes.signedIn;
    const request = entry.body ? jsonContent(entry.body) : entry.form ?
      { "application/x-www-form-urlencoded": { schema: entry.form } } : undefined;
    group[verb] = {
      summary, tags: [tag], security,
      ...(typeof access === "string" ? {} : { "x-amc-roles": [...access] }),
      ...(access === "hostAdmin" ? { "x-amc-host-admin": true } : {}),
      ...(description || access === "hostAdmin"
        ? { description: ((access === "hostAdmin" ? "Host administrator required. " : "") + (description ?? "")).trim() } : {}),
      ...(parameters.length ? { parameters } : {}),
      ...(request ? { requestBody: { required: !entry.bodyOptional, content: request } } : {}),
      responses: {
        [status]: { description: summary, ...(status === 204 || (status >= 300 && status < 400) ? {} : { content }) },
        ...(security.length ? { "401": { description: "Sign in again or supply the required credential." },
          "403": { description: "The caller lacks access to this action or resource." } } : {}),
        ...entry.responses
      }
    };
  }
  return paths;
}
