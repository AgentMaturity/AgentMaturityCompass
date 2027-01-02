import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { defaultGatewayConfig } from "../src/gateway/config.js";
import YAML from "yaml";
import { API_ROUTE_REGISTRY, PUBLIC_API_V1_PATHS, isPublicApiRoute, matchApiRoute } from "../src/api/index.js";
import { resolveApiRolePolicy } from "../src/api/accessPolicy.js";
import type { OpenApiOperation } from "../src/studio/openapiTypes.js";
import { generateFullOpenApiSpec } from "../src/studio/openapi.js";
import { scanDispatch, undispatchedDescriptions, missingDescriptions, compareAccess, describedRoutes, publicInventory, routeName, routeNames } from "./helpers/routeInventory.js";
import { incidentMethods, methodAgnosticDispatch } from "./helpers/delegatedMethods.js";
import { concreteOperations } from "./helpers/routeOperations.js";
import { bridgeNames, requestInventory, dispatchNames, reviewedAccess, publicPaths, publicPrefixes } from "./helpers/routeSources.js";

describe("request inventory", () => {
  test("only owners see saved tool programs or change connections", () => {
    expect(resolveApiRolePolicy("/api/v1/mcp/servers", "GET").roles).toEqual(["OWNER"]);
    for (const name of ["channels","watch"])
      expect(resolveApiRolePolicy("/api/v1/a4/connections/" + name, "POST").roles).toEqual(["OWNER"]);
  });
  const scan = (body: string) => scanDispatch("studio", "example.ts", `
    function dispatch(pathname: string, method: string) {
      const auth = authenticate(req, workspace, token);
      if (!auth) return;
      ${body}
    }`);
  test("copies literal Studio role lists from the same direct denial that protects a handler", () => {
    const route = scan(`if (pathname === "/report" && method === "POST") {
      if (!requireRouteRoles(["AUDITOR", "OWNER"])) return;
      handler();
    }`).routes[0]!;
    expect(route.guardedRoles).toEqual(["AUDITOR", "OWNER"]);
    const nested = scan(`if (pathname === "/report" && method === "POST") {
      another(() => { if (!requireRouteRoles(["OWNER"])) return; });
      handler();
    }`).routes[0]!;
    expect(nested.guardedRoles).toBeUndefined();
  });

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
    const events = scanDispatch("host", "host.ts", 'if (pathname === "/host/events") { sendStream(); return; }');
    expect(compareAccess(events, {})).toEqual([expect.stringContaining("/host/events")]);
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
    expect(compareAccess(scan('if (pathname === "/reviewed") { if (!requireRouteRoles(["OWNER"])) return; run(); }'), reviewed))
      .toEqual(["Remove unused access exception after * /reviewed"]);
    expect(compareAccess(scan(""), reviewed)).toHaveLength(1);
    expect(compareAccess(scanDispatch("host", "host.ts",
      'if (pathname === "/host/api/example") { requireHostAccess(req, dir); run(); }'), {})).toHaveLength(1);
  });

  test("never counts an empty, unresolved or invalid role list as a route guard", () => {
    for (const guard of [
      "requireRouteRoles([])", "requireRouteRoles(dynamicRoles)", "requireRouteRoles(['MISSING'])",
      "requireRouteRoles(['OWNER', ...extra])", "requireRoles({ auth, roles: [] })",
      "requireRoles({ auth, roles: requested })", "requireRoles({ auth, roles: ['OWNER'], ...request })",
      "hasScope(auth, '')"
    ]) {
      const data = scan('if (pathname === "/unguarded" && method === "POST") { if (!' + guard + ') return; run(); }');
      expect(compareAccess(data, {}), guard).not.toEqual([]);
      expect(data.routes.some(r => r.access === "guarded"), guard).toBe(false);
    }
    const local = scan(`if (pathname === "/test" && method === "GET") {
      const roles = ["VIEWER", "OWNER"]; if (!requireRouteRoles(roles)) return; run();
    }`);
    expect(local.problems).toEqual([]);
    expect(local.routes[0]?.guardedRoles).toEqual(["VIEWER", "OWNER"]);
  });

  test("a local declaration cannot replace the imported CLI roles", () => {
    for (const declaration of ["const CLI_BRIDGE_ROLES = [];", "const { CLI_BRIDGE_ROLES } = request;"]) {
      const data = scanDispatch("studio", "src/studio/studioServer.ts", `
        import { CLI_BRIDGE_ROLES } from "./cliBridge.js";
        function dispatch(pathname: string, method: string) {
          const auth = authenticate(req); if (!auth) return;
          if (pathname === "/cli/exec" && method === "POST") {
            ${declaration}
            if (!requireRoles({ auth, roles: [...CLI_BRIDGE_ROLES] })) return;
            run();
          }
        }`);
      expect(compareAccess(data, {}), declaration).not.toEqual([]);
    }
  });

  test("pairing has a named-agent grant and a separate owner-only sign-in grant", () => {
    const branch = 'if (wantsAgentPair) { if (!requireRoles({roles:["OPERATOR","OWNER"]})) return; create(); return; }';
    const fallback = 'if (!requireRoles({roles:["OWNER"]})) return;';
    const pair = (source: string) => scan('if (pathname === "/pair/create" && method === "POST") { ' + source + " login(); }");
    expect(pair(branch + fallback).problems).toEqual([]);
    for (const broken of [branch, fallback, branch + fallback.replace('"OWNER"', '"OPERATOR"')]) {
      expect(pair(broken).problems.length).toBeGreaterThan(0);
    }
  });

  test("detects indirect route checks, dynamic shapes and unchecked conditions", () => {
    for (const code of [
      'const match = pathname.match(/^\\/hidden$/); if (Boolean(match)) run();',
      'const match = pathname.match(/^\\/hidden$/); const hit = match; if (unknown(hit)) run();',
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

  test("reports every missing operation even if another omission was fixed", () => {
    expect(missingDescriptions(["GET /keep", "POST /new"], ["GET /old", "GET /keep"])).toEqual(["POST /new"]);
    expect(missingDescriptions(["GET /keep"], ["GET /old", "GET /keep"])).toEqual([]);
  });

  test("catches verb changes and permits a path-only check only when the method is unknown", () => {
    const inventory = ["GET /one", "PUT /two", "* /three", "GET /known"];
    const documented = ["GET /one", "GET /two", "POST /three"];
    expect(missingDescriptions(inventory, documented)).toEqual(["PUT /two", "GET /known"]);
  });
});

describe("Studio, hosted workspaces and the versioned API", () => {
  const inventory = requestInventory();
  const routes = dispatchNames(inventory);
  const host = new Set(concreteOperations(new Set(inventory.routes.filter(row =>
    row.where.startsWith("src/workspaces/workspaceRouter.ts:") && row.path.startsWith("/host/")).map(routeName))));
  const standalone = new Set(routes.filter(name => !host.has(name)));
  const expected = { paths: publicPaths, prefixes: publicPrefixes };
  test("every signed-in role can read the AI list and only owners can change it", () => {
    const path = "/api/v1/policy/allowed-ais";
    expect(routes).toEqual(expect.arrayContaining(["GET " + path, "POST " + path]));
    expect(resolveApiRolePolicy(path, "GET").roles).toEqual(["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"]);
    expect(resolveApiRolePolicy(path, "POST").roles).toEqual(["OWNER"]);
  });

  test("agrees with the Studio roles checked at every documented literal guard", () => {
    const paths = generateFullOpenApiSpec().paths;
    const byName = new Map(Object.entries(paths).flatMap(([template, methods]) =>
      Object.entries(methods).map(([verb, op]) => [
        verb.toUpperCase() + " " + template.replace(/\{[^}]+\}/g, "{}"), (op as OpenApiOperation)["x-amc-roles"]
      ] as const)));
    const roles = inventory.routes.filter(r => r.guardedRoles && r.method !== "*" && !r.path.startsWith("/api/v1/"));
    expect(roles.length).toBeGreaterThanOrEqual(200);
    for (const row of roles) {
      const name = routeName(row);
      expect(byName.get(name)?.slice().sort(), name + " at " + row.where).toEqual(row.guardedRoles!.slice().sort());
    }
  });

  test("keeps a guard or a reason for every Studio and host route", () => {
    expect(compareAccess(inventory, reviewedAccess)).toEqual([]);
  });

  test("includes delegated routes with the methods accepted by their handlers", () => {
    expect(routes).toEqual(expect.arrayContaining([
      "POST /auth/here", "POST /auth/lock", "POST /auth/unlock", "POST /auth/own-password", "GET /auth/organisation",
      "POST /api/v1/mcp/servers/place", "POST /api/v1/mcp/servers/place/sign",
      "GET /bridge/health", "POST /bridge/lease/verify", "POST /bridge/hooks/acs/v0.1", "POST /bridge/hooks/codex/v1",
      "POST /bridge/hooks/aep/0.1/events", "POST /bridge/gemini/v1beta/models/{}:generateContent", "POST /bridge/openai/v1/batches",
      "GET /host/events", "GET /host/healthz", "GET /host/readyz",
      "GET /api/v1/native-tasks/{}/background", "POST /api/v1/native-tasks/{}/background/stop",
      "GET /api/v1/native-tasks/files", "GET /api/v1/native-tasks/{}/draft", "GET /api/v1/native-tasks/{}/next", "GET /api/v1/native-tasks/{}/output",
      "POST /api/v1/a4/examples", "GET /api/v1/a4/examples/{}", "DELETE /api/v1/a4/examples/{}",
      "POST /api/v1/a4/examples/{}/continue", "GET /api/v1/a4/examples/{}/file",
      "GET /api/v1/a4/examples/{}/approvals/requests/{}/view", "POST /api/v1/a4/examples/{}/approvals/requests/{}/decide",
      "GET /api/v1/a4/catalog-refresh", "POST /api/v1/a4/catalog-refresh",
      "GET /api/v1/health", "POST /api/v1/runtime/kill-switch/release", "GET /api/v1/incidents/{}/clocks",
      "POST /api/v1/incidents/{}/oversight", "POST /api/v1/a4/projects/{}/stages/assemble/connect",
      "POST /api/v1/a4/projects/{}/releases/{}/rollback", "POST /approvals/requests/{}/decide",
      "GET /api/v1/decision-reads/annotations", "GET /api/v1/trace-projections/spans", "POST /trace-reviews/drafts"
    ]));
    expect(routes).not.toContain("* /bridge/*");
    expect(routes).not.toContain("GET /api/v1/a4/projects/{}/releases/{}/rollback");
  });

  test("refuses new Bridge dispatch forms and fixed routes without a checked lease", () => {
    const source = readFileSync("src/bridge/bridgeServer.ts", "utf8");
    const existing = 'if (options.pathname === "/bridge/evidence") {';
    const insert = (branch: string) => source.replace(existing, branch + "\n  " + existing);
    expect(bridgeNames(source)).toContain("POST /bridge/evidence");
    expect(() => bridgeNames(insert('if (options.pathname.startsWith("/bridge/new/")) return true;')))
      .toThrow(/Bridge dispatch/);
    expect(() => bridgeNames(insert(`if (options.pathname === "/bridge/new") {
      if ((options.req.method ?? "POST").toUpperCase() !== "POST") return true;
      return true;
    }`))).toThrow(/Bridge permission/);
    expect(() => bridgeNames(source.replace('requiredScope: "hook:control"', 'requiredScope: "hook:observe"')))
      .toThrow(/Bridge permission/);
  });

  test("checks explicit methods even when a path is shared, delegated or nested under a prefix", () => {
    expect(routes.filter(n => n.includes("*") || n.includes("@"))).toEqual([]);
    expect(routes).toEqual(expect.arrayContaining([
      "GET /console", "GET /console/", "GET /console/snapshot", "GET /health", "GET /healthz", "GET /host/events",
      "POST /auth/start", "GET /auth/first-owner", "POST /auth/first-owner", "POST /v1/logs", "POST /v1/metrics", "POST /v1/traces",
      "GET /api/v1/marketplace/packs/{}", "GET /api/v1/marketplace/packs/{}/",
      "GET /api/v1/marketplace/packs/{}/ratings", "POST /api/v1/marketplace/packs/{}/ratings",
      "GET /api/v1/crypto/receipts-chain/{}", "GET /api/v1/vault/secret/{}",
      "GET /api/v1/lifecycle/agents/{}", "POST /api/v1/lifecycle/agents/{}/transition",
      "GET /api/v1/evidence/records", "GET /api/v1/evidence/records/{}", "GET /api/v1/evidence/records/{}/check",
      "GET /api/v1/evidence/sessions/{}/actions",
      "POST /audit/binder/preview", "POST /audit/binder/export", "GET /audit/binder/reviews/{}", "GET /audit/binders/{}/file",
      "GET /api/v1/incidents/{}", "PATCH /api/v1/incidents/{}", "GET /api/v1/native-tasks/{}/timeline", "GET /api/v1/native-tasks/{}/live",
      "POST /api/v1/native-tasks/{}/turn", "GET /api/v1/agents/{}/timeline", "GET /api/v1/observe/timeline"
    ]));
    expect(routes).toContain("POST /api/v1/triggers/{}");
    const prefix = "/api/v1/program-chats";
    for (const [method,suffixes] of [
      ["GET",["","/helpers","/{}","/{}/live"]],
      ["POST",["","/helpers/{}/review","/helpers/{}/status","/helpers/{}/login","/{}/turn","/{}/stop","/{}/resume","/{}/close"]]
    ] as const) for (const suffix of suffixes) {
      expect(routes).toContain(method+" "+prefix+suffix);
      expect(resolveApiRolePolicy(prefix+suffix,method).roles).toEqual(["OPERATOR","OWNER"]);
    }
    expect(() => concreteOperations(new Set(["* /new/*", "GET /new/nested"]))).toThrow(/Unclassified/);
    expect(() => concreteOperations(new Set(["GET /api/v1/vault/*"]))).toThrow(/Unclassified/);
    expect(() => concreteOperations(new Set(["* /api/v1/tools/*"]))).toThrow(/Empty route group/);
    const only = routes.filter(n => n.endsWith(" /api/v1/incidents/{}"));
    const drift = missingDescriptions(only, ["GET /api/v1/incidents/{}"]);
    expect(drift).toEqual(["PATCH /api/v1/incidents/{}"]);
  });

  test("requires a declared method and a role even on API paths with a separate dispatch", () => {
    const patch = "PATCH /api/v1/incidents/{}";
    const check = (path: string, verb: string) => verb === "PATCH" ? { roles: [] } : resolveApiRolePolicy(path, verb);
    expect(missingPermissions([patch], check)).toEqual([patch]);
    expect(matchApiRoute("/api/v1/incidents/example")!.methods).toContain("PATCH");
  });

  test("distinguishes method-agnostic dispatch from a supported GET", () => {
    expect(methodAgnosticDispatch(inventory.routes)).toEqual([
      "* /health", "* /healthz", "* /host/events", "* /host/healthz", "* /host/readyz", "* /readyz"
    ]);
  });

  test("derives methods after matching an incident ID and refuses unknown guards", () => {
    const source = readFileSync("src/api/incidentRouter.ts", "utf8");
    const branch = "if (method === 'PATCH')";
    const more = source.replace(branch, "if (method === 'DELETE') return true;\n  " + branch);
    expect(incidentMethods(more)).toEqual(["GET", "DELETE", "PATCH"]);
    expect(() => incidentMethods(source.replace(branch, "if (allowed(method))"))).toThrow(/method/i);
  });

  test("accounts separately for redirects to the default workspace", () => {
    const redirects = inventory.routes.filter(route => route.redirect).map(routeName).sort();
    expect(redirects).toEqual(["* /api", "* /api/*", "* /console/*", "* /events/*"]);
    const site = YAML.parse(readFileSync("website/openapi.yaml", "utf8"));
    expect(site.info.description).toContain("/api and the /api/, /console and /events/ prefixes redirect to the configured workspace with HTTP 307");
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

  function missingPermissions(operations: string[], resolve: (path: string, method: string) => { roles: readonly string[] }) {
    return operations.filter(name => {
      const [verb, raw] = name.split(" ");
      const path = raw!.replaceAll("{}", "example");
      return !isPublicApiRoute(path) && resolve(path, verb!).roles.length === 0;
    });
  }

  test("visits every registered family and resolves roles on each protected method", () => {
    const covered = new Set<string>();
    // Trace grants, decision reads and workflow leases are admitted before the API registry.
    const operations = concreteOperations(new Set(inventory.routes.filter(r => r.access === "api").map(routeName)));
    const separate = routes.filter(name => name.includes(" /api/v1/") && !operations.includes(name));
    expect(separate.length).toBe(12);
    expect(separate.filter(name => !/^\w+ \/api\/v1\/(decision-reads|trace-projections|triggers)\//.test(name))).toEqual([]);
    expect(missingPermissions(operations, resolveApiRolePolicy)).toEqual([]);
    for (const name of operations) {
      const [verb, path] = name.split(" ");
      const definition = matchApiRoute(path!.replaceAll("{}", "example"));
      expect(definition, name).toBeDefined();
      covered.add(definition!.id);
      expect(definition!.methods, name).toContain(verb);
    }
    expect([...covered].sort()).toEqual(API_ROUTE_REGISTRY.map(route => route.id).sort());
  });

  test("normalizes path parameters and honors operation and path server overrides", () => {
    const doc = {
      servers: [{ url: "https://{host}/api/" }],
      paths: {
        "/v1/items/{item}": { get: {}, post: { servers: [{ url: "/" }] } },
        "/other/:id": { servers: [{ url: "/" }], get: {} },
        "/gate/{kind}": { post: { parameters: [{ in: "path", name: "kind", schema: { enum: ["direction"] } }] } }
      }
    };
    expect(describedRoutes(doc)).toEqual(["GET /api/v1/items/{}", "GET /other/{}", "POST /api/gate/direction", "POST /api/gate/{}", "POST /v1/items/{}"]);
    // No server means the literal path. The host's workspace rewrite never documents the standalone listener.
    expect(describedRoutes({ paths: {
      "/api/agents": { get: {} }, "/api/leases/issue": { post: {} }, "/api/v1/test": { get: {} }, "/v1/other": { post: {} }
    } })).toEqual(["GET /api/agents", "GET /api/v1/test", "POST /api/leases/issue", "POST /v1/other"]);
  });

  test("keeps example paths on the server and verb that actually handles them", () => {
    const gateway = defaultGatewayConfig();
    const prefix = gateway.routes.find(route => route.upstream === "openai" && route.stripPrefix)?.prefix;
    expect(prefix).toBe("/openai");
    const gatewayRoute = prefix + "/v1/chat/completions";
    const studio = generateFullOpenApiSpec();
    const published = YAML.parse(readFileSync("website/openapi.yaml", "utf8"));
    const handlers = { studio: standalone, host, gateway: new Set(["POST " + gatewayRoute]) };
    expect([...undispatchedDescriptions(published, handlers), ...undispatchedDescriptions(studio, handlers)]).toEqual([]);
    expect(studio.paths[gatewayRoute]?.post).toMatchObject({
      servers: [{ url: "http://" + gateway.listen.host + ":" + gateway.listen.port }]
    });
  });

  test("keeps identical paths on different listeners distinct in both directions", () => {
    const { host, port } = defaultGatewayConfig().listen;
    const gateway = { url: "http://" + host + ":" + port };
    const dispatch = { studio: new Set(["GET /check"]), host: new Set<string>(), gateway: new Set(["POST /check"]) };
    const wrong = { paths: { "/check": {
      get: { servers: [gateway] }, post: { servers: [{ url: "http://localhost:3212" }] }
    } } };
    expect(undispatchedDescriptions(wrong, dispatch)).toEqual(["gateway GET /check", "studio POST /check"]);
    expect(describedRoutes(wrong)).toEqual(["POST /check"]);
    expect(describedRoutes(wrong, "gateway")).toEqual(["GET /check"]);
    const both = { paths: { "/check": { get: {}, post: { servers: [gateway] } } } };
    expect(undispatchedDescriptions(both, dispatch)).toEqual([]);
    expect(undispatchedDescriptions({ ...both, servers: [gateway] }, dispatch)).toEqual(["gateway GET /check"]);
    expect(() => describedRoutes({ ...both, servers: [{ url: "http://localhost:8999" }] })).toThrow(/listener/);
  });

  test("a standalone URL cannot stand in for the workspace host", () => {
    const dispatch = { studio: new Set<string>(), host: new Set(["GET /host/events"]), gateway: new Set<string>() };
    const published = YAML.parse(readFileSync("website/openapi.yaml", "utf8"));
    const entry = published.paths["/host/events"];
    expect(undispatchedDescriptions({ paths: { "/host/events": entry } }, dispatch)).toEqual([]);
    entry.get.servers = [{ url: "http://localhost:3212" }];
    expect(undispatchedDescriptions({ paths: { "/host/events": entry } }, dispatch)).toEqual(["studio GET /host/events"]);
  });

  test("rejects an invented literal, server prefix or enum variant in the reference", () => {
    const dispatch = { studio: new Set(["GET /reports/{}", "POST /check/on", "POST /check/off"]), host: new Set<string>(), gateway: new Set<string>() };
    const doc = { paths: {
      "/reports/absent": { get: {} },
      "/reports/{id}": { get: { servers: [{ url: "/api" }] } },
      "/check/{mode}": { post: { parameters: [{ in: "path", name: "mode", schema: { enum: ["on", "off", "other"] } }] } }
    } };
    expect(undispatchedDescriptions(doc, dispatch)).toEqual(["studio GET /api/reports/{}", "studio GET /reports/absent", "studio POST /check/{}"]);
  });

  test("requires an OpenAPI description for every dispatched operation", () => {
    const docs = [YAML.parse(readFileSync("website/openapi.yaml", "utf8")), generateFullOpenApiSpec()];
    expect(host.has("GET /host/events")).toBe(true);
    for (const [listener, endpoints] of [["studio", standalone], ["host", host]] as const) {
      const documented = docs.flatMap(doc => describedRoutes(doc, listener));
      expect(missingDescriptions([...endpoints], documented), "Document all " + listener + " operations.").toEqual([]);
    }
  });

  test("any reader may check the chain and only an owner may download a passport", () => {
    expect(routes).toContain("POST /api/v1/evidence/check");
    expect(resolveApiRolePolicy("/api/v1/evidence/check", "POST").roles).toContain("VIEWER");
    expect(routes).toContain("GET /api/v1/passports/file");
    expect(resolveApiRolePolicy("/api/v1/passports/file", "GET").roles).toEqual(["OWNER"]);
  });
});
