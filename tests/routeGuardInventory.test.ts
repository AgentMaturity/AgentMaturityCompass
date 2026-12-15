import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import YAML from "yaml";
import { API_ROUTE_REGISTRY, PUBLIC_API_V1_PATHS, isPublicApiRoute, matchApiRoute } from "../src/api/index.js";
import { resolveApiRolePolicy } from "../src/api/accessPolicy.js";
import { generateFullOpenApiSpec } from "../src/studio/openapi.js";
import { scanDispatch, compareDescriptions, compareAccess, describedRoutes, publicInventory, routeNames } from "./helpers/routeInventory.js";
import { requestInventory, dispatchNames, reviewedAccess, publicPaths, publicPrefixes } from "./helpers/routeSources.js";

describe("request inventory", () => {
  const scan = (body: string) => scanDispatch("studio", "example.ts", `
    function dispatch(pathname: string, method: string) {
      const auth = authenticate(req, workspace, token);
      if (!auth) return;
      ${body}
    }`);
  test("finds new dispatches even when the number of guard calls stays constant", () => {
    const result = scan(`if (pathname === "/fresh" && method === "PUT") { handler(); return; }`);
    expect(compareAccess(result, {})).toEqual([expect.stringContaining("PUT /fresh")]);
    expect(scan(`if (unknownMatch(pathname)) { handler(); }`).problems).toEqual([expect.stringContaining("unknownMatch")]);
    const before = scanDispatch("studio", "early.ts", `function dispatch(pathname: string) {
      if (pathname === "/early") return; const auth = authenticate(req); if (!auth) return;
    }`);
    expect(compareAccess(before, {})).toEqual([expect.stringContaining("/early")]);
    const host = scanDispatch("host", "host.ts", `if (pathname === "/host/api/sample") return;`);
    expect(compareAccess(host, {})).toEqual([expect.stringContaining("/host/api/sample")]);
  });

  test("requires an effective guard in the route block and tracks removed exceptions", () => {
    for (const body of [
      "requireRouteRoles(['OWNER']); run();",
      "if (debug) { if (!requireRouteRoles(['OWNER'])) return; } run();",
      "if (!requireRouteRoles(['OWNER'])) warn(); run();",
      "if (requireRouteRoles(['OWNER'])) warn(); run();",
      "if (!requireRouteRoles(['OWNER']) && debug) return; run();",
      "if (!authLimiter()) return; run();",
      "if (true) return; if (!requireRouteRoles(['OWNER'])) return;"
    ]) {
      const result = scan('if (pathname === "/unchecked") { ' + body + " }");
      expect(compareAccess(result, {}), body).toEqual([expect.stringContaining("/unchecked")]);
    }
    const reviewed = { "after * /reviewed": "The handler binds the caller" };
    expect(compareAccess(scan('if (pathname === "/reviewed") run();'), reviewed)).toEqual([]);
    expect(compareAccess(scan('if (pathname === "/reviewed") { if (!requireRouteRoles([])) return; run(); }'), reviewed))
      .toEqual(["Remove unused access exception after * /reviewed"]);
    expect(compareAccess(scan(""), reviewed)).toHaveLength(1);
    expect(compareAccess(scanDispatch("host", "host.ts",
      'if (pathname === "/host/api/example") { requireHostAccess(req, dir); run(); }'), {})).toHaveLength(1);
  });

  test("detects indirect route checks, dynamic shapes and unchecked conditions", () => {
    for (const code of [
      'const ok = debug ? pathname === "/hidden" : false; if (ok) run();',
      'const path = pathname; if (path === "/hidden") run();',
      'const match = pathname.match(/^\\/hidden$/); if (match?.[0]) run();',
      'if (pathname === dynamicPath()) run();',
      'if (pathname == "/hidden") run();'
    ]) expect(compareAccess(scan(code), {}), code).not.toEqual([]);
  });

  test("keeps method and path together across branches, variables, patterns, families and lists", () => {
    const result = scan(`
      if ((pathname === "/one" || pathname === "/two") && method === "POST") { if (!requireRouteRoles(["OWNER"])) return; run(); }
      const check = pathname.match(/^\\/checks\\/([^/]+)$/);
      if (check && method === "GET") { if (!requireRouteRoles(["OWNER"])) return; run(); }
      if (pathname.startsWith("/export/")) { if (!requireRouteRoles(["OWNER"])) return; run(); }
      if (["GET /cli/index", "POST /cli/check"].includes(method + " " + pathname)) { if (!requireRouteRoles(["OWNER"])) return; run(); }
    `);
    expect(compareAccess(result, {})).toEqual([]);
    expect(routeNames(result)).toEqual(["* /export/*", "GET /checks/{}", "GET /cli/index", "POST /cli/check", "POST /one", "POST /two"]);
  });

  test("refuses new omissions, a method change and resolved or deleted exceptions", () => {
    const inventory = ["GET /one", "PUT /two", "* /three", "GET /known"];
    const documented = ["GET /one", "GET /two", "POST /three"];
    expect(compareDescriptions(inventory, documented, ["GET /known", "GET /old", "GET /one"])).toEqual({
      missing: ["PUT /two"], stale: ["GET /old", "GET /one"]
    });
  });
});

