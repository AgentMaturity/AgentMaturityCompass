import { describe, expect, test } from "vitest";
import { Ajv } from "ajv";
import { generateFullOpenApiSpec } from "../src/studio/openapi.js";
import type { OpenApiOperation } from "../src/studio/openapiTypes.js";

const spec = generateFullOpenApiSpec();
const ajv = new Ajv({ strict: false, formats: { password: true } });
function route(path: string, method = "get", status = "200") {
  const operation = spec.paths[path]?.[method] as OpenApiOperation | undefined;
  expect(operation, method + " " + path).toBeDefined();
  expect(operation!.responses).toHaveProperty(status);
  for (const security of operation!.security ?? []) {
    for (const key of Object.keys(security)) expect(spec.components.securitySchemes).toHaveProperty(key);
  }
  return operation!;
}

function payload(row: OpenApiOperation, format = "application/json") {
  const content = row.requestBody!.content as Record<string, { schema: object }>;
  return ajv.compile(content[format]!.schema);
}

describe("unversioned Studio and host operations", () => {
  test("separates an owner challenge from a Studio or host session", () => {
    for (const base of ["", "/host/api"]) {
      const path = base ? base + "/owner-check" : "/auth/owner-check";
      const login = route(base + "/auth/login", "post");
      expect(login.security).toEqual([]);
      expect(login.responses).toHaveProperty("202");
      expect(payload(login)({ username: "example" })).toBe(false);
      const check = route(path, "post");
      expect(check.security).toEqual([{ ownerChallenge: [] }]);
      expect(payload(check)({ oneTimeCode: "example" })).toBe(true);
      expect(payload(check)({})).toBe(false);
      expect(route(base + "/auth/me").security).not.toContainEqual({ ownerChallenge: [] });
      route(path);
    }
  });

  test("distinguishes identity callbacks, host members and host administrators", () => {
    const host = "/host/api";
    const oidc = route(host + "/auth/oidc/{providerId}/callback", "get", "302");
    expect(oidc.parameters?.filter(p => p.required).map(p => p.name)).toEqual(["providerId", "code", "state"]);
    const saml = route(host + "/auth/saml/{providerId}/acs", "post", "302");
    expect(payload(saml, "application/x-www-form-urlencoded")({ SAMLResponse: "example" })).toBe(false);
    expect(route(host + "/workspaces").security).toEqual([{ identityCookie: [] }, { legacyHostCookie: [] }]);
    expect(route(host + "/workspaces", "post", "201")).toMatchObject({ "x-amc-host-admin": true });
    expect(route(host + "/workspaces/{workspaceId}/open", "get", "302").responses).toHaveProperty("403");
    const grant = route(host + "/memberships/grant", "post");
    expect(grant).toMatchObject({ "x-amc-host-admin": true });
    const allow = payload(grant);
    expect(allow({ username: "member", workspaceId: "trial", role: "VIEWER" })).toBe(true);
    expect(allow({ username: "member", workspaceId: "trial", role: "HOST_ADMIN" })).toBe(false);
  });
});