describe("Studio, hosted workspaces and the versioned API", () => {
  const inventory = requestInventory();
  const routes = dispatchNames(inventory);
  const expected = { paths: publicPaths, prefixes: publicPrefixes };

  test("keeps a guard or a reason for every Studio and host route", () => {
    expect(compareAccess(inventory, reviewedAccess)).toEqual([]);
    expect(routes).toEqual(expect.arrayContaining([
      "GET /api/v1/health", "POST /api/v1/runtime/kill-switch/release", "GET /api/v1/incidents/{}/clocks",
      "POST /api/v1/incidents/{}/oversight", "POST /api/v1/a4/projects/{}/stages/assemble/connect",
      "POST /api/v1/a4/projects/{}/releases/{}/rollback", "POST /approvals/requests/{}/decide",
      "GET /api/v1/decision-reads/annotations", "GET /api/v1/trace-projections/spans", "POST /trace-reviews/drafts"
    ]));
    expect(routes).not.toContain("GET /api/v1/a4/projects/{}/releases/{}/rollback");
  });

  test("pins exact public paths and whole public families, including their boundary", () => {
    const current = [...PUBLIC_API_V1_PATHS];
    expect(publicInventory(current, API_ROUTE_REGISTRY)).toEqual(expected);
    expect(publicInventory([...current, "/api/v1/new"], API_ROUTE_REGISTRY)).not.toEqual(expected);
    expect(publicInventory(current, [...API_ROUTE_REGISTRY, { auth: "public", prefixes: ["/api/v1/new"] }])).not.toEqual(expected);
    for (const path of [...current, ...API_ROUTE_REGISTRY.flatMap(r => r.prefixes)]) {
      for (const candidate of [path, path + "/example", path + "-other"]) {
        expect(isPublicApiRoute(candidate), candidate).toBe(publicPaths.includes(candidate) ||
          publicPrefixes.some(prefix => candidate === prefix || candidate.startsWith(prefix + "/")));
      }
    }
  });

  test("visits every registered family and resolves roles on each protected path", () => {
    const covered = new Set<string>();
    for (const { name, access } of inventory.routes) {
      if (access !== "api") continue;
      const [verb, path] = name.split(" ");
      const concrete = path.replaceAll("{}", "example").replaceAll("*", "example");
      const definition = matchApiRoute(concrete);
      expect(definition, name).toBeDefined();
      covered.add(definition!.id);
      if (!isPublicApiRoute(concrete)) for (const method of verb === "*" ? definition!.methods : [verb]) {
        expect(resolveApiRolePolicy(concrete, method).roles.length, name).toBeGreaterThan(0);
      }
    }
    expect([...covered].sort()).toEqual(API_ROUTE_REGISTRY.map(route => route.id).sort());
  });

  test("normalizes path parameters and honors operation and path server overrides", () => {
    const doc = {
      servers: [{ url: "https://example.invalid/api/" }],
      paths: {
        "/v1/items/{item}": { get: {}, post: { servers: [{ url: "/" }] } },
        "/other/:id": { servers: [{ url: "/" }], get: {} },
        "/gate/{kind}": { post: { parameters: [{ in: "path", name: "kind", schema: { enum: ["direction"] } }] } }
      }
    };
    expect(describedRoutes(doc)).toEqual(["GET /api/v1/items/{}", "GET /other/{}", "POST /api/gate/direction", "POST /api/gate/{}", "POST /v1/items/{}"]);
    expect(describedRoutes({ paths: { "/v1/test": { get: {} } } })).toEqual(["GET /api/v1/test", "GET /v1/test"]);
  });

  test("requires a matching OpenAPI path or a current, shrinking exception", () => {
    const recorded = readFileSync("tests/fixtures/undocumentedRoutes.txt", "utf8").split("\n").filter(Boolean);
    const documented = [
      ...describedRoutes(YAML.parse(readFileSync("website/openapi.yaml", "utf8"))),
      ...describedRoutes(generateFullOpenApiSpec())
    ];
    const { missing, stale } = compareDescriptions(routes, documented, recorded);
    expect(missing, "Document these operations. * means only the path is known.").toEqual([]);
    expect(stale, "Remove these documented or retired operations from undocumentedRoutes.txt").toEqual([]);
    expect(recorded).toEqual([...new Set(recorded)].sort());
    expect(recorded.length).toBeLessThanOrEqual(464);
  });
});
